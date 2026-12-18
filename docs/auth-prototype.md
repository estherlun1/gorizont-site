# Isolated YDB authentication prototype

Status: auth core, YDB repository adapter, session lifecycle, and a framework-neutral HTTP handler exist in the migration branch. They are isolated prototypes; no public endpoint is deployed and the live site still uses Supabase.

## Implemented and tested

- Username normalization and registration validation.
- Verification of existing bcrypt $2a$, $2b$, and $2y$ hashes with pinned bcryptjs.
- Server-side account-state validation, active participant checks, and staff-only identity support through trusted staff_profiles.
- Registration with transactional account/profile/identity-key writes.
- Password change, admin reset, one-time temporary password, expiry, and mandatory replacement.
- Opaque access and refresh tokens. Only SHA-256 token hashes are persisted in auth_sessions.
- Access-token validation, refresh rotation, refresh-token reuse detection, logout/revocation.
- YDB repository methods for account, profile, identity-key, and session operations.
- HTTP routes in http-handler.js: register, login, refresh, logout, current profile, password change, temporary-password change, and admin password reset.
- HTTP-level tests for CORS allowlisting, malformed/oversized JSON, login, authenticated profile reads, and unknown routes.

The YDB auth integration test uses randomly generated synthetic identities and cleans them up. The last completed auth integration run before the HTTP handler was added passed on commit c83f73b; the auth core and YDB repository files were unchanged in the 16 commits after that point. The new HTTP handler has separate unit tests running in GitHub Actions.

## Cloud Functions adapter

- Yandex Cloud Functions entry point in index.js: reads the invocation IAM token from the function context, creates a per-invocation YDB Driver, and closes it after the request. Runtime tests cover token handoff, missing configuration, safe errors, and driver cleanup.

The entry point expects the Yandex API Gateway Cloud Functions request format (v1.0 or v2.0-compatible HTTP fields), a function service account that can access YDB, and environment variables YDB_CONNECTION_STRING and optionally AUTH_ALLOWED_ORIGINS (comma-separated exact origins). It uses the IAM access token supplied in the invocation context and creates/closes a driver for each invocation to avoid retaining an expired token between calls.

## Important limitations before deployment

- The Cloud Functions entry point exists and is unit-tested, but it has not been deployed or smoke-tested inside Yandex Cloud.
- No API Gateway specification, rate limiting, abuse monitoring, or deployment workflow exists for the auth service.
- Per-account/IP rate limiting, abuse monitoring, and operational alerting are not implemented. Do not expose login or registration publicly until these controls are added.
- Cookie/session delivery and the browser-side token storage policy have not been integrated or security-reviewed.
- The API contract has not been connected to the existing website frontend.
- Password hashing currently uses bcrypt cost 12 for new passwords. A migration/rehash policy and production password policy review remain outstanding.
- The current handler is a prototype boundary, not a production-ready public API.

## Security and migration boundaries

- Never log passwords, password hashes, bearer tokens, refresh tokens, or profile values.
- Never trust roles supplied by the browser. Admin actions must resolve the active staff role from YDB on the server.
- Preserve all existing participant UUIDs.
- Existing Supabase sessions are not portable; after a future cutover, users will need to sign in again.
- No live Supabase records, Auth settings, Edge Functions, or website routing were changed by this prototype.
- The test database contains imported participant/staff profile data and password hashes. Restrict access to trusted migration operators and the required CI service account.
- Do not wire this prototype into the live frontend or switch production traffic until the remaining API, rate-limit, deployment, data migration, and end-to-end acceptance work is complete.
