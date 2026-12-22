#!/usr/bin/env bash
set -euo pipefail

: "${YDB_ENDPOINT:?YDB_ENDPOINT is required}"
: "${YDB_DATABASE_PATH:?YDB_DATABASE_PATH is required}"

YDB_BIN="${YDB_BIN:-$(command -v ydb || true)}"
[[ -n "$YDB_BIN" ]] || {
  echo "::error::YDB CLI executable was not found."
  exit 1
}

apply_index() {
  local table="$1" index="$2" ddl="$3"
  local schema_file="$RUNNER_TEMP/ydb-schema-$table.txt"
  local ddl_file="$RUNNER_TEMP/ydb-index-$index.yql"

  "$YDB_BIN" --endpoint "$YDB_ENDPOINT" --database "$YDB_DATABASE_PATH" \
    scheme describe "$YDB_DATABASE_PATH/$table" > "$schema_file"

  if ! grep -Fq "$index" "$schema_file"; then
    printf '%s;\n' "$ddl" > "$ddl_file"
    "$YDB_BIN" --endpoint "$YDB_ENDPOINT" --database "$YDB_DATABASE_PATH" \
      table query execute --type scheme --file "$ddl_file"
  fi

  "$YDB_BIN" --endpoint "$YDB_ENDPOINT" --database "$YDB_DATABASE_PATH" \
    scheme describe "$YDB_DATABASE_PATH/$table" > "$schema_file"
  grep -Fq "$index" "$schema_file" || {
    echo "::error::Missing YDB index $index on $table."
    exit 1
  }
  echo "READY: $table.$index"
}


drop_index_if_present() {
  local table="$1" index="$2"
  local schema_file="$RUNNER_TEMP/ydb-schema-$table.txt"
  local ddl_file="$RUNNER_TEMP/ydb-drop-index-$index.yql"
  "$YDB_BIN" --endpoint "$YDB_ENDPOINT" --database "$YDB_DATABASE_PATH" \
    scheme describe "$YDB_DATABASE_PATH/$table" > "$schema_file"
  if grep -Fq "$index" "$schema_file"; then
    printf 'ALTER TABLE %s DROP INDEX %s;\\n' "$table" "$index" > "$ddl_file"
    "$YDB_BIN" --endpoint "$YDB_ENDPOINT" --database "$YDB_DATABASE_PATH" \
      table query execute --type scheme --file "$ddl_file"
    echo "DROPPED: $table.$index (unused hot-path write index)"
  fi
}

apply_index point_transactions idx_point_transactions_participant_created \
  'ALTER TABLE point_transactions ADD INDEX idx_point_transactions_participant_created GLOBAL SYNC ON (participant_id, created_at) COVER (amount, wallet_type, transaction_type, description, idempotency_key, created_by)'

apply_index developer_requests idx_developer_requests_participant_created \
  'ALTER TABLE developer_requests ADD INDEX idx_developer_requests_participant_created GLOBAL SYNC ON (participant_id, created_at) COVER (category, topic, description, attachment_url, status, admin_note, updated_at)'

apply_index developer_requests idx_developer_requests_created \
  'ALTER TABLE developer_requests ADD INDEX idx_developer_requests_created GLOBAL SYNC ON (created_at) COVER (participant_id, category, topic, description, attachment_url, status, admin_note, updated_at)'

apply_index developer_request_replies idx_developer_request_replies_request_created \
  'ALTER TABLE developer_request_replies ADD INDEX idx_developer_request_replies_request_created GLOBAL SYNC ON (request_id, created_at) COVER (author_id, author_role, message)'

apply_index notifications idx_notifications_user_created \
  'ALTER TABLE notifications ADD INDEX idx_notifications_user_created GLOBAL SYNC ON (user_id, created_at) COVER (actor_id, type, title, body, link, read_at)'

apply_index notifications idx_notifications_user_read_created \
  'ALTER TABLE notifications ADD INDEX idx_notifications_user_read_created GLOBAL SYNC ON (user_id, read_at, created_at) COVER (actor_id, type, title, body, link)'

apply_index friend_requests idx_friend_requests_sender_status_created \
  'ALTER TABLE friend_requests ADD INDEX idx_friend_requests_sender_status_created GLOBAL SYNC ON (sender_id, status, created_at) COVER (recipient_id)'

apply_index friend_requests idx_friend_requests_recipient_status_created \
  'ALTER TABLE friend_requests ADD INDEX idx_friend_requests_recipient_status_created GLOBAL SYNC ON (recipient_id, status, created_at) COVER (sender_id)'

apply_index participant_friends idx_participant_friends_user_high_created \
  'ALTER TABLE participant_friends ADD INDEX idx_participant_friends_user_high_created GLOBAL SYNC ON (user_high, created_at)'

apply_index participant_achievements idx_participant_achievements_participant_achievement \
  'ALTER TABLE participant_achievements ADD INDEX idx_participant_achievements_participant_achievement GLOBAL SYNC ON (participant_id, achievement_id) COVER (earned_at, level)'

drop_index_if_present achievement_events idx_achievement_events_participant_event

echo "All YDB participant, economy, achievement, support, notification and social indexes are ready."
