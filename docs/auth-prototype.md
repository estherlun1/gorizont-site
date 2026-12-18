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

The YDB auth integration test uses randomly generated synthetic identities and cleans them up. Latest verification on 18 December 2026: auth integration run 50280405757 passed; isolated auth unit tests run 50280405668 passed (36/36); rate-limit integration run 50280405793 passed, including 8 concurrent increments with 8 unique counter values and final count 8. Earlier failures 50279195521 and 50279229273 were caused by a stale fixed-nickname assertion in the synthetic test fixture; the assertion was corrected and the latest integration run passed. These checks use only gorizont-test and synthetic test identities.

## YDB-backed rate limiting

- Sensitive auth routes consume fixed-window counters stored in `auth_rate_limits`: login, registration, refresh, temporary-password change, participant password change, and admin password reset.
- Login is limited to 8 attempts per normalized username and 40 per source IP per 15 minutes. Registration is limited to 5 attempts per IP per hour. Temporary-password changes are limited to 5 per username and 20 per IP per 15 minutes. Password changes are limited to 5 per user and 20 per IP per hour. Admin resets are limited to 10 per staff identity and 30 per IP per hour. Refresh is limited to 90 requests per IP per 15 minutes.
- The client IP is taken only from API Gateway's structured `requestContext.identity.sourceIp` (payload v1.0) or `requestContext.http.sourceIp` (payload v2.0). The handler never trusts `X-Forwarded-For`.
- Bucket identifiers are HMAC-SHA256 values. Usernames, user IDs, and IP addresses are not stored in the rate-limit table. The HMAC key must be a randomly generated secret of at least 32 bytes, provided to the Cloud Function as `AUTH_RATE_LIMIT_HMAC_KEY` from a secret manager; never commit it or print it in logs.
- The table uses a 48-hour YDB TTL. Fixed-window counters are incremented by a single serializable YQL statement; the dedicated integration test issues concurrent increments against one synthetic bucket and checks that no increments are lost.
- The current thresholds are conservative starting values and should be reviewed against real traffic before production exposure. This prototype does not yet include a human-verification challenge, alerting, or a full incident-response workflow.

## Cloud Functions adapter

- Yandex Cloud Functions entry point in index.js: reads the invocation IAM token from the function context, creates a per-invocation YDB Driver, and closes it after the request. Runtime tests cover token handoff, missing configuration, safe errors, and driver cleanup.

The entry point expects the Yandex API Gateway Cloud Functions request format (v1.0 or v2.0-compatible HTTP fields), a function service account that can access YDB, and environment variables YDB_CONNECTION_STRING and optionally AUTH_ALLOWED_ORIGINS (comma-separated exact origins). It uses the IAM access token supplied in the invocation context and creates/closes a driver for each invocation to avoid retaining an expired token between calls.

## Important limitations before deployment

- The Cloud Functions entry point exists and is unit-tested, but it has not been deployed or smoke-tested inside Yandex Cloud.
- No API Gateway specification or deployment workflow exists for the auth service. Rate limiting is implemented and integration-tested in YDB; operational abuse monitoring, alerting, and incident response remain outstanding.
- Per-identity/IP fixed-window rate limiting is implemented for sensitive auth routes and fails closed if trusted client IP or limiter configuration is missing. Thresholds still require review against expected traffic; abuse monitoring and operational alerting are not implemented. Do not expose login or registration publicly until the remaining deployment and operational controls are added.
- The handler currently returns opaque access/refresh tokens in JSON. Cookie/session delivery, CSRF protections, and the browser-side token storage policy have not been designed, integrated, or security-reviewed. This is the next security gate before frontend integration.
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
