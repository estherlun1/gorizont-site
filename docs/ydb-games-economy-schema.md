# YDB schema: games, achievements, camp sessions, and economy

This schema slice adds 13 tables to the isolated `gorizont-test` database.

## Tables

- Camp: `camp_sessions`, `enrollments`.
- Games: `games`, `game_results`.
- Achievements: `achievements`, `participant_achievements`, `achievement_progress`, `achievement_events`.
- Virtual currency: `point_transactions`, `game_daily_rewards`, `game_weekly_rewards`.
- Shop: `products`, `orders`.

## Compatibility and safety

- UUID identifiers are preserved.
- PostgreSQL `date` maps to YDB `Date`; `timestamp with time zone` maps to YDB `Timestamp`; `integer` maps to `Int32`; JSONB payloads are stored as UTF-8 JSON text pending application validation.
- YDB does not enforce PostgreSQL foreign keys. The backend must validate referenced rows and perform related writes transactionally.
- No unique indexes or idempotency guarantees are implied by nullable `idempotency_key` columns. Before moving reward-writing code, implement a transactional idempotency design and test concurrent duplicate requests.
- A balance is not stored in this slice: the authoritative history remains `point_transactions`; balance projection/read strategy will be designed and tested before production migration.
- This is schema-only. No production records, credentials, or files are copied.

Apply with the GitHub Actions workflow `Apply YDB games and economy schema` on `feat/yandex-serverless-migration`.
