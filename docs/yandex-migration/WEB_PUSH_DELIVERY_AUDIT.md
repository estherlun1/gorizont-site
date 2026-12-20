# Web Push delivery migration audit

## Existing Supabase behavior

The active Supabase Edge Function `send-web-push` (version 5 at the time of this audit) receives a database webhook for an INSERT into `public.notifications`.

The source notification rows are created by three database triggers:
- a pending friend request creates `friend_request`;
- accepting a friend request creates `friend_accepted`;
- a new bug report creates `admin_bug_report`, and an admin reply creates `developer_reply`.

The legacy `gorizont_notification_enabled` rule uses these defaults when no preference row exists: friend requests, accepted requests, messages and developer replies are enabled; admin bug reports are disabled. The YDB repositories preserve these defaults.

It:
- accepts only notification INSERT events containing `id` and `user_id`;
- checks the per-user `push_enabled` setting and the notification-type preference;
- supports the types `friend_request`, `friend_accepted`, `message`, `developer_reply`, and `admin_bug_report`;
- loads every browser subscription for the notification recipient;
- sends the title, body, link and notification ID as the browser payload;
- uses a 24-hour Web Push TTL;
- removes subscriptions rejected with HTTP 404 or 410;
- uses the existing public VAPID key and the private `VAPID_PRIVATE_KEY` secret.

The browser service worker `sw.js` expects the payload fields `title`, `body`, `url`, and `tag`. The new worker preserves these fields and the existing public VAPID key, so existing subscriptions remain compatible when the same private key is securely provided.

## Yandex implementation in this branch

- `database/ydb/schema/008_push_delivery_outbox.yql` creates a durable queue keyed by notification ID.
- The friend and support repositories add an outbox row in the same YDB transaction as the notification when browser push is enabled.
- `push-delivery/index.js` claims due entries with a lease, checks current preferences, sends to each subscription, removes expired subscriptions, retries transient failures and stops after eight attempts.
- The worker writes only safe error labels; it does not persist provider error bodies or browser encryption secrets.
- The worker is designed for a private Yandex Cloud Functions Node.js 22 function invoked by a timer. It must not be exposed through a public API Gateway route.

## Verification completed

- Unit tests cover preference checks, successful delivery, disabled preferences, missing subscriptions, expired endpoints, temporary failures, permanent failures, retry delay and the Cloud Function invocation context.
- A real YDB integration test creates a synthetic notification, preference row, browser subscription and outbox row. It invokes the worker with a fake push sender, verifies that the outbox entry becomes `delivered`, and deletes the synthetic rows.
- No real browser receives a test notification.

## Remaining activation requirements

1. Confirm the full social/support integration test passes on `gorizont-test`.
2. Provide the existing private VAPID key to the function through a protected secret source. The key must not be committed, stored in YDB or placed in ordinary function environment variables.
3. Deploy the private Cloud Function and its service-account permissions.
4. Create an internal timer trigger (one-minute schedule) only after the function version is validated.
5. Keep the Supabase sender and production pages unchanged until the full migration is approved.

The old Supabase database webhook currently calls the legacy sender using a project API secret embedded in its trigger arguments. This secret is not copied into the Yandex implementation or this document. It must be removed from the trigger configuration and rotated during the approved cutover; do not disable the active production trigger before the Yandex sender is live and verified.

The private VAPID key value is not in this repository. Do not rotate the key casually: existing browser subscriptions depend on the matching key pair.
