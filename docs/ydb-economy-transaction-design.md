# YDB economy and game-reward transaction design

Status: design only; no production code, data, or deployment changed.
Target: isolated `gorizont-test` only.

## Source behavior captured from the active Supabase implementation

The current production behavior was inspected read-only from Edge Functions and PostgreSQL function definitions on 2026-12-17. These rules are compatibility requirements, not permission to change the live implementation.

### Game completion and rewards

- Backpack completion accepts exactly the 16 expected item IDs (`good_01` … `good_16`), then calls the shared game-completion reward routine.
- Map Hunt accepts exactly the 8 expected item IDs (`map_01` … `map_08`), then calls the same shared routine.
- The shared daily reward routine validates an active participant, access mode, active game, score rules, and idempotency key. It creates a `game_results` row, claims a participant/game/Moscow-calendar-day reward slot, and only then appends the `point_transactions` ledger entry.
- Daily reward values and validation are currently configured in the database routine:
  - backpack: score 16, 20 points;
  - map_hunt: score 8, 20 points;
  - character_builder: score 1, 10 points;
  - find_difference_1…4: score 7, 25 points;
  - memory_easy: score 0…5, 65 points;
  - memory_medium: score 0…8, 75 points;
  - memory_hard: score 0…10, 85 points;
  - maze: score 0…10, 85 + 6 × score points.
- The daily claim date is calculated in `Europe/Moscow`, not UTC.
- A repeated idempotency key returns a duplicate result; a second valid attempt on the same game/day is recorded but receives no second daily reward.
- The active Edge Function's request allowlist and the database routine's accepted slugs are not identical in every path. Preserve the authoritative database validation and reconcile endpoint allowlists during implementation; do not silently broaden rewards.

### Hints

- Paid hints are currently limited to the Find Differences game.
- The first two hints per attempt are free; hints 3–5 cost 5 points each; later hints cost 10 points each.
- The current implementation deducts from the regular wallet, records the hint use and post-deduction balance, and treats a repeated idempotency key as a duplicate only when it belongs to the same participant/game/attempt.
- Insufficient balance does not consume the hint.

### Achievements

- Achievement events are allowlisted and deduplicated by participant + event key.
- Each accepted event increments configured progress; thresholds can unlock multiple levels in one event.
- Each newly unlocked level creates a point-ledger entry with a stable key derived from participant + achievement code + level, and updates the participant's earned-achievement record.
- Duplicate event submissions must not increment progress or pay twice.

### Staff adjustments

- Only an active staff profile with role `admin` or `creator` may award or deduct points.
- Manual award is currently capped at 1–1000 points per request; manual penalty is capped at 1–100.
- Penalties require an active participant and sufficient regular-wallet balance. The current PostgreSQL routine serializes deductions per participant before checking the ledger balance.
- The current manual-award endpoint chooses `winter_test` wallet only when the site is in `winter_test` mode; otherwise it uses `regular`. The current penalty routine uses `regular`. Preserve this distinction unless the product owner approves a behavior change.

## Required invariants for the YDB implementation

1. **Ledger is authoritative.** `point_transactions` remains the source of truth. Do not trust a balance sent by the browser or introduce an independently editable balance.
2. **Atomic reward.** A successful game completion, its daily/weekly claim, its result row, and its point transaction must commit together. No partial reward state.
3. **Idempotency is enforced by primary keys.** A nullable text column alone is not a uniqueness guarantee in YDB. Use dedicated guard tables whose primary keys encode the uniqueness scope.
4. **Concurrent duplicate requests are safe.** Two simultaneous requests with the same key or for the same daily reward slot must result in at most one ledger credit.
5. **Wallet isolation.** Regular and winter-test ledgers are calculated separately; never combine their balances.
6. **Server owns all decisions.** Participant identity comes from the authenticated session; reward values, score validation, access mode, wallet type, role, and date are computed server-side.
7. **Retry safety.** Retry only the complete transaction on a YDB transaction conflict. Reuse the same idempotency key and never generate a new key during an internal retry.
8. **No production cutover.** Keep the live Supabase functions, SQL routines, frontend calls, and data untouched until test implementation and explicit approval.

## Proposed YDB guard tables

These are proposed additions, not yet applied:

- `operation_idempotency`: primary key `(scope, idempotency_key)`; stores participant, operation type, and the canonical result payload. Scope prevents accidental key collisions between unrelated operations.
- `daily_reward_claims`: primary key `(participant_id, game_id, reward_date)`; records the single daily reward slot and its result/points/wallet.
- `weekly_reward_claims`: primary key `(participant_id, game_id, week_start)`; records the single weekly reward slot.
- `achievement_event_keys`: primary key `(participant_id, event_key)`; prevents duplicate event progress.
- `hint_attempt_state`: primary key `(participant_id, game_slug, attempt_id)`; stores the authoritative number of hints already consumed.
- If the final YDB transaction API cannot safely detect conflicting reads/writes for a ledger-balance check, add a per-participant-wallet serialization row and update it in the same transaction. The ledger remains authoritative; this row is only a concurrency guard, not a balance.

The existing `game_daily_rewards`, `game_weekly_rewards`, `achievement_events`, and `game_hint_sessions` remain the history/detail tables. Guard tables provide the uniqueness that PostgreSQL constraints currently supply.

## Transaction outlines

### Complete game

1. Authenticate and resolve participant UUID from the verified session.
2. Validate active participant, site access mode, game status, score and game-specific proof.
3. Claim `operation_idempotency(scope='game-completion', key)`; if already claimed, return its stored response.
4. Insert game result.
5. Claim the Moscow-calendar daily slot. If already claimed, store/return the valid `daily_limit` outcome without a point transaction.
6. If awarded, insert one positive `point_transactions` row using a stable transaction idempotency key.
7. Persist the canonical response and commit all writes in one serializable read-write transaction.

### Spend a hint

1. Authenticate and validate the game, attempt, hint number and request key.
2. Lock/claim the operation key and serialize updates to the participant + game + attempt state.
3. Derive the next hint number and price on the server.
4. Calculate the regular-wallet balance from the ledger inside the same transaction.
5. If funds are insufficient, return without writing a debit or advancing hint state.
6. Otherwise append the negative ledger entry (if price > 0), append the hint-use detail and update attempt state atomically.

### Achievement event

1. Authenticate and check active participant/access mode and the event allowlist.
2. Claim `(participant_id, event_key)`; duplicate means no progress change.
3. Read active achievement criteria and current progress.
4. Update progress and newly reached levels.
5. For each new level, append a ledger credit with a deterministic idempotency key and upsert the earned-level detail.
6. Commit event key, progress, earned records and ledger rows atomically.

### Manual award / penalty

1. Authenticate staff and load the active role from `staff_profiles`; never accept role from request body.
2. Validate target participant, amount, reason and site wallet mode.
3. For penalties, serialize concurrent spends for the participant's regular wallet and calculate available balance from regular-wallet ledger rows.
4. Append one ledger row with a server-generated operation key; return the resulting balance for the relevant wallet.
5. Keep staff actor UUID in `created_by` and preserve audit logging.

## Test matrix before any endpoint is deployed

- Valid game completion credits exactly once.
- Same key + same participant + same payload returns the original result.
- Same key reused by another participant or for a different payload is rejected.
- Two concurrent completions for one daily slot produce at most one reward.
- A second valid completion on the same Moscow date records the result but awards zero.
- The next Moscow date allows a new daily reward.
- Boundary cases around 00:00 Europe/Moscow are correct.
- Invalid item sets, score, inactive game, inactive participant and restricted access are rejected.
- Wallets remain isolated in regular and winter-test modes.
- Duplicate achievement event does not increment progress or pay again.
- One event crossing multiple thresholds pays each newly unlocked level once.
- Duplicate paid-hint request does not debit twice; insufficient funds does not consume a hint.
- Two concurrent penalties cannot overspend the same regular-wallet balance.
- Unauthorized/inactive staff cannot award or deduct; participant-supplied role is ignored.
- Every successful debit/credit has exactly one ledger row and a stable idempotency reference.

## Next implementation sequence

1. Add and audit the guard-table YQL in the migration branch.
2. Apply only to `gorizont-test` and verify empty tables.
3. Implement a pure domain layer and deterministic unit tests without database credentials.
4. Implement YDB repository transactions and concurrency tests against synthetic test rows only.
5. Review cost/quota implications before any Cloud Function or API Gateway deployment.
6. Do not export production data or change frontend/production Supabase without a separate explicit approval.
