# YDB schema: social, notifications, admin, and auxiliary state

This slice adds 15 tables to isolated `gorizont-test`.

- Social: `friend_requests`, `participant_friends`.
- Moderation/admin: `nickname_blocklist`, `nickname_moderation_log`, `site_access_settings`, `activity_log`.
- Support and recovery: `developer_requests`, `developer_request_replies`, `password_reset_requests`.
- Notifications: `notification_preferences`, `notifications`, `push_subscriptions`.
- Game auxiliary state: `game_hint_sessions`, `game_hint_uses`, `stereogram_answers`.

JSONB `details` is stored as UTF-8 JSON text. Nullable PostgreSQL fields are represented as nullable YQL types. UUID identifiers and composite primary keys are retained.

YDB does not enforce PostgreSQL foreign keys or unique constraints beyond the declared primary keys. Backend authorization, reference checks, friend-pair canonicalization, duplicate request prevention, push-subscription ownership, and transactional writes must be implemented and tested before production cutover.

This is schema-only. No participant records, notification endpoints, push credentials, reset requests, or other production data are copied.
