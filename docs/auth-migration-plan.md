# Authentication migration plan: Supabase Auth to YDB-backed auth

Status: isolated identity import completed; production authentication remains on Supabase.

## Existing production behavior

Inspected the active Supabase Edge Functions and frontend auth integration:

- Registration creates a Supabase Auth user with a synthetic email `<username>@login.gorizont.invalid`, then creates a `participants` row using the same UUID.
- The current participant login flow checks `participants.username` and active participant status before exchanging username/password for Supabase Auth access and refresh tokens.
- The browser currently uses Supabase sessions and Supabase Data API/RLS calls. Changing only the login endpoint would not be a complete cutover: session lifecycle, profile reads, balance/history reads, and protected Edge Function calls must move together.
- Password recovery is admin-mediated. Admins can issue a one-use temporary password with expiry; the participant must replace it.
- Staff authorization is stored in `staff_profiles` and must be checked server-side. The staff role must never be accepted from the browser as an authorization claim.

## Critical migration constraints

- Preserve every existing user UUID. `participants.id` and `staff_profiles.user_id` link to `auth.users.id`, and application tables refer to participant IDs.
- Never store plaintext passwords or reversible password values in YDB, logs, GitHub Actions output, or browser storage.
- Do not copy `auth.users` wholesale. Confirmation/recovery tokens, email, phone, provider identities, and other Auth metadata are not needed by the replacement username/password flow and must not be copied.
- Supabase Auth sessions and refresh tokens are not portable. Existing sessions are intentionally not imported; after a future cutover, users will need to sign in again.
- Do not use editable profile metadata as an authorization source. Roles are read from trusted server-side records (`staff_profiles`, `participants.access_role`).
- Preserve registration validation: blocked/duplicate nickname, duplicate username, username format, and password checks.
- Preserve inactive-account rejection and generic invalid-credential errors.
- Preserve the one-time temporary-password flow, expiry, mandatory password replacement, and admin-only reset.
- YDB does not enforce PostgreSQL-style foreign keys; referential integrity must be enforced inside backend transactions and import preflight checks.

## Source Auth audit (read-only; 2026-12-18)

Only aggregate metadata and relationship counts were emitted. No email, UUID, plaintext password, or hash value was logged.

- `auth.users`: 6 accounts.
- `public.participants`: 5 rows; all 5 link to `auth.users`.
- `public.staff_profiles`: 3 rows; all 3 link to `auth.users`.
- 2 identities have both a participant profile and a staff profile.
- 1 identity has a staff profile but no participant profile. Its internal username alias is valid and does not collide with participant usernames.
- 0 Auth users are missing both profile types; 0 participant/staff rows are orphaned from Auth.
- All 6 password hashes are non-empty bcrypt `$2a$` hashes. Only the algorithm prefix and count were inspected in the audit; full hash values were not logged.
- All six Auth email addresses use the internal `@login.gorizont.invalid` alias pattern. The address itself is not imported.
- Required profile fields and timestamps were present for all rows in the audited source snapshot.

## Isolated YDB authentication prototype

The following behavior has been implemented and exercised using temporary synthetic identities only:

- bcrypt verification for legacy `$2a$` hashes.
- Indexed username and normalized-nickname lookup through `auth_identity_keys`; no full participant-table scan is required.
- Participant login and staff-only login (a staff identity without a `participants` row).
- Server-side staff authorization.
- Registration and duplicate username protection.
- Password change and admin reset.
- One-time temporary password with mandatory replacement.
- Opaque access/refresh sessions with token hashes only, refresh rotation, reuse rejection, and logout revocation.

Latest synthetic integration test: [GitHub Actions run 50252927728](https://github.com/estherlun1/gorizont-site/actions/runs/50252927728). The test used randomly generated synthetic accounts and confirmed `production_data_touched: false`.

## Isolated identity import completed

On 18 December 2026, the six existing identities and their profiles were copied into the isolated YDB database `gorizont-test`:

| Target table | Rows imported | Verification |
|---|---:|---|
| `accounts` | 6 | All row contents matched source |
| `participants` | 5 | All row contents matched source |
| `staff_profiles` | 3 | All row contents matched source |
| `auth_identity_keys` | 11 | All row contents matched source |
| `auth_sessions` | 0 | Existing sessions intentionally not imported |

Import guarantees and checks:

- All 6 Auth UUIDs were preserved exactly.
- The 6 bcrypt `$2a$` password hashes were written as binary YDB `String` values and matched the source byte-for-byte in the in-memory read-back checksum comparison.
- Usernames were taken from participant records where present; the staff-only identity uses its validated internal alias as the username.
- Nickname and username lookup keys were populated for the 5 participant accounts and the 1 staff-only account.
- Email addresses, Supabase Auth metadata, recovery/confirmation tokens, and session/refresh tokens were not copied.
- Read-back count and content checksums were verified inside the same YDB transaction before commit. Any mismatch would roll back the entire import.
- GitHub Actions logs contain aggregate counts and pass/fail flags only; no personal values or password hashes were logged.

Import workflow: [GitHub Actions run 50255555360](https://github.com/estherlun1/gorizont-site/actions/runs/50255555360).

## Current production boundary

- Production continues to use Supabase Auth, the current Supabase Edge Functions, and the existing frontend integration.
- No production code, Auth settings, live data, or traffic routing was changed.
- The imported identity/profile data exists only in the isolated YDB test database `gorizont-test`.
- The new YDB auth prototype has not been deployed as a public login service and is not serving website traffic.

## Next phases

1. Transfer and verify participant-linked operational data: balances/transactions, game results, achievements, friendships, notifications, and related records. Keep UUIDs and transaction semantics intact.
2. Build the full YDB-backed API and session layer for the frontend and protected operations.
3. Test real profile/role mapping against the isolated database without exposing credentials or user values.
4. Only after all data and API tests pass, prepare a separate production cutover and rollback plan. No production switch happens automatically.

## Cost and security guardrails

- Keep the YDB target Serverless with the current 1 GiB storage cap and 1 RU/s throttling limit. Do not raise limits or create provisioned/always-on infrastructure without explicit approval.
- Keep Supabase source access read-only during migration.
- Keep CI secrets in GitHub Actions secrets and use ephemeral runners. Never publish exports, password hashes, profile values, or tokens as artifacts.
- The current test database now contains personal profile information and bcrypt hashes. Restrict its access to trusted migration operators and the required CI service account.