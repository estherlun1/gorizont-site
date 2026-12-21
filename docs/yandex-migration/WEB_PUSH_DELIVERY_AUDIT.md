# Web Push delivery migration audit

Дата актуализации: 2026-12-20  
Ветка: `feat/yandex-serverless-migration`  
Production sender and browser pages remain on Supabase.

## 1. Existing Supabase behavior

The active Supabase Edge Function `send-web-push` (version 5 at the time of the source audit) receives a database webhook for an INSERT into `public.notifications`.

The source notification rows are created by database logic:
- a pending friend request creates `friend_request`;
- accepting a friend request creates `friend_accepted`;
- a new bug report creates `admin_bug_report`;
- an admin reply creates `developer_reply`.

Legacy notification preferences default to enabled for friend requests, accepted requests, messages and developer replies; admin bug reports are disabled by default. Push delivery additionally checks `push_enabled`.

The sender:
- handles `friend_request`, `friend_accepted`, `message`, `developer_reply`, `admin_bug_report`;
- sends the title, body, link and notification ID as the browser payload;
- uses a 24-hour Web Push TTL;
- removes subscriptions rejected with HTTP 404 or 410;
- uses the legacy public VAPID key and a private VAPID key.

The browser service worker `sw.js` expects `title`, `body`, `url`, and `tag`. The new worker preserves this payload contract and the public VAPID key, so existing subscriptions are compatible only when the matching private VAPID key is safely supplied.

The legacy Supabase webhook contains a project secret in its saved request configuration. Its value is intentionally not copied into this repository or this report. Remove and rotate that old secret only during approved cutover, after the Yandex sender is running and verified.

## 2. Yandex implementation in this branch

### Durable queue and transactional event creation

- `database/ydb/schema/008_push_delivery_outbox.yql` creates `push_delivery_outbox`, keyed by notification ID.
- Friend and support repositories insert the notification and its outbox row within the same YDB transaction when both push preferences are enabled.
- A saved in-app notification is not rolled back because a later push attempt fails.

### Per-browser delivery state

- `database/ydb/schema/009_push_delivery_attempts.yql` creates `push_delivery_attempts`, keyed by `(notification_id, subscription_id)`.
- Each browser subscription has its own status, attempt count, next attempt time, lease and safe error label.
- A device already marked `delivered` is not sent the same notification again when another device fails.
- Transient failures are retried with exponential delay: 1 minute initially, doubling to a maximum of 1 hour, up to 8 attempts.
- Claims use a 10-minute lease to limit concurrent duplicate processing.
- HTTP 404/410 subscriptions are deleted as expired.
- Permanent rejection and exhausted retries stop further attempts for that device.
- Provider response bodies, encryption keys and raw browser subscription secrets are not written to logs or error fields.

### Worker runtime

- `push-delivery/index.js` is a private Yandex Cloud Functions Node.js 22 handler.
- It receives an invocation IAM token from the Cloud Function context and uses it to connect to YDB; no static YDB key is committed.
- It is a private function; it must not be exposed through the public user-facing API Gateway.
- The function runtime uses its own service-account IAM token from the invocation context to connect to YDB.
- The VAPID private key is not read from function environment variables. The handler now accepts it only from the authenticated HTTPS invocation payload (via Yandex Node.js context `getPayload()`), validates its type/size, uses it in memory, and never writes it to YDB or logs.
- It preserves the legacy VAPID public key and 24-hour TTL.

## 3. Verification completed

### Unit tests

GitHub Actions run #17 `50624516860`, commit `ef4d30df29b5`: `success`, 17 tests passed, 0 failed. Covered:
- preference-to-event mapping;
- successful send;
- disabled global and per-type preferences;
- missing/expired subscriptions;
- retries, permanent failures, attempt exhaustion and safe error labels;
- per-device retry isolation (no duplicate send to an already successful device);
- Cloud Function invocation IAM token and driver cleanup.

### Real YDB integration

GitHub Actions run #6 `50624516846`, commit `ef4d30df29b5`: `success`.

The workflow:
1. exchanged GitHub OIDC for a temporary Yandex IAM token;
2. connected to the isolated `gorizont-test` database;
3. applied schemas 008 and 009;
4. created one synthetic notification, preference row, outbox row and two browser subscriptions;
5. invoked the real worker logic with a fake push sender;
6. verified both per-device attempts were delivered and the successful device was not sent a duplicate while the second device was retrying;
7. removed the synthetic attempt, outbox, subscription, notification and preference rows.

The log confirms:
- worker delivered both per-device attempts;
- no production data was touched;
- synthetic push fixtures were cleaned.

**Important:** the push sender was deliberately replaced with a fake function. No real Web Push provider or browser received a notification. This test proves the YDB queue/attempt state and worker control flow, not external provider delivery.

## 4. Activation blockers

1. **VAPID private key:** its value is not in the repository. It must be preserved from the existing Supabase sender (do not generate a replacement, because existing browser subscriptions depend on the matching key pair) and stored as a GitHub Actions Secret named `WEB_PUSH_VAPID_PRIVATE_KEY`. The key will only be included in the body of an IAM-authenticated call to the private Yandex function; it must not be added to function environment variables, YDB, Object Storage, logs, artifacts, or workflow summaries. The current handler was changed to accept this transient payload; unit tests now cover this path.
2. **Runtime identity and ACL:** a dedicated `gorizont-push-runtime` service account is still required. It must receive only table-scoped rights for notifications, notification preferences, push subscriptions, push outbox and push attempts. The CI identity must receive `iam.serviceAccounts.user` and `iam.serviceAccounts.tokenCreator` on this exact account, plus `functions.functionInvoker` on the deployed push function.
3. **Private function and scheduler:** the push Cloud Function has not been deployed. To avoid a paid Yandex Timer or Lockbox, the planned dispatcher is GitHub Actions, every five minutes, calling the private function with a short-lived IAM token. The actual worker, YDB reads/writes and provider delivery remain inside Yandex Cloud. The repository is public, so standard GitHub-hosted runners are free and unlimited; however GitHub schedule events only run on the default branch, have a five-minute minimum interval, and may be delayed or dropped under load. This is a low-cost/best-effort delivery cadence, not a hard real-time guarantee. A Yandex Timer with Lockbox would be the more self-contained option, but Lockbox is billable and remains excluded by the project's zero-paid-resource requirement.
4. **Production cutover:** keep the existing Supabase sender and production pages unchanged until the Yandex sender is deployed, provider delivery is validated, and the full migration is approved.

## 5. Safety notes

- The private VAPID key is intentionally absent from the repository and from Cloud Function environment variables. Do not rotate it casually: existing browser subscriptions depend on the matching key pair.
- The old Supabase webhook secret is not copied into the Yandex implementation. Rotate it during approved cutover.
- Current integration uses synthetic data and fake push delivery only.
- No production notification, push subscription or user data was changed.


## 6. Zero-paid-resource activation design — 21 December 2026

The current branch now uses a transient-key model for the private push worker:

1. Store the existing VAPID private key as GitHub Actions Secret `WEB_PUSH_VAPID_PRIVATE_KEY`; do not commit it.
2. GitHub Actions exchanges its OIDC token for a short-lived Yandex IAM token using `ci-cd-github`.
3. The workflow invokes a **private** Yandex Cloud Function over HTTPS with `Authorization: Bearer <IAM token>`; its only function-invoker subject is the CI service account.
4. The workflow sends `{"vapid_private_key":"..."}` in the HTTPS JSON body. Yandex Node.js `context.getPayload()` parses the body. The function uses the private key only in memory for the current batch and does not persist or log it.
5. The function uses its own dedicated runtime service account and `context.token.access_token` for YDB access; GitHub does not read notification rows, push subscriptions or outbox data.
6. GitHub Actions runs the dispatcher on a five-minute schedule after the workflow is merged into the repository's default branch. The function processes up to ten queued notifications per invocation and uses the existing lease/retry/idempotency rules.

This keeps user notifications and subscription data in YDB and performs the Web Push send from Yandex Cloud. The only sensitive value passed through GitHub is the VAPID private key itself. Standard GitHub-hosted runners are free and unlimited for public repositories; GitHub schedule events have a five-minute minimum interval, run only on the default branch, and may be delayed/dropped during high load. This design therefore avoids Yandex Lockbox and a Yandex Timer, at the cost of best-effort scheduling and up-to-five-minute polling latency.

The branch now contains both `.github/workflows/deploy-yandex-push-worker.yml` and `.github/workflows/dispatch-yandex-push-delivery.yml`. The deploy workflow is gated and locked to `gorizont-test`; it refuses public invoker bindings, binds only the CI service account to invoke the private function, checks runtime YDB scope, and sets only `YDB_CONNECTION_STRING` in function environment. The dispatcher has a five-minute schedule and requires the explicit GitHub Repository Variable `PUSH_DELIVERY_ENABLED=true`; without that kill switch it does not invoke the function. The HTTP handler returns the Yandex Cloud Functions response envelope (`statusCode`, headers and JSON body), and its tests verify the response contract. The deployment workflow does not receive the VAPID secret at all; the dispatcher scopes it to its validation and invocation steps only. Safety workflow #52 / `50829670154` verifies the dispatcher kill switch and secret scoping.

The workflows are prepared but have not been run; no Push runtime or Cloud Function has yet been created. Remaining setup is the dedicated runtime service account and its exact IAM/YDB bindings, `PUSH_RUNTIME_SERVICE_ACCOUNT_ID`, the original `WEB_PUSH_VAPID_PRIVATE_KEY` GitHub Secret, and explicit enablement of the scheduler only after a successful private function smoke test.
