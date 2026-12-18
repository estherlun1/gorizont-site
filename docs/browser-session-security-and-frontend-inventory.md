# Browser session security and frontend Supabase dependency inventory

Status: design proposal and repository source audit, 18 December 2026. No frontend wiring, deployment, production routing, or Supabase changes were made.

## Verified working boundary

- Repository: `estherlun1/gorizont-site`.
- Branch: `feat/yandex-serverless-migration`.
- Branch HEAD verified before this document: `70c305c741bb48764e2c313d9056d3fa28662171`.
- Test database: `gorizont-test`.
- Production Supabase and the live website remain unchanged.
- The latest relevant auth unit, auth integration, and rate-limit integration runs remain successful: `50280405668`, `50280405757`, and `50280405793`. These runs were executed on `0c9663d32e9ae17f74eb7996a045a7c662b43e99`, the parent of the documentation-only HEAD above.

## Browser session design proposal

### Transport and cookies

Use Yandex API Gateway with Cloud Functions integration `payload_format_version: "2.0"`. The documented v2 request shape contains a `cookies` array; the current handler only reads bearer tokens and must be adapted to read the cookie array safely.

Use two opaque, random, host-only cookies:

- `__Host-gorizont_access`: 15-minute access credential.
- `__Host-gorizont_refresh`: 30-day refresh credential, rotated on every successful refresh.

Both cookies must have `Secure; HttpOnly; Path=/; SameSite=Lax`, with no `Domain` attribute. The `__Host-` prefix requires Secure, Path=/, and no Domain. Use Max-Age/Expires consistent with the server-side expiry. Logout and session revocation must clear both cookies with matching path/security attributes.

The API should live on a custom subdomain under the same registrable domain as the website (for example, an `api.` subdomain once the actual site domain is confirmed). This allows cross-origin requests to remain same-site. Do not assume the Yandex default API hostname will behave as same-site: if the API is cross-site, SameSite=None and third-party-cookie restrictions become a separate compatibility risk. Confirm the real website origin and test browser behavior before selecting the final domain/cookie policy.

Do not return raw access or refresh tokens in JSON. Do not store credentials in localStorage, sessionStorage, IndexedDB, or URL parameters. The browser sends cookies automatically with `fetch(..., { credentials: "include" })`. The server validates the access cookie for authenticated requests and the refresh cookie for refresh.

### CSRF and Origin checks

- Require an exact allowlisted `Origin` for browser API requests; reject missing, `null`, or unrecognized origins on cookie-authenticated and state-changing routes.
- CORS must return the exact allowed origin, `Access-Control-Allow-Credentials: true`, `Vary: Origin`, and only the required methods/headers. Never combine credentials with wildcard origin.
- Require JSON content type and a custom `X-CSRF-Token` header for every cookie-authenticated state-changing request, including refresh, logout, password changes, and admin mutations. Keep the existing request body size limit.
- Proposed CSRF token: HMAC-SHA256 of the server-side session ID using a separate random secret `AUTH_CSRF_HMAC_KEY` (at least 32 bytes, stored in Yandex Lockbox). Return the derived CSRF token in the login/refresh response body and expose a read-only `GET /auth/csrf` endpoint to re-issue it after a page reload, after validating the current session cookie. Keep the token in JavaScript memory only. Verify it server-side against the session ID resolved from the access/refresh cookie.
- Keep `AUTH_RATE_LIMIT_HMAC_KEY` separate from the CSRF key. Neither secret belongs in the repository or browser.

### Endpoint behavior

- `POST /auth/login`: validate credentials; set both cookies; return safe profile/session metadata and a CSRF token, never raw credentials.
- `POST /auth/register`: create account/profile transactionally, then establish the same cookie session (or require a subsequent login; choose one contract and test it consistently).
- `GET /auth/me`: authenticate from the access cookie and return the authoritative profile/role state.
- `GET /auth/csrf`: validate an active access or refresh session and return a session-bound CSRF token.
- `POST /auth/refresh`: read refresh cookie, rotate the refresh credential and access credential transactionally, set both replacement cookies, return a new CSRF token. Reuse detection must continue revoking the session family.
- `POST /auth/logout`: validate CSRF, revoke the session family, and clear both cookies.
- Password-change and admin routes: use the access cookie plus CSRF; continue resolving staff role from YDB on the server, never from browser-supplied role data.
- Temporary-password change: keep its current rate limit and mandatory password-replacement semantics; define whether it establishes a session only after the password change.

### API Gateway and Cloud Functions compatibility gate

Yandex documentation confirms that API Gateway payload v2.0 passes request cookies in a separate `cookies` array. Cloud Functions HTTP responses support `multiValueHeaders`, which can represent multiple response header values. However, the exact end-to-end behavior of repeated `Set-Cookie` headers through the chosen API Gateway integration has not yet been verified in this project. Add a dedicated integration test before relying on it. Do not call the Cloud Function's direct HTTPS endpoint for browser sessions: direct HTTPS invocation has different header filtering behavior and removes the ordinary `Cookie` request header.

## Required security tests before frontend integration

1. Login and registration set both cookies with exact flags, correct TTLs, and no token in JSON.
2. API Gateway v2 cookie parsing handles multiple cookies, malformed values, duplicate cookie names, and absent cookies safely.
3. Refresh rotates both cookies; an old refresh token cannot be reused; reuse revokes the family.
4. Logout revokes the family and clears both cookies; replayed credentials fail.
5. Cookie-authenticated GET and POST routes resolve the correct identity; inactive participants/staff are rejected.
6. Missing, null, and untrusted Origin values are rejected; an allowed Origin receives credentialed CORS headers; wildcard origin is never returned.
7. Missing, invalid, stale, or cross-session CSRF tokens are rejected for every mutating route.
8. No access/refresh credential appears in response JSON, logs, error messages, URLs, localStorage, or sessionStorage.
9. Browser tests cover reload, multiple tabs, idle expiry, mobile Safari/iOS, same-site subdomain requests, and cookie blocking.
10. Admin 10-minute idle timeout and explicit logout continue to work without signing out merely because a page is hidden or navigated between.

## Frontend dependency inventory

Repository source audit covered the JavaScript and HTML application files on the migration branch. The following files still contain direct Supabase SDK calls, REST/Edge Function calls, or Storage usage:

| File | Current Supabase dependency | Replacement area |
|---|---|---|
| `auth-ui.js` | Supabase Auth session lifecycle; register/login/password reset Edge Functions; participant profile reads; point transaction history/balance; achievements/progress/earned achievements; avatar config update; social-achievements Edge Function; local cached profile | Cookie auth API, profile API, economy API, achievements API, avatar/profile API |
| `site-access-guard.js` | Auth session; `site-access-status` Edge Function; auth-state subscription | `/auth/me` and site-access API; server-side route/data authorization |
| `admin.html` | Supabase Auth login/session; notification preferences; password-reset request reads/updates; admin Edge Functions for participant list, roles, points, history, nickname moderation and site-access mode | Admin auth/session API and server-side admin endpoints |
| `notifications.js` | Notifications and unread count; notification preferences; push subscriptions; staff profile lookup; Supabase Realtime `postgres_changes`; push setup/disable | Notifications/preferences API, push-subscription API, staff authorization, replacement realtime/polling delivery |
| `developer-requests.js` | Auth session; `developer-requests` Edge Function for submit/mine | Developer request API |
| `achievement-tracker.js` | Auth session; `gorizont-social-achievements` Edge Function | Achievements API |
| `daily-game-rewards.js` | Auth session; `complete-daily-game` Edge Function | Server-validated game completion/rewards API |
| `map-hunt-rewards.js` | Auth session; `complete-map-hunt` Edge Function | Server-validated map-hunt API |
| `backpack.js` | Auth session; `complete-game` Edge Function | Server-validated game completion API |
| `find-difference.js` | Auth session; `complete-daily-game` and `use-game-hint` Edge Functions | Game completion and hint API |
| `memory-game.js` | Auth session; `complete-daily-game` Edge Function | Server-validated game completion API |
| `maze.html` | Auth session; `complete-daily-game` Edge Function | Server-validated game completion API |
| `stereograms.html` | Auth session; RPC `submit_stereogram_answer`; reads `stereogram_answers` | Stereogram answer API and history API |
| `character/index.html` | Auth session; participant profile reads/updates; Storage bucket `participant-avatars` upload and public URL | Avatar/profile API and Yandex Object Storage migration |

### Edge Function inventory from the migration inventory document

The existing migration inventory lists 20 deployed functions:

- Auth: `register-user`, `login-user`, `change-participant-password`, `request-participant-password-reset`, `admin-reset-participant-password`.
- Game/rewards: `complete-game`, `complete-daily-game`, `complete-map-hunt`, `use-game-hint`.
- Achievements/social: `gorizont-social-achievements`.
- Admin: `admin-list-participants`, `admin-award-points`, `admin-deduct-points`, `admin-list-point-transactions`, `admin-update-participant-role`, `admin-moderate-nickname`, `admin-manage-site-access`.
- System: `site-access-status`, `developer-requests`, `send-web-push`.

The Edge Function source code is not present in the repository tree, so this is a name/consumer inventory, not a source-level audit of their business rules. Their deployed source, secrets, SQL/RPC calls, and error semantics must be reviewed from the Supabase project before replacements are accepted.

### Additional migration work that remains

- Inspect all 30 public tables, foreign keys, RLS policies, triggers, SQL functions/RPCs, and scheduled jobs against the live Supabase schema. The checked-in schema snapshot is useful but does not replace a current export.
- Audit Storage buckets, policies, avatar URL compatibility, and existing stored objects. The avatar builder currently uploads to `participant-avatars`; preserve existing avatars or provide a compatible migration path.
- Replace Supabase Realtime for notifications with a deliberate design (polling or another supported push/realtime approach). Do not silently drop unread-count updates or notification delivery.
- Preserve Web Push subscriptions and the VAPID-based browser flow; migrate subscription persistence and server-side `send-web-push` behavior.
- Replace all direct table access with authenticated API routes. Browser code must not become the authority for balances, roles, game rewards, or access mode.
- Recheck the source inventory after every frontend migration group; no production traffic or Supabase configuration changes until end-to-end acceptance passes.

## Next implementation sequence

1. Implement cookie parsing/serialization and CSRF/Origin middleware in the isolated auth prototype.
2. Add unit tests for cookie flags, Origin rejection, CSRF, refresh rotation, logout clearing, and v2.0 event shape.
3. Add a test-only API Gateway/Cloud Function integration check for repeated `Set-Cookie` delivery and browser credentialed requests.
4. Confirm the real website domain and choose a same-site API subdomain before creating the final cookie/CORS allowlist.
5. Only after the auth security gate passes, migrate the frontend auth adapter; then migrate the remaining API domains one by one.
