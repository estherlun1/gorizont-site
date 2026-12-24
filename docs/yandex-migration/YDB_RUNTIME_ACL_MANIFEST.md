# YDB runtime ACL manifest

Date: 2026-12-21
Database: `gorizont-test` (`etnofu6o1378vhl61amp`, `ru-central1`)

## Policy

- `gorizont-auth-runtime` (`ajemq3g7s6634k97a231`) owns authentication and identity data.
- `gorizont-api-runtime` (`ajepu2gibl0v08v4kvjs`) owns application/profile, support, social, notification and economy data.
- Both identities receive only database `CONNECT` and schema `LIST` at the database root, plus row permissions on tables named below.
- No `ydb.editor`, `ydb.generic.use`, `ydb.generic.full`, DDL, or ACL grant permissions are given to either runtime identity.
- The App API identity must fail `SELECT` on `accounts`, `auth_identity_keys`, `password_reset_requests`, and `nickname_blocklist`.
- ACL writes are additive (`grant`) only. They do not clear, overwrite or revoke existing bindings.

## Auth runtime

| Table | SELECT ROW | UPDATE ROW (INSERT/UPDATE/UPSERT) | ERASE ROW |
|---|---:|---:|---:|
| accounts | yes | yes | no |
| participants | yes | yes | no |
| staff_profiles | yes | no | no |
| auth_identity_keys | yes | yes | yes |
| auth_sessions | yes | yes | no |
| auth_rate_limits | yes | yes | no |
| nickname_blocklist | yes | no | no |
| nickname_moderation_log | no | yes | no |
| password_reset_requests | yes | yes | no |
| participant_password_reset_tokens | yes | yes | yes |
| notification_preferences | yes | no | no |
| notifications | no | yes | no |
| push_delivery_outbox | no | yes | no |

## App API runtime

| Table | SELECT ROW | UPDATE ROW (INSERT/UPDATE/UPSERT) | ERASE ROW |
|---|---:|---:|---:|
| auth_sessions | yes | no | no |
| auth_rate_limits | yes | yes | no |
| participants | yes | yes | no |
| staff_profiles | yes | no | no |
| site_access_settings | yes | yes | no |
| site_appearance_settings | yes | yes | no |
| developer_requests | yes | yes | no |
| developer_request_replies | yes | yes | no |
| friend_requests | yes | yes | no |
| participant_friends | yes | yes | no |
| notifications | yes | yes | no |
| notification_preferences | yes | yes | no |
| push_subscriptions | yes | yes | yes |
| push_delivery_outbox | no | yes | no |
| games | yes | no | no |
| game_results | yes | yes | no |
| achievements | yes | no | no |
| participant_achievements | yes | yes | no |
| achievement_progress | yes | yes | no |
| achievement_event_keys | yes | yes | no |
| achievement_events | yes | yes | no |
| point_transactions | yes | yes | no |
| achievement_reward_outbox | yes | yes | no |
| operation_idempotency | yes | yes | no |
| game_daily_rewards | yes | yes | no |
| daily_reward_claims | yes | yes | no |
| game_hint_sessions | yes | yes | no |
| game_hint_uses | no | yes | no |
| hint_attempt_state | yes | yes | no |
| stereogram_answers | yes | yes | no |
| stereogram_answer_keys | yes | yes | no |

## Push Delivery runtime

A separate `gorizont-push-runtime` identity is planned for the private Web Push worker. It must not be shared with Auth, App API, or Avatar.

| Table | SELECT ROW | UPDATE ROW (INSERT/UPDATE/UPSERT) | ERASE ROW |
|---|---:|---:|---:|
| notifications | yes | no | no |
| notification_preferences | yes | yes | no |
| push_subscriptions | yes | no | yes |
| push_delivery_outbox | yes | yes | no |
| push_delivery_attempts | yes | yes | no |

The Push runtime must fail `SELECT` on `accounts`, `auth_identity_keys`, `password_reset_requests`, and `nickname_blocklist`. It does not need participant profile, friend, support, or economy tables.

## Important scope notes

- The App API `participants` update permission is currently needed by the site-access/admin role updater and the avatar-config endpoint. YDB table ACLs are row/table-level, not column-level; endpoint code must continue to constrain which columns can change. If a stricter identity boundary is required, move role changes and avatar config writes behind separate function identities before production.
- Avatar object upload still uses the separate `gorizont-avatar-runtime` and Object Storage permissions. It is not granted YDB access by this manifest.
- Web Push worker permissions are listed separately under `Push Delivery runtime`; grants are still pending until its dedicated service account is created.
- Tables not listed here (including `products`, `orders`, `camp_sessions`, `enrollments`, `activity_log`, and push attempts; stereogram tables are now included in the App API scope) are intentionally not granted to Auth/App until a deployed route demonstrably needs them.

## Permission syntax

YDB object ACLs use schema-object permissions such as `ydb.granular.select_row`, `ydb.granular.update_row`, and `ydb.granular.erase_row`. `SELECT ROW` authorizes table reads; `UPDATE ROW` authorizes INSERT/UPDATE/UPSERT; `ERASE ROW` authorizes DELETE. Root `CONNECT` and `LIST` are included because schema permissions are layered.

YDB prints service-account principals in schema ACL output as `<service_account_id>@as`. The workflow uses exactly that principal form.

## Required preflight

Before any grant is applied, the GitHub Actions CI identity `ci-cd-github` (`aje4mdjrgljil3vqn3p0`) must be granted `iam.serviceAccounts.tokenCreator` on each exact runtime identity being configured:
- Auth (`ajemq3g7s6634k97a231`);
- App (`ajepu2gibl0v08v4kvjs`);
- Push (`PUSH_RUNTIME_SERVICE_ACCOUNT_ID`, when the optional repository variable is set).

Do not grant this role at folder/project scope. This is separate from `iam.serviceAccounts.user`, which the deploy workflow needs to attach runtime identities to Cloud Functions. When Push is configured, CI must also be able to read/use that exact account. If token creation is unavailable, the ACL workflow stops before changing YDB permissions. Before applying grants, it verifies that App and the optional Push identity are denied SELECT on `accounts`, `auth_identity_keys`, `password_reset_requests`, and `nickname_blocklist`. After the grants, it impersonates Auth and App (and Push, when configured) to verify each identity’s positive table access and sensitive-table denials.