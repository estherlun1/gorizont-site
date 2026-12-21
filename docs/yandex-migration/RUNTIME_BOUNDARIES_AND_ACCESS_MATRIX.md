# Границы runtime-сервисов и матрица доступа YDB

Дата актуализации: 2026-12-21  
Статус: code split и интерфейсный preview реализованы в ветке; Cloud Functions и API Gateway ещё не развёрнуты; row-level ACL для runtime не подтверждены.  
Ветка: `feat/yandex-serverless-migration`  
Исходный commit кода для аудита: `72dbad1ff508b844086d353aa823fba6fbd2bc99`.

## 1. Зачем разделять runtime

Таблица `accounts` содержит `password_hash`, `password_hash_scheme` и состояние авторизации. Выдача права чтения на эту таблицу любой общей API-функции даёт ей возможность читать все строки таблицы, а не только запись текущего пользователя. Условие SQL `WHERE user_id = ...` не является границей IAM-доступа.

Поэтому будущая архитектура должна отделить операции проверки/изменения паролей от обычных бизнес-операций сайта. Это не меняет production: Supabase остаётся действующим источником истины до отдельного cutover.

## 2. Подтверждённое состояние ресурсов

| Назначение | Service account | ID | Текущие права |
|---|---|---|---|
| CI/CD | `ci-cd-github` | `aje4mdjrgljil3vqn3p0` | Folder roles: `storage.configViewer`, `ydb.editor`, `resource-manager.auditor`, `functions.admin` |
| Object Storage avatar | `gorizont-avatar-runtime` | `aje56djkuam467nvcdjs` | Bucket-level `storage.uploader` only; no direct YDB DB binding after operation `etn1cdi9g783vlkgjvv6` |
| General application API | `gorizont-api-runtime` | `ajepu2gibl0v08v4kvjs` | Database-level `ydb.auditor` reported on `gorizont-test`; no table-level row permissions confirmed |

Folder-wide `ydb.editor` on `ci-cd-github` remains a separate high-privilege issue. Do not remove it until workflows and deployment operations are inventoried and a replacement database-scoped role is tested.

## 3. Что делает текущий код (важно для рефакторинга)

В текущем commit `72dbad1`:
- `auth-prototype/index.js` создаёт один YDB driver и инициализирует auth, economy, support, notifications и social repositories в одной Cloud Function.
- `auth-prototype/http-handler.js` обслуживает маршруты `/auth/*`, `/profile/*`, `/economy/*`, `/site/*`, `/admin/*`, `/support/*`, `/notifications/*`, `/social/*`.
- `auth-prototype/ydb-repository.js` содержит доступ к `accounts` и `auth_identity_keys`, а также операции с `participants`, `staff_profiles`, `auth_sessions`, `auth_rate_limits` и `nickname_blocklist`.
- `auth-prototype/auth-core.js` выполняет регистрацию, bcrypt login, смену пароля, смену временного пароля и административный сброс пароля.
- `auth-prototype/session-core.js` проверяет access/refresh tokens через `auth_sessions` и проверяет активность участника/сотрудника.
- `auth-prototype/rate-limit-core.js` используется всеми HTTP-маршрутами и хранит счётчики в `auth_rate_limits`.
- Маршрут `/profile/me/avatar` сейчас проверяет session/CSRF, загружает файл в Object Storage и затем обновляет `participants.avatar_url` в той же функции. Нельзя просто переключить эту функцию на storage-only account: ей также нужен проверенный пользователь и обновление YDB.

## 4. Целевые границы сервисов (предварительный проект)

### A. Auth Function — отдельный runtime

Отдельная Cloud Function и отдельный service account `gorizont-auth-runtime` (ещё не создан).

Ответственность:
- регистрация и создание account;
- login и проверка bcrypt password hash;
- смена обычного и временного пароля;
- refresh / logout / session rotation;
- административный reset password;
- проверка уникальности username и nickname при регистрации;
- создание и отзыв auth sessions.

Auth Function — единственная публичная функция, которой разрешено читать `accounts.password_hash`. Внешний API не должен отдавать хеши или выполнять запросы к `accounts`.

### B. Application API Function — `gorizont-api-runtime`

Ответственность:
- профиль и настройки профиля;
- экономика, игры, подсказки, награды и достижения;
- друзья и социальные функции;
- обращения и ответы;
- notifications и push subscriptions;
- режим доступа и административные операции над участниками.

API должен самостоятельно проверять identity на каждом маршруте. На первом этапе рассматривается чтение `auth_sessions` (только SELECT) плюс проверка актуального статуса в `participants` / `staff_profiles`. Это позволит API валидировать и отзывать сессии, не предоставляя ему доступ к `accounts`. Необходимо проверить, что token/session material, читаемый из `auth_sessions`, не раскрывается клиенту и не попадает в логи.

Важная особенность: `auth_identity_keys` используется не только регистрацией — `ydb-social-repository.js` использует его для операций с nickname. Чтобы не давать Application API доступ к identity map, маршрут изменения nickname нужно либо перенести в Auth Function, либо отдельно спроектировать узкий внутренний сервисный вызов. Решение принять до выдачи ACL.

### C. Avatar Storage Function — `gorizont-avatar-runtime`

Ответственность:
- только PUT/overwrite WebP-объекта в `gorizont-avatars`;
- никакого прямого доступа к YDB;
- никакой доверенной идентификации из переданного браузером `user_id`.

Application API сначала проверяет cookie-session и CSRF, затем вызывает Avatar Storage Function как внутренний сервис. Вызов должен быть ограничен IAM identity Application API (scoped invoker permission на конкретную функцию), а ID участника должен передаваться только из проверенной server-side identity. Avatar Function выдаёт storage object URL; Application API затем обновляет `participants.avatar_url`.

До реализации нужно проверить поддерживаемый Yandex Cloud Functions service-to-service invocation и минимальную роль invoker на точный function resource. Не выдавать folder-wide invoker.

## 5. Предварительное разделение auth / application таблиц

### Auth Function (предварительно)

| Таблица | Операции в текущем коде | Комментарий |
|---|---|---|
| `accounts` | SELECT, INSERT, UPDATE | Содержит password hashes; только Auth Function |
| `auth_identity_keys` | SELECT, INSERT, DELETE | Регистрация и nickname identity; nickname route нужно перенести сюда |
| `auth_sessions` | SELECT, INSERT, UPDATE | Выпуск, проверка, ротация и отзыв сессий |
| `auth_rate_limits` | SELECT, UPSERT | Общий rate limiter; можно оставить общей таблицей или позднее разделить |
| `participants` | SELECT, INSERT, UPDATE | Регистрация и временные пароли; App API тоже использует отдельные поля профиля/ролей |
| `staff_profiles` | SELECT | Проверка административного субъекта |
| `nickname_blocklist` | SELECT | Проверка никнейма при регистрации |
| `password_reset_requests` | SELECT, INSERT, UPDATE | Очередь восстановления пароля: создание, чтение администратором, статусы и завершение |
| `notifications` | INSERT | Уведомить активных администраторов о новом запросе восстановления |
| `notification_preferences` | SELECT | Проверить push_enabled для адресата уведомления |
| `push_delivery_outbox` | INSERT | Добавить push-событие в очередь, если администратор включил push |

### Application API Function (предварительно)

| Таблица | Операции в текущем коде |
|---|---|
| `participants` | SELECT, UPDATE |
| `staff_profiles` | SELECT |
| `auth_sessions` | SELECT (для cookie identity/session validation) |
| `auth_rate_limits` | SELECT, UPSERT (общий rate limiter) |
| `nickname_blocklist` | SELECT (если nickname route остаётся в API; иначе перенести в Auth) |
| `developer_requests` | SELECT, INSERT, UPDATE |
| `developer_request_replies` | SELECT, INSERT |
| `notification_preferences` | SELECT, INSERT, UPDATE |
| `notifications` | SELECT, INSERT, UPDATE |
| `push_delivery_outbox` | INSERT |
| `push_subscriptions` | SELECT, INSERT, UPDATE, DELETE |
| `friend_requests` | SELECT, INSERT, UPDATE |
| `participant_friends` | SELECT, INSERT |
| `nickname_moderation_log` | INSERT |
| `achievements` | SELECT |
| `achievement_progress` | SELECT, UPSERT |
| `participant_achievements` | SELECT, UPSERT |
| `point_transactions` | SELECT, INSERT |
| `site_access_settings` | SELECT, UPSERT |
| `operation_idempotency` | SELECT, INSERT |
| `games` | SELECT |
| `game_results` | INSERT |
| `daily_reward_claims` | SELECT, INSERT |
| `game_daily_rewards` | INSERT |
| `hint_attempt_state` | SELECT, INSERT, UPSERT |
| `game_hint_sessions` | INSERT, UPSERT |
| `game_hint_uses` | INSERT |
| `achievement_event_keys` | SELECT, INSERT |
| `achievement_events` | INSERT |
| `stereogram_answers` | INSERT, SELECT | Сохраняет правильные ответы по четырём картинкам и восстанавливает прогресс |
| `stereogram_answer_keys` | SELECT, INSERT | Уникальность пары participant_id + image_number и защита от повторной награды |

Это матрица SQL-операций, извлечённая из пяти текущих YDB repositories, не окончательный список ACL. Перед выдачей прав проверить все helper calls, transaction paths, schema indexes, and route-level usage.

## 6. Маппинг SQL → минимальные элементарные права YDB

По документации YDB:
- SELECT → `ydb.granular.select_row`;
- INSERT / UPDATE / UPSERT / REPLACE → `ydb.granular.update_row`;
- DELETE → `ydb.granular.erase_row`.

Эти права являются слоями: кроме права на строковую операцию, субъекту нужны вышестоящие права на подключение и просмотр schema metadata в соответствующем scope. Не использовать `ydb.generic.write`, так как оно включает DDL-права, в том числе create/alter/remove schema objects. Не применять `scheme permissions set`: эта команда заменяет текущий набор прав субъекта на объекте и удаляет остальные ранее назначенные права. Использовать только добавление прав (`GRANT` / `scheme permissions grant`) после точного read-only аудита.

Документация:
- YDB access management: https://yandex.cloud/ru/docs/ydb/security/
- YDB GRANT rights: https://ydb.tech/docs/ru/yql/reference/syntax/grant
- YDB CLI scheme permissions: https://ydb.tech/docs/en/reference/ydb-cli/commands/scheme-permissions

## 7. Таблицы вне пяти текущих YDB repositories

В YDB существуют, но не попали в SQL-матрицу пяти перечисленных repositories:
- `activity_log`;
- `camp_sessions`;
- `enrollments`;
- `game_weekly_rewards`;
- `orders`;
- `password_reset_requests`;
- `products`;
- `push_delivery_attempts`;
- `stereogram_answers` (теперь используется Yandex App API);
- `weekly_reward_claims`.

Не считать их ненужными: ранее выполненный аудит Supabase/frontend указывает на `password_reset_requests` и `stereogram_answers`, а магазин/лагерные периоды/еженедельные награды требуют отдельной трассировки. До проверки frontend, legacy Edge/SQL behavior и migration schema не назначать им runtime permissions.

## 8. Следующие обязательные этапы (пока без прав и без deploy)

1. Повторить negative data test `SELECT COUNT(*) FROM accounts` именно под `gorizont-api-runtime` после переноса auditor binding.
2. Создать `gorizont-auth-runtime` без ролей/ключей; до готовности отдельной Auth Function не выдавать ему data ACL.
3. Разделить текущий monolithic handler на Auth Function и Application API Function, сохранив одинаковые cookie/CSRF/session semantics и API response contracts.
4. Перенести nickname identity-map operation в Auth Function или обосновать отдельный доступ API к `auth_identity_keys`.
5. Определить общий способ проверки сессии: App API может иметь только SELECT на `auth_sessions` + проверку `participants`/`staff_profiles`; Auth Function сохраняет права изменения сессий. Не давать API доступ к `accounts`.
6. Выделить Avatar Storage Function: только внутренний вызов от App API, authenticated by Yandex IAM invocation; avatar SA не получает YDB roles.
7. Подготовить тесты на каждую группу маршрутов, session refresh/revocation, CSRF, cross-user access denial, password hash isolation, upload overwrite и error behavior.
8. Лишь после успешных тестов применить точечные table ACL на `gorizont-test`; затем read-only audit и negative/positive integration tests.
9. Отдельно разобрать и сузить folder-wide `ydb.editor` у `ci-cd-github`, не ломая CI/deploy workflows.

## 9. Запреты до прохождения проверки

- Не выдавать `ydb.viewer`, `ydb.editor` или `ydb.admin` приложению.
- Не выдавать `ydb.generic.write` на root/schema/table.
- Не выполнять `GRANT`, `REVOKE`, `ALTER GROUP` и schema changes до утверждения полной матрицы.
- Не запускать функции с реальными пользовательскими данными.
- Не менять Supabase production, frontend DNS или домен.
- Не создавать постоянные VM, NAT Gateway или платные always-on ресурсы.


## 10. Реализация первого code split на ветке (2026-12-20)

Новый service account:
- `gorizont-auth-runtime`: `ajemq3g7s6634k97a231`; ACTIVE; currently no roles, no DB binding, no keys.

Кодовые точки входа:
- Auth Function: `auth-prototype/index.js` → `handler` (`index.handler`).
- App API Function: `auth-prototype/api-index.js` → `handler` (`api-index.handler`).

Оба используют общий HTTP handler, но с разными статическими allowlists:
- `AUTH_ROUTE_ALLOWLIST` — только регистрации, входа, refresh/logout, смены пароля, смены временного пароля и административного сброса пароля.
- `APP_ROUTE_ALLOWLIST` — бизнес API, профиль, access, economy, support, notifications, friends/social; маршруты, требующие password/account access, блокируются на уровне handler до вызова repository methods.

App API использует `ydb-app-session-repository.js`. У него нет методов:
- чтения/изменения `accounts`;
- чтения/изменения `auth_identity_keys`;
- регистрации и проверки password hashes;
- создания/ротации/отзыва auth sessions;
- смены/сброса паролей.

В App API намеренно пока не включены `/profile/me/avatar` и `/social/nickname`:
- avatar upload должен идти через отдельную Avatar Storage Function под `gorizont-avatar-runtime` с internal IAM invocation;
- nickname changes требуют записи в `auth_identity_keys`; сначала их нужно перенести за Auth service boundary.

App API читает `auth_sessions` (только для проверки сессионных hash/metadata), `participants` и `staff_profiles`, а также обновляет `auth_rate_limits`. Это нужно явно отразить в будущем ACL. Рассмотреть Auth introspection / short-lived signed assertion, чтобы не предоставлять API прямой SELECT к полной таблице сессий.

Code split не означает deployment:
- Cloud Functions не создавались;
- API Gateway не создавался;
- IAM/table ACL для Auth SA не назначались;
- API SA сохраняет только database-scoped `ydb.auditor`;
- avatar SA сохраняет bucket-scoped `storage.uploader`, YDB binding отсутствует;
- frontend и production Supabase не менялись.

До назначения row-level ACL провести positive/negative YDB integration tests под каждой runtime identity и убедиться, что таблица `accounts` недоступна App API.

## 11. Поток восстановления пароля (2026-12-21)

Реализован в ветке feat/yandex-serverless-migration, но ещё не развернут в Cloud Functions и не подключён к основной форме сайта.

Auth routes:
- POST /auth/password-reset-requests — публичный запрос. Проверяются синтаксис логина, ФИО и ника; репозиторий сопоставляет точные нормализованные значения с активным участником. Ответ не раскрывает, найден ли аккаунт.
- Ограничения: 3 попытки на логин и 20 на IP за 24 часа; активный дублирующий запрос подавляется в течение 15 минут.
- GET /auth/admin/password-reset-requests — очередь, доступная только активной роли admin.
- POST /auth/admin/password-reset-requests — действия mark_in_progress, reject, issue_temporary_password; обязательны действующая cookie-сессия и CSRF.
- Выдача временного пароля выполняется в одной serializable transaction: bcrypt hash, must_reset_password, срок 24 часа, сброс temporary_password_claimed_at, отзыв старых auth sessions, статус completed и handled_by.
- Пароль показывается администратору один раз и никогда не сохраняется в password_reset_requests.
- При создании запроса уведомление и (при push_enabled) запись push_delivery_outbox создаются в той же транзакции.

Дополнительные таблицы и права Auth runtime:
- password_reset_requests: SELECT, INSERT, UPDATE.
- notifications: INSERT.
- notification_preferences: SELECT.
- push_delivery_outbox: INSERT.
Эти права добавлены в SQL-матрицу проектирования, но ещё не выданы как YDB ACL. До выдачи проверить positive/negative access от Auth runtime и не выдавать ему общий ydb.editor.

Integration workflow должен проверить этот поток на синтетических пользователях с очисткой только созданных fixtures. Нулевые production-данные Supabase и другие пользовательские строки YDB не должны изменяться.
## 12. Runtime identity ACL inventory — 2026-12-21

Read-only workflow: `.github/workflows/audit-ydb-runtime-acl-readonly.yml`, run `50682680382` (success). It queried the database root and the relevant Auth/App tables with `scheme permissions list`, under the CI/CD identity `ci-cd-github`.

Observed output:
- Each listed table reported `Permissions: none` for direct object bindings.
- The `Effective permissions` lists contained a set of service-account/group principals, but did not contain the known IDs of `gorizont-auth-runtime` (`ajemq3g7s6634k97a231`) or `gorizont-api-runtime` (`ajepu2gibl0v08v4kvjs`).
- The database IAM report separately reported `ydb.auditor` for runtime accounts; this must not be interpreted as proof of the required row-level SELECT/INSERT/UPDATE/DELETE access.
- The audit did not impersonate either runtime identity and made no changes.

Conclusion: **do not deploy the Auth/App Functions as live endpoints yet**. First establish the precise YDB access model for the two runtime identities, add only the table/row operations in this document's matrix, and run positive plus negative access tests. In particular, App API must be denied access to `accounts` and `auth_identity_keys`.

Additional requirement for deployment:
- Before binding a runtime account to a Cloud Function version, verify CI has the required `iam.serviceAccounts.user`/service-account-use binding on that exact account.
- For private Cloud Function invocation from API Gateway, use a dedicated/in-scope invoker identity with `functions.functionInvoker` on the target function only; do not make a function public or reuse the broad CI identity as an end-user-facing runtime identity.

## 9. Дополнение: миграция стереокартинок в App API (2026-12-21)

Ветка содержит методы:
- GET /economy/stereograms/progress — сервер возвращает только список уже разгаданных изображений для текущего участника.
- POST /economy/stereograms/answer — сервер сам определяет правильный вариант и присуждает награду; participant ID и wallet type клиентом не передаются.

Таблицы:
- stereogram_answers: история принятых ответов;
- stereogram_answer_keys: составной PK (participant_id, image_number), не допускает повторно сохранить картинку и начислить награду;
- point_transactions и operation_idempotency: 10 горизонтиков за новую картинку и однократный бонус +10 за полный комплект;
- achievement_event_keys, achievement_events, achievement_progress, participant_achievements: однократная запись события завершения и разблокировка соответствующего достижения.

Прямой доступ браузера к Supabase RPC submit_stereogram_answer и SELECT stereogram_answers остаётся только в legacy fallback вне Yandex preview. В preview ответ и прогресс идут через Yandex App API.
Точечная ACL-матрица App API должна включать перечисленные таблицы. Для stereogram_answer_keys дополнительно нужны SELECT, INSERT; для stereogram_answers — SELECT, INSERT. Не выдавать App API доступ к accounts/password_hash или auth_identity_keys.
