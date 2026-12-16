# YDB core schema: accounts and profiles

This is the first isolated schema slice for `gorizont-test`.

## Included tables

- `accounts`: authentication identity keyed by the stable Supabase Auth UUID. Password hashes are nullable until the authentication migration strategy is implemented and verified. `auth_state` distinguishes imported/pending identities from locally managed credentials.
- `participants`: participant profile and access fields, retaining the existing UUID so all later relationships can preserve their identifiers.
- `staff_profiles`: staff roles, separate from participant roles as in the current Supabase model.

## Deliberate compatibility decisions

- UUIDs remain UUIDs; do not generate replacement IDs during migration.
- PostgreSQL timestamps map to YDB `Timestamp`.
- JSONB `avatar_config` is temporarily represented as UTF-8 JSON text. The application layer must parse and validate it.
- Optional PostgreSQL fields are represented as nullable YQL types.
- PostgreSQL CHECK constraints and foreign keys are not copied as if YDB enforced them. The backend must validate allowed statuses/roles and preserve relationships transactionally.
- Username uniqueness and nickname uniqueness require explicit YDB indexes or transactional uniqueness guards before registration is implemented. They are intentionally not assumed by this initial table DDL.
- No passwords, participant records, staff records, avatars, or other production data are copied in this step.

## Apply and verify

Run the manual GitHub Actions workflow `Apply YDB core schema` on `feat/yandex-serverless-migration`. It applies this file only to the `gorizont-test` database using the CI service account IAM token. The workflow then lists the three tables and runs read-only count queries.

The workflow is safe to rerun: the DDL uses `IF NOT EXISTS`. It does not alter or drop existing tables.
