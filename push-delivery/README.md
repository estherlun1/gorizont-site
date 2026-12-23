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
  - `VAPID_PUBLIC_KEY` — optional override; defaults to the existing public key in source.

The VAPID private key is deliberately **not** a function environment variable. The dispatcher reads it from the protected GitHub Actions Secret `WEB_PUSH_VAPID_PRIVATE_KEY` and sends it only in the HTTPS body of an IAM-authenticated invocation. The function reads that transient payload with `context.getPayload()`, uses the key in memory for the current batch, and never stores or logs it. Do not commit the key, send it in chat, write it to YDB/Object Storage, or place it in browser code. Do not rotate it unless existing browser subscriptions will be renewed.

## Timer trigger

The worker processes at most 10 due entries per invocation. The current zero-paid-resource dispatcher polls every five minutes through GitHub Actions after it is enabled on the repository's default branch. GitHub schedules are best-effort and may be delayed or dropped under load; this is not a hard real-time guarantee. A Yandex Timer can be used instead only if the project later accepts the associated resource cost. The previous one-minute Yandex Timer example is not part of the current deployment:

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
