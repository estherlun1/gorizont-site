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
- It is intended to be invoked by an internal timer. It must not be exposed as a public user-facing API Gateway endpoint.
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

1. **VAPID private key:** its value is not in the repository. It must not be committed, stored in YDB, written to logs, or placed in ordinary unprotected environment values. The chosen protected secret mechanism must be checked against the project's zero-paid-resource rule. Lockbox is currently excluded from the free-tier design, so production activation is blocked until a safe and acceptable option is confirmed.
2. **Runtime identity:** the GitHub CI service account is not the Cloud Function runtime identity. A dedicated runtime service account and minimum YDB permissions must be confirmed before deploying the worker.
3. **Function and timer:** no private Cloud Function or internal timer trigger has been deployed/confirmed. The IAM audit recorded an empty Cloud Functions list.
4. **Production cutover:** keep the existing Supabase sender and production pages unchanged until the Yandex sender is deployed, provider delivery is validated, and the full migration is approved.

## 5. Safety notes

- The private VAPID key is intentionally absent from the repository. Do not rotate it casually: existing browser subscriptions depend on the matching key pair.
- The old Supabase webhook secret is not copied into the Yandex implementation. Rotate it during approved cutover.
- Current integration uses synthetic data and fake push delivery only.
- No production notification, push subscription or user data was changed.
