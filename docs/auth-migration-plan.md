# Authentication migration plan: Supabase Auth to YDB-backed auth

Status: discovery complete; implementation intentionally not started.

## Existing behavior verified

Inspected active Supabase Edge Functions: register-user, login-user, change-participant-password, admin-reset-participant-password, request-participant-password-reset. Also inspected auth-ui.js.

Current flow:
1. Registration creates a Supabase Auth user with synthetic email <username>@login.gorizont.invalid, then creates a participants row using the same UUID.
2. Login checks that the participant is active, then exchanges username/password for Supabase Auth access and refresh tokens.
3. The browser stores a Supabase session using supabase-js; it depends on getSession, setSession, refreshSession, signOut, and onAuthStateChange.
4. The browser also directly reads participants and point_transactions using Supabase Data API/RLS, and calls other Edge Functions with the Supabase bearer token.
5. Password recovery is admin-mediated. Administrators issue a one-use temporary password with a 24-hour expiry; the participant must replace it.

## Critical migration constraints

- The normal Supabase Auth Admin user-list API does not provide portable plaintext passwords or a ready-to-import custom-auth credential set. Supabase documents that auth.users can be queried through the SQL Editor and exported; if password-hash migration is considered, first inspect the actual encrypted_password values, algorithm/version/parameters, and compatibility under a controlled offline test. Never assume hashes are portable, and never expose them in logs, repository files, or browser code.
- Never store plaintext passwords or reversible password values in YDB, logs, GitHub Actions output, or browser storage.
- The current auth-ui.js is coupled to Supabase sessions and Data API calls. Merely changing the login endpoint is insufficient; session lifecycle, profile reads, balance/history reads, and every protected Edge Function call must move to the new auth/API layer together.
- Existing user UUIDs must remain unchanged because participants.id is referenced by many other tables and by the current auth identity.
- Do not use editable profile/user metadata as an authorization source. Roles must be read from trusted server-side records (staff_profiles, participants.access_role) on privileged operations.
- Current registration checks nickname blocklist, duplicate nickname, username format, and password length. Preserve these validations and Russian user-facing messages.
- Current login rejects inactive participants and returns generic invalid-credentials errors. Preserve this to avoid account enumeration.
- Temporary-password flow includes expiry, one-time claim, admin-only reset, and mandatory password replacement. Preserve all of these rules.
- Admin reset authorization requires an active staff_profiles row with role admin; never trust a role supplied by the browser.

## Recommended phased approach

### Phase A — keep production auth untouched
Do not alter Supabase Auth, existing Edge Functions, auth-ui.js, production records, or current website configuration.

### Phase B — build an isolated YDB auth prototype
Implement only in a separate test endpoint/workflow. Use Argon2id with a maintained pinned library; random high-entropy opaque session and refresh tokens with only token hashes stored; short-lived access sessions and refresh-token rotation/revocation; server-side account status and staff-role checks; rate limiting and generic authentication failures; protected runtime secrets; HTTPS, strict CORS allowlist and abuse controls before public exposure.

### Phase C — preserve existing users
Existing password hashes cannot simply be exported. Choose and test one approach before migration: (1) keep Supabase Auth temporarily as identity provider while application data/API moves gradually; or (2) use a controlled first-login password reset/activation flow after validating identity and preserving UUIDs. Do not bulk-reset users or force password changes until the product owner approves the impact.

### Phase D — frontend and API cutover
Replace Supabase-specific session code and direct Data API access in a dedicated test build. Move profile/balance reads and protected actions behind authenticated backend endpoints. Migrate each Edge Function only after its authorization and data dependencies are mapped.

### Phase E — verification
Test registration, duplicate username/nickname, invalid credentials, blocked/archived account, session refresh, logout/revocation, expired/reused temporary password, admin reset authorization, participant ID preservation, and session expiry. Only after all pass should a production cutover plan be considered.

## Current decision
No auth code has been deployed to Yandex Cloud. No Supabase production settings or user data were changed. The next implementation step is a test-only auth design and security review, not a production cutover.

## Cost guardrail
Do not create paid or always-on infrastructure. Before deploying a function or gateway, verify current pricing and free quotas for the exact billing account and configure no provisioned instances. If free operation cannot be confidently maintained, stop before deployment and ask for approval.

## Source Auth audit (read-only; 2026-12-18)

Queried aggregate metadata and relationship counts only. No emails, UUIDs, plaintext passwords, or hash values were selected or emitted.

- `auth.users`: 6 accounts.
- `public.participants`: 5 rows; all 5 have a matching `auth.users` row.
- `public.staff_profiles`: 3 rows; all 3 have a matching `auth.users` row.
- 2 Auth identities have both a participant profile and a staff profile.
- 0 Auth identities are missing both profile types; 0 participant rows and 0 staff rows are orphaned from `auth.users`.
- Hash family count: all 6 non-empty `encrypted_password` values use bcrypt prefix `$2a# Authentication migration plan: Supabase Auth to YDB-backed auth

Status: discovery complete; implementation intentionally not started.

## Existing behavior verified

Inspected active Supabase Edge Functions: register-user, login-user, change-participant-password, admin-reset-participant-password, request-participant-password-reset. Also inspected auth-ui.js.

Current flow:
1. Registration creates a Supabase Auth user with synthetic email <username>@login.gorizont.invalid, then creates a participants row using the same UUID.
2. Login checks that the participant is active, then exchanges username/password for Supabase Auth access and refresh tokens.
3. The browser stores a Supabase session using supabase-js; it depends on getSession, setSession, refreshSession, signOut, and onAuthStateChange.
4. The browser also directly reads participants and point_transactions using Supabase Data API/RLS, and calls other Edge Functions with the Supabase bearer token.
5. Password recovery is admin-mediated. Administrators issue a one-use temporary password with a 24-hour expiry; the participant must replace it.

## Critical migration constraints

- The normal Supabase Auth Admin user-list API does not provide portable plaintext passwords or a ready-to-import custom-auth credential set. Supabase documents that auth.users can be queried through the SQL Editor and exported; if password-hash migration is considered, first inspect the actual encrypted_password values, algorithm/version/parameters, and compatibility under a controlled offline test. Never assume hashes are portable, and never expose them in logs, repository files, or browser code.
- Never store plaintext passwords or reversible password values in YDB, logs, GitHub Actions output, or browser storage.
- The current auth-ui.js is coupled to Supabase sessions and Data API calls. Merely changing the login endpoint is insufficient; session lifecycle, profile reads, balance/history reads, and every protected Edge Function call must move to the new auth/API layer together.
- Existing user UUIDs must remain unchanged because participants.id is referenced by many other tables and by the current auth identity.
- Do not use editable profile/user metadata as an authorization source. Roles must be read from trusted server-side records (staff_profiles, participants.access_role) on privileged operations.
- Current registration checks nickname blocklist, duplicate nickname, username format, and password length. Preserve these validations and Russian user-facing messages.
- Current login rejects inactive participants and returns generic invalid-credentials errors. Preserve this to avoid account enumeration.
- Temporary-password flow includes expiry, one-time claim, admin-only reset, and mandatory password replacement. Preserve all of these rules.
- Admin reset authorization requires an active staff_profiles row with role admin; never trust a role supplied by the browser.

## Recommended phased approach

### Phase A — keep production auth untouched
Do not alter Supabase Auth, existing Edge Functions, auth-ui.js, production records, or current website configuration.

### Phase B — build an isolated YDB auth prototype
Implement only in a separate test endpoint/workflow. Use Argon2id with a maintained pinned library; random high-entropy opaque session and refresh tokens with only token hashes stored; short-lived access sessions and refresh-token rotation/revocation; server-side account status and staff-role checks; rate limiting and generic authentication failures; protected runtime secrets; HTTPS, strict CORS allowlist and abuse controls before public exposure.

### Phase C — preserve existing users
Existing password hashes cannot simply be exported. Choose and test one approach before migration: (1) keep Supabase Auth temporarily as identity provider while application data/API moves gradually; or (2) use a controlled first-login password reset/activation flow after validating identity and preserving UUIDs. Do not bulk-reset users or force password changes until the product owner approves the impact.

### Phase D — frontend and API cutover
Replace Supabase-specific session code and direct Data API access in a dedicated test build. Move profile/balance reads and protected actions behind authenticated backend endpoints. Migrate each Edge Function only after its authorization and data dependencies are mapped.

### Phase E — verification
Test registration, duplicate username/nickname, invalid credentials, blocked/archived account, session refresh, logout/revocation, expired/reused temporary password, admin reset authorization, participant ID preservation, and session expiry. Only after all pass should a production cutover plan be considered.

## Current decision
No auth code has been deployed to Yandex Cloud. No Supabase production settings or user data were changed. The next implementation step is a test-only auth design and security review, not a production cutover.

## Cost guardrail
Do not create paid or always-on infrastructure. Before deploying a function or gateway, verify current pricing and free quotas for the exact billing account and configure no provisioned instances. If free operation cannot be confidently maintained, stop before deployment and ask for approval.

. Only the prefix category and count were queried; full hashes were not selected.
- `auth.users` contains additional security-sensitive columns (confirmation/recovery tokens, email, phone, metadata, sign-in state). They must not be copied wholesale; define an explicit allowlist for fields required by the replacement auth flow.
- Before any identity import, the YDB target `accounts`, `participants`, `staff_profiles`, `auth_sessions`, and `auth_identity_keys` must remain empty. The latest metadata-only preflight confirmed these are still empty; only the six non-personal catalog tables were copied.

### Consequence for password preservation

Keeping existing passwords is technically feasible if the replacement auth service can verify bcrypt `$2a$` hashes using a vetted bcrypt implementation and preserves each user's existing UUID. On successful login, the service should rehash to its preferred current algorithm (e.g. Argon2id) and update the stored credential atomically. Do not copy bcrypt hashes into a browser, log them, or place them in GitHub artifacts.

### Required next design decision

The new YDB auth implementation must include both participant accounts and staff accounts. Do not limit credential migration to participants: two accounts have both profile types, and one account is staff-only; all UUIDs and the trusted staff roles must be preserved. The prototype already uses a maintained bcrypt implementation for synthetic legacy-hash login tests, but add an explicit staff-only login test before importing real credentials. Build a read-only export/validation path first; do not import real hashes or profile rows until the isolated target schema, bcrypt verifier, staff authorization checks, and field allowlist are reviewed.