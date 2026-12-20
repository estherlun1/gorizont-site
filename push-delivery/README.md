# YDB Web Push delivery worker

This worker drains `push_delivery_outbox` and sends browser Web Push messages.
It is intended for a Yandex Cloud Functions Node.js 22 runtime.

## Function settings

- Entrypoint: `index.handler`
- Runtime: `nodejs22`
- Working directory: `push-delivery`
- Install dependencies from `package.json`
- Environment:
  - `YDB_CONNECTION_STRING` — connection string for the YDB database.
  - `VAPID_PRIVATE_KEY` — the existing private key paired with the public key in `notifications-yandex.js`.
  - `VAPID_PUBLIC_KEY` — optional override; defaults to the existing public key in source.

The VAPID private key must never be committed to this repository, sent in chat, written to YDB, or placed in browser code. Use a protected secret source when configuring the function. Do not rotate the key unless existing browser subscriptions will be renewed.

## Timer trigger

The worker processes at most 10 due entries per invocation. A one-minute timer is sufficient for the current queue size:

```text
* * ? * * *
```

Yandex timer cron expressions use UTC. Configure the timer to invoke this function using a service account with `functions.functionInvoker` permission. The function's own execution identity needs only the YDB permissions required to read notifications, preferences, subscriptions and the outbox, update outbox state and remove expired subscriptions.

Do not create a public API Gateway route for this worker. It is an internal timer target.

## Delivery behavior

- Respects both `push_enabled` and the per-notification preference.
- Uses the existing public VAPID key so currently registered browsers remain compatible when the matching private key is securely configured.
- Deletes subscriptions rejected with HTTP 404 or 410.
- Retries temporary failures with exponential delay, capped at one hour.
- Stops retrying after eight attempts and marks permanent client errors as failed.
- Uses a 10-minute lease so a crashed invocation can be recovered by a later timer tick.
- Does not log subscription endpoints, browser encryption keys, VAPID keys, or provider response bodies.

The outbox table is created by `database/ydb/schema/008_push_delivery_outbox.yql`. Per-browser delivery state is stored in `database/ydb/schema/009_push_delivery_attempts.yql`. Successful devices are marked delivered independently, so a later retry is sent only to a device that has not completed delivery. Social and support notification transactions add outbox records atomically with the notification.

## Local checks

```bash
npm install
npm test
```

Tests inject a fake push sender and never contact real browser push services.
