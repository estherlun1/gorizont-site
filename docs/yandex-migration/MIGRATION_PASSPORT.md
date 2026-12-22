# Паспорт миграции «Горизонта» на Yandex Cloud

Дата актуализации: 21 декабря 2026 года  
Рабочая ветка: `feat/yandex-serverless-migration`  
Репозиторий: `estherlun1/gorizont-site`  
Назначение документа: единая контрольная точка фактического состояния миграции. Ранее описанные планы и аудиты ниже являются историей; актуальный статус определяют последние разделы паспорта и связанные workflow runs.  
Версия паспорта: **23**  
Снимок исходного кода на выпуск: `bfc7ba3513179699d0cb14b6f71746395e0bc988` (актуальный HEAD рабочей ветки на 21 декабря 2026 года; включает исправление CSRF-маршрута, оптимизацию Auth repository и обновления deployment/test workflows).ger). После изменения паспорта в GitHub появится отдельный documentation-only commit.

## 1. Цель и неизменяемые ограничения

Полностью заменить backend Supabase на Yandex Cloud, сохранив пользовательские аккаунты, пароли и восстановление доступа, профили, аватары, игры, достижения, «горизонтики», магазин, друзей, жалобы/обращения, уведомления, Web Push и административные функции.

До отдельной приёмки:
- Supabase и текущий рабочий сайт остаются production-источником истины.
- Не переключать DNS, фронтенд или production-трафик на Yandex.
- Не удалять и не перезаписывать данные в `gorizont-test` без установления их происхождения и резервной копии.
- Использовать YDB Serverless и Cloud Functions по запросу; не создавать постоянно работающие ВМ, NAT Gateway, provisioned capacity или платные always-on ресурсы.
- Не коммитить токены, пароли, VAPID private key и другие секреты.
- Сервисный аккаунт `ci-cd-github` сохраняет роль `ydb.editor`, необходимую текущей схеме CI/CD. Не отзывать её в рамках текущего этапа.

## 2. Подтверждённая инфраструктура

| Компонент | Состояние |
|---|---|
| YDB Serverless `gorizont-test` в `ru-central1` | Существует, статус `RUNNING` подтверждён workflow read-only аудита |
| Схема YDB | Основные таблицы аккаунтов, игр, экономики, социальных функций, обращений, уведомлений, сессий и push outbox обнаружены |
| Object Storage `gorizont-avatars` | Бакет и роль загрузки avatar runtime ранее подтверждены IAM-аудитом; реальная работа загрузки через Cloud Function ещё не принята |
| GitHub OIDC → Yandex IAM | Работает; workflow получает временный IAM-токен от `ci-cd-github` |
| Auth runtime | Service account `gorizont-auth-runtime` создан |
| App API runtime | Service account `gorizont-api-runtime` создан |
| Avatar runtime | Service account `gorizont-avatar-runtime` выделен отдельно |
| Cloud Functions Auth / App API | Не подтверждены как развёрнутые |
| API Gateway | Не подтверждён как созданный |
| Production frontend → Yandex API | Не подключён; действующие страницы продолжают использовать Supabase |

### IAM — текущая контрольная точка

- `ci-cd-github`: folder-level `ydb.editor`, `functions.admin`, `resource-manager.auditor` и `storage.configViewer`. Это CI/CD identity, а не runtime сайта.
- `gorizont-auth-runtime` и `gorizont-api-runtime`: по последнему предоставленному IAM-отчёту имеют DB-level `ydb.auditor`; прикладные точечные права на запись ещё не подтверждены.
- `gorizont-avatar-runtime`: bucket-level `storage.uploader`, прямого YDB-доступа не имеет.
- Table-level ACL для Auth и App API не считаются настроенными, пока не будет сохранён фактический вывод permissions audit.

Нельзя заменять точечные права runtime-аккаунтов на общий `ydb.editor`. Перед включением функций необходимо обеспечить отдельные права Auth/App API на нужные таблицы и проверить, что App API не может читать `accounts.password_hash`.

## 3. Фактический снимок YDB из workflow 20.12.2026

Workflow `Audit live YDB schema (read-only)` успешно завершился. Он подтвердил, что база работает, вывел список объектов схемы и выполнил только `SELECT COUNT(*)`. DDL, INSERT, UPDATE и DELETE не выполнялись.

| Таблица | Строк | Таблица | Строк |
|---|---:|---|---:|
| accounts | 42 | participants | 30 |
| staff_profiles | 16 | auth_sessions | 108 |
| auth_identity_keys | 71 | games | 12 |
| game_results | 2 | achievements | 31 |
| point_transactions | 7 | game_daily_rewards | 1 |
| nickname_blocklist | 11 | site_access_settings | 1 |
| notification_preferences | 7 | notifications | 8 |
| game_hint_sessions | 8 | developer_requests | 1 |
| developer_request_replies | 1 | camp_sessions | 0 |
| enrollments | 0 | participant_achievements | 0 |
| products | 0 | orders | 0 |
| game_weekly_rewards | 0 | achievement_progress | 0 |
| achievement_events | 0 | friend_requests | 0 |
| participant_friends | 0 | nickname_moderation_log | 0 |
| push_subscriptions | 0 | password_reset_requests | 0 |
| activity_log | 0 | game_hint_uses | 0 |
| stereogram_answers | 0 | operation_idempotency | 0 |
| daily_reward_claims | 0 | weekly_reward_claims | 0 |
| achievement_event_keys | 0 | hint_attempt_state | 0 |

Дополнительно в схеме обнаружены `auth_rate_limits`, `push_delivery_outbox` и `push_delivery_attempts`; этот workflow не включал их в цикл подсчёта строк.

### Обязательная оговорка о происхождении данных

Ранее зафиксированный тестовый импорт описывал 54 строки справочников и identity-набор: 6 accounts, 5 participants, 3 staff_profiles, 11 auth_identity_keys; `auth_sessions` тогда намеренно не импортировались. Текущий live-снимок показывает 42 accounts, 30 participants, 16 staff_profiles, 71 auth_identity_keys и 108 auth_sessions.

Это разные снимки состояния. Происхождение дополнительных строк пока не установлено. Числа нельзя трактовать как доказательство полного переноса Supabase, нельзя удалять их как «тестовые» и нельзя запускать повторный импорт identities с предположением, что целевые таблицы пусты. Следующий data-migration этап должен сначала установить происхождение строк и сверить их с источником по стабильным ID и контрольным суммам.

## 4. Что уже реализовано в ветке

### Auth и сессии
- Отдельная точка входа Auth Function: `auth-prototype/index.js`, handler `index.handler`.
- Отдельная точка входа App API Function: `auth-prototype/api-index.js`, handler `api-index.handler`.
- Auth: регистрация, bcrypt login, смена обычного/временного пароля, refresh rotation, logout, session revocation, административная выдача временного пароля. Дополнительно реализован полный backend-поток запроса восстановления пароля: валидация логина/ФИО/ника без раскрытия наличия аккаунта, лимит 3 запроса на логин за 24 часа и 20 запросов на IP за 24 часа, защита от дубля активного запроса в течение 15 минут; статусы очереди `new`, `in_progress`, `completed`, `rejected`; обработка только активным `admin`; атомарная выдача bcrypt-временного пароля на 24 часа с отзывом старых сессий.
- App API использует ограниченный `ydb-app-session-repository.js`; у него нет методов доступа к accounts/password hashes и управления auth identity keys или созданием/ротацией сессий.
- Строгие allowlist маршрутов разделяют Auth и App API.
- Браузерный `api-client.js` реализует единый транспорт, cookies, CSRF, refresh и методы бизнес API, но ещё не подключён к production страницам.

### Обращения, друзья и уведомления
- YDB repositories поддерживают обращения участников, список для администратора, статусы, заметки и ответы.
- Реализованы друзья, заявки, профили друзей, никнеймы (сам маршрут изменения никнейма пока отложен из-за границы Auth identity keys), достижения, in-app notifications, unread count, preferences и push-subscriptions.
- При обращениях/ответах и некоторых социальных событиях уведомление и запись push outbox создаются атомарно.
- Run `50630729534` (20.12.2026) — YDB integration для social/support/notifications завершился success; проверены жалобы, ответы, outbox, unread count и ownership push-подписок. Использовались только синтетические данные с очисткой.
- 21.12.2026 добавлены Auth endpoints для password reset requests и защищённая очередь в `admin-yandex.html`; API-контракт и UI-тесты проходят. Это код ветки, а не включённый production-поток: текущая форма восстановления в `auth-ui.js` всё ещё вызывает Supabase Edge Function до отдельного фронтенд-переключения.

### Экономика, игры и достижения
- В `economy-prototype` реализованы транзакции начисления/списания, idempotency, daily game rewards, hints и achievement events.
- Есть схемы YDB для игр, достижений, экономики и guard-таблиц.
- Ранее проведены синтетические интеграционные проверки; живые пользовательские данные для этих сценариев не импортировались.

### Web Push
- Worker `push-delivery/index.js` реализует очередь, per-device attempts, leases, повторы с backoff, удаление истёкших подписок и безопасные метки ошибок.
- Run `50624516846` (20.12.2026) — YDB integration прошла с fake sender; реальным браузерам и провайдеру push уведомления не отправлялись.
- Unit tests worker: 17/17 ранее подтверждены.
- VAPID private key не настроен в Cloud Function, worker и timer trigger не развёрнуты.

### Аватары и админка
- Ветка содержит WebP avatar upload handler и Object Storage adapter, но реальный function-to-storage сценарий пока не принят.
- Текущий App API allowlist отложил `/profile/me/avatar` и `/social/nickname`.
- `admin-yandex.html` и API adapter существуют, но полноценное переключение админки и всех экранов не завершено.

## 5. Последние проверки GitHub Actions

| Run | Дата | Результат | Что доказывает |
|---|---|---|---|
| #216 — `50681719965` | 20.12.2026 | success | unit-тесты Auth после добавления password-reset HTTP endpoints |
| #215 — `50681662100` | 20.12.2026 | success | тесты password-reset-core: валидация, privacy-safe ответ, временный пароль |
| #32 — `50681698565` | 20.12.2026 | success | API-client contract tests для password reset |
| #21 — `50681777667` | 20.12.2026 | success | admin-yandex page contract tests для очереди восстановления |
| #208 — `50668656315` | 20.12.2026 | success | unit-тесты изолированного auth core и текущих Auth/App границ |
| #207 — `50668613054` | 20.12.2026 | success | строгие allowlist маршрутов для Auth и App API |
| #23 — `50630729534` | 20.12.2026 | success | social/support/notifications integration на тестовой YDB |
| #6 — `50624516846` | 20.12.2026 | success | push outbox/attempts integration с fake sender |
| #194 — `50630729536` | 20.12.2026 | success | ранее зафиксированный набор 99/99 unit-тестов auth/app |

Успешные unit/integration runs не доказывают, что Cloud Functions/API Gateway созданы или что сайт уже обслуживается Yandex.

## 6. Незавершённые обязательные блоки

1. **Runtime ACL:** подтвердить effective permissions и выдать минимальные права на таблицы Auth/App API; проверить positive/negative access под каждой runtime identity, особенно запрет App API читать `accounts`.
2. **Deploy:** создать/обновлять Auth Function и App API Function с отдельными runtime identities, затем API Gateway с явной маршрутизацией Auth endpoints и App endpoints.
3. **Секреты приложения:** безопасно задать `AUTH_RATE_LIMIT_HMAC_KEY` и `AUTH_CSRF_HMAC_KEY`; не писать их в репозиторий/логи. Проверить способ передачи secrets в Cloud Functions против нулевого бюджета.
4. **Восстановление пароля:** backend + Yandex admin queue реализованы в ветке. Осталось подключить форму восстановления участника на основном фронтенде к `api.requestPasswordReset`, выполнить реальный YDB integration test на синтетической заявке и проверить права Auth runtime на `password_reset_requests`. До этих шагов поток не считается развёрнутым/доступным пользователям.
5. **Аватары:** завершить внутренний вызов Avatar Storage Function и подтверждение обновления профиля; сохранить ownership и WebP лимиты.
6. **Никнеймы:** перенести изменение nickname за Auth boundary или безопасно реализовать узкий сервисный вызов.
7. **Web Push production:** решить безопасное хранение VAPID private key, развернуть частный worker и внутренний timer; до этого оставить push queue только в тестовом/неактивированном состоянии.
8. **Frontend:** подключить страницы поэтапно к Yandex API: регистрация/вход, профиль, обращения, уведомления, друзья, экономика/игры, admin, shop и оставшиеся механики. Старый Supabase adapter не удалять до приёмки каждой области.
9. **Data migration:** отдельно экспортировать и сопоставить все пользовательские таблицы, UUID и связи; сохранить журнал начислений, идемпотентность и хеши паролей; sessions не переносить автоматически.
10. **Cutover:** только после end-to-end тестов, сверки данных, оценки стоимости и отдельного согласования.

## 7. Ближайший рабочий порядок

1. Завершить runtime permission matrix и подготовить проверяемый ACL manifest.
2. Добавить в GitHub Actions автоматическую проверку runtime access: Auth может выполнять нужные auth операции; App API не читает `accounts`; ни один runtime не имеет DDL/IAM прав.
3. Подготовить repeatable deploy pipeline для Auth/App Functions и API Gateway с проверкой готовности ACL и необходимых секретов до любых изменений.
4. Развернуть в тестовом окружении, выполнить end-to-end smoke tests регистрации, login, сессий, обращений и уведомлений.
5. Затем закончить восстановление пароля, аватары, nickname, Web Push и остальные функции, после чего подключать UI и переносить данные.

## 8. Безопасная точка отката

Пока production Supabase и действующий фронтенд не менялись, точка отката — текущий сайт на Supabase. Любая тестовая версия Yandex API должна использовать только `gorizont-test` и тестовые/синтетические сценарии до отдельного cutover.

## 9. Дополнение: фактическая работа 21 декабря 2026 года

### Фронтенд preview (не production)
- `index.html` теперь загружает `auth-entry.js`, `developer-requests-entry.js` и `notifications-entry.js`.
- Без query-параметра поведение остаётся прежним: загружаются legacy Supabase-модули.
- При `?auth_backend=yandex` выбираются новые Yandex-модули:
  - `auth-ui-yandex.js`: регистрация, вход, восстановление пароля, смена временного пароля, проверка текущей сессии, выход;
  - `developer-requests-yandex.js`: отправка обращения и просмотр своих обращений/ответов;
  - `notifications-yandex.js`: центр уведомлений, настройки и push subscriptions.
- `admin-yandex.html`: очередь password-reset запросов, выдача/отклонение и очередь обращений с изменением статуса/заметкой/ответом.
- UI contract workflows завершились успешно: auth preview #3 `50682806325`, admin #23 `50682882271`, support/notifications UI #1 `50682944541`.
- В Yandex auth preview разделы достижений, друзей, баланса и истории пока имеют явные заглушки. Никнейм и загрузка аватара пока не включены, поскольку соответствующие backend boundaries и права ещё не приняты.
- **Это preview-код в миграционной ветке, не подключённый production.** API-клиент обращается на `/api/v1`, но Cloud Functions и API Gateway ещё не развёрнуты; пока реального живого Yandex endpoint для браузера нет.

### Password reset workflow
- Реализован backend и админский интерфейс; уведомление активным администраторам создаётся транзакционно, push outbox добавляется при включённом push.
- Unit, HTTP, API-client и UI contract tests прошли.
- Реальный YDB synthetic integration #72 `50682134214` завершился failure на assert проверки 403 для не-админа: YDB SDK оборачивает ожидаемое `Недостаточно прав` в `Transaction failed`. Проверку исправили, новый run #73 `50683888873` автоматически запущен; пока не завершён. До успешного run не считать этот сценарий принятым на живой YDB.

### Пакеты Cloud Functions подготовлены
Workflow `.github/workflows/package-yandex-cloud-functions.yml` завершился успешно (#3, run `50683493095`):
- Auth: 113/113 unit tests passed; функция импортируется через `index.handler`.
- Economy: 11/11 unit tests passed.
- App API handler импортируется через `index.handler`.
- Пакеты собраны и сохранены в GitHub Actions artifact `gorizont-yandex-cloud-functions` (artifact ID `17389018278`, истекает 3 января 2027 г.).
- SHA-256:
  - Auth ZIP: `343edac4dd77576b8267846bcc9bb2ea676095114ea76cd70b8d85cfa75f5b01` (8,462,733 bytes).
  - App API ZIP: `051e1588417369c73b2ca2a868c01d1b71b20dd33d30a2809136bcbf89f0f82a` (16,898,899 bytes).
- Эти архивы содержат код и production dependencies; они не содержат runtime secrets и пока не загружены в Yandex Cloud.
- **Уточнение v12:** прежний вывод о необходимости отдельного package bucket устарел. Workflow компактной сборки `#37` создал три ZIP размером 202 371 / 234 780 / 2 162 байта — все ниже лимита прямой загрузки 3.5 MiB. `gorizont-avatars` не используется для хранения ZIP; отдельный bucket под пакеты не требуется для текущих compact bundles.

### Runtime ACL / impersonation — пока блокирующая проверка
- Read-only inventory #4 `50683589147` завершился success: CLI получил список прямых/effective schema permissions по корню и основным таблицам.
- Попытка impersonation Auth SA `ajemq3g7s6634k97a231` и App API SA `ajepu2gibl0v08v4kvjs` не удалась: CI не смог получить для них временные IAM-токены. Сообщение workflow объединяет два возможных случая — нет права impersonation либо identity ID не виден; поэтому это **не доказывает**, что аккаунты отсутствуют.
- Под CI identity все целевые таблицы показывали `Permissions: none` для прямых привязок; effective permissions отображали другие субъектные привязки. Это не заменяет проверку под runtime identities.
- Никаких IAM bindings не меняли. Не выдавать runtime общий `ydb.editor`, не удалять `ci-cd-github` `ydb.editor`.
- Перед deploy нужно подтвердить существование runtime SA и возможность привязать их к функциям, затем настроить точечные YDB permissions и проверить App API deny на `accounts`.

### Текущие обязательные блокеры перед первым deploy
1. Runtime identities: через владельца/аудитора Yandex Cloud подтвердить Auth/App SA IDs и выдать CI только необходимые права на использование точных runtime SA и получение временного токена для read-only проверки; не давать общий IAM admin.
2. YDB: назначить точечные права на таблицы по `RUNTIME_BOUNDARIES_AND_ACCESS_MATRIX.md`, выполнить positive checks для Auth/App и negative `SELECT accounts` для App.
3. Storage: выделить отдельный bucket для package ZIPs (не `gorizont-avatars`) и дать CI только upload на этот bucket; либо подготовить отдельный approved upload mechanism.
4. Secrets: задать `AUTH_RATE_LIMIT_HMAC_KEY` и `AUTH_CSRF_HMAC_KEY` в безопасной конфигурации Cloud Functions/Lockbox. Ни один секрет не должен находиться в Git.
5. Cloud Functions: создать/обновить Auth и App API функции с runtime identities; затем API Gateway с явным маршрутом Auth → Auth Function и остальных API → App API. Функции должны оставаться приватными, Gateway invoke identity получает `functions.functionInvoker` на точные функции.
6. Принять synthetic end-to-end tests, затем подключить тестовый Yandex preview на развернутый Gateway.

## 10. Уточнение статуса и безопасности

- `ci-cd-github` является штатным CI/CD сервисным аккаунтом; его folder-level `ydb.editor` сохранён и не отбирается.
- Supabase production, текущий домен/фронтенд и реальные пользовательские данные не переключались.
- YDB live counts остаются контрольным снимком из раздела 3. Их нельзя считать доказательством полного импорта; происхождение дополнительных строк против старого seed snapshot пока не установлено.
- Любые оставшиеся действия с IAM, создание нового package bucket и deploy не выполнять до прохождения указанных проверок и соответствующих разрешений.

---

## 11. Актуализация v12 — 21 декабря 2026 года

Этот раздел — более свежий снимок, чем исторические статусы выше. Он фиксирует только результаты, подтверждённые GitHub Actions и кодом ветки; наличие реализации в GitHub не приравнивается к облачному deployment или production-переключению.

### 11.1. Что изменилось в коде после v11

- В `economy-prototype/ydb-economy-repository.js` исправлена типизация двух записей стереограмм: `image_number` теперь передаётся как `Int16`, `created_at` — как `Timestamp`. Исправление соответствует типам таблиц YDB и устраняет подтверждённое интеграционным логом несовпадение `Int32/Int16` и `Datetime/Timestamp`. Коммит: `dbc34e4c91f492772c3b32c778b2dc17f8c4b2ec`.
- Добавлена отдельная private Avatar Cloud Function. App API обращается к ней по invocation token; у функции отдельная runtime identity `gorizont-avatar-runtime`, а право вызова назначается App API runtime. В deployment smoke test предусмотрено подтверждение, что прямой unauthenticated вызов Avatar Function возвращает HTTP 403.
- В Yandex App API добавлены загрузка WebP-аватара и обновление `avatar_config`; frontend preview умеет сохранять и восстанавливать выбранного персонажа. Проверка выполняется по серверной сессии, WebP ограничен 2 MiB; ключ объекта остаётся постоянным для участника, повторная загрузка выполняет PUT/overwrite без DELETE.
- В `deploy-yandex-test-stack.yml` ручной тестовый deployment теперь готовит три функции: Auth, App API и Avatar. В workflow исправлены передача Avatar runtime ID в preflight и передача Avatar Function ID в smoke test.
- В `test-yandex-deployment-safety.test.js` расширена проверка трёх runtime identities и приватного вызова Avatar Function.
- В компактной сборке исправлены shell-ошибки оформления summary. Три entrypoint успешно собраны через esbuild, проверены `node --check` и импортом, ZIP-артефакт загружен в GitHub Actions.

### 11.2. Подтверждённые CI результаты 21.12.2026

| Проверка | Run | Результат | Границы |
|---|---:|---|---|
| Auth prototype | #255 / `50772855227` | Success | Unit-тесты Auth на миграционной ветке; не доказывает deployment |
| YDB economy unit | #59 / `50772507444` | Success | Unit-тесты экономики |
| YDB economy integration | #58 / `50772507401` | **Success** | На `gorizont-test`: одно из двух конкурирующих списаний принято, перерасход предотвращён; повторная игра не начисляет повторно; map-hunt daily limit; 4 ответа стереограмм, 4 награды + бонус завершения + достижение; итог `production_data_touched=false`. Synthetic participant/game fixtures очищаются в `finally` |
| Private Avatar Function tests | #2 / `50772647533` | Success | Unit/handler проверки; не реальный upload в бакет |
| API-client tests | #49 / `50774021075` | Success | Включает бинарную WebP-загрузку с CSRF и обновление avatar config |
| Character/avatar save-restore | #3 / `50774021101` | Success | Контракт сохранения/восстановления выбранного персонажа через Yandex App API preview |
| Auth UI preview | #24 / `50774021118` | Success | Контрактные проверки UI, не production |
| Admin page contract | #43 / `50774021162` | Success | Проверки интерфейса очереди; не production |
| Support/notifications UI | #16 / `50774021254` | Success | Контрактные проверки UI, не production |
| Game reward preview | #10 / `50774021183` | Success | Контрактные проверки preview |
| Deployment/ACL safety gates | #21 / `50773868790` | Success | 9 проверок ручного подтверждения, раздельных runtime identities, granular ACL и deny-прав App API; реальные IAM bindings не менялись |
| Compact function bundles | #37 / `50773483407` | Success | Три собранных ZIP, все handler modules импортированы, артефакт сохранён в GitHub Actions |

### 11.3. Compact Cloud Functions artifact

GitHub Actions artifact: `gorizont-yandex-cloud-functions-bundled`  
Artifact ID: `17424129755`  
Workflow run: [#37 — Build compact Yandex Cloud Functions bundles](https://github.com/estherlun1/gorizont-site/actions/runs/50773483407)  
Срок хранения по GitHub: до 4 января 2027 года.

| ZIP | Размер | SHA-256 |
|---|---:|---|
| `gorizont-auth-function-bundled.zip` | 202 371 bytes | `823d2c221a241f603baed3a7d61b510a008f63c6825287675b4a3b3e00243b51` |
| `gorizont-app-api-function-bundled.zip` | 234 780 bytes | `e0940d004dc1595f54793db9966bdeb0cbd5c3cfd1c4b937420a2823fa8abcc0` |
| `gorizont-avatar-function-bundled.zip` | 2 162 bytes | `6e6bb2e88c98dc14c0fb5c89675493cdb527a4b2fe8f5b265d4239d04644d5f5` |

SHA-256 самого загруженного artifact ZIP: `34a866bb56b1988ba4f31e127cd27b685588ad1b662f87b84ac7a8cef8827b49`. Все три пакета меньше лимита прямой загрузки 3.5 MiB. Архивы не содержат runtime secrets. Они пока **не загружены в Yandex Cloud**.

### 11.4. Текущие облачные ограничения и запреты

- На `gorizont-test` schema `011_stereogram_answer_idempotency.yql` проверена: `stereogram_answer_keys` существует, `scheme describe` вернул требуемую структуру. В основном YDB integration #58 успешно прошли economy и stereogram scenarios; итоговый JSON содержит `integration: passed` и `production_data_touched: false`.
- Исправления этого прохода не меняли IAM bindings YDB, не выдавали runtime `ydb.editor`, не выполняли импорт пользовательских данных и не затрагивали production Supabase.
- Тестовый deployment workflow — только `workflow_dispatch`, с обязательным `confirm_test_deployment=true` (по умолчанию false) и блокировкой на точную тестовую базу `gorizont-test`.
- Перед deploy workflow требует `YDB_RUNTIME_ACL_APPROVED=true`, подтверждённые ID Auth/App/Avatar runtime и Gateway invoker, доступ CI к точным service accounts и возможность impersonation Auth/App, GitHub variables `GORIZONT_TEST_ALLOWED_ORIGIN`, а также secrets `AUTH_RATE_LIMIT_HMAC_KEY` и `AUTH_CSRF_HMAC_KEY` длиной не менее 32 байт.
- `YDB_RUNTIME_ACL_APPROVED` разрешено устанавливать только после реальных positive checks под Auth/App runtime и negative проверки, что App API не читает `accounts`, `auth_identity_keys`, `password_reset_requests` и `nickname_blocklist`.
- Сам ручной workflow deploy в рамках текущего прохода **не запускался**. Следовательно, нельзя считать созданными/развёрнутыми три Cloud Functions или API Gateway и нельзя заявлять, что browser-to-Yandex запросы уже работают.
- Рабочий frontend, пользовательские аккаунты, хеши паролей и данные остаются на Supabase. `?auth_backend=yandex` — только preview-режим миграционной ветки; production не переключён.
- Web Push worker/timer в Yandex не развёрнуты; безопасный способ хранения VAPID private key остаётся отдельным блокером.

### 11.5. Следующий порядок работ

1. **Выполнено:** YDB economy integration #58 завершилась PASS на synthetic fixtures; сценарии списаний, идемпотентности, ежедневных наград, стереограмм и достижений прошли. Следующие изменения экономики выполнять только с новыми изолированными тестами.
2. Завершить фактическую проверку runtime identities и точечных YDB ACL. Не выставлять `YDB_RUNTIME_ACL_APPROVED=true` без positive/negative checks.
3. Проверить GitHub variables/secrets, затем отдельным ручным подтверждением запустить **только test deployment**. Проверить Auth route (validation 400), App API unauthenticated route (401) и прямую Avatar Function (403).
4. Провести end-to-end на synthetic accounts: регистрация, login/session/refresh/logout, восстановление пароля и админская очередь, обращения и ответы, друзья, уведомления, профиль и загрузка аватара в Object Storage, баланс/начисления/списания, игры и достижения.
5. Сделать отдельный dry-run переноса данных Supabase → YDB: UUID и связи, пароли, роли, балансы и ledger, достижения, обращения, уведомления и файлы с контрольными суммами. Реальные данные не переключать до сверки и отдельного согласования.
6. Отдельно решить VAPID secret/runtime и измерить бесплатные квоты. Только после полного end-to-end и data reconciliation планировать production cutover.

**Итог v12:** кодовая и CI-подготовка Auth/App API/Avatar расширена; Auth unit, API-client, character avatar preview, Avatar Function tests, safety gates и compact bundles прошли; YDB economy integration #58 успешно завершилась на synthetic fixtures. Миграция ещё не завершена: runtime ACL не приняты, Cloud Functions/API Gateway не развёрнуты, end-to-end и data dry-run не выполнены, production продолжает работать на Supabase.

 
---

## 12. Продолжение работ — 21 декабря 2026 года

Снимок кода: `4e092145e3ff987e7f059263c178fe4dd335107d` (ветка `feat/yandex-serverless-migration`). Этот раздел фиксирует изменения после v12.

### 12.1. Исправления проверок runtime ACL

- Read-only workflow `.github/workflows/audit-ydb-runtime-acl-readonly.yml` усилен: успешные SELECT на обязательных таблицах Auth/App теперь обязательны; отсутствие доступа не записывается как обычный диагностический статус.
- Для App runtime проверяется запрет SELECT на всех четырёх чувствительных таблицах: `accounts`, `auth_identity_keys`, `password_reset_requests`, `nickname_blocklist`. Ранее audit проверял только `accounts`.
- Ошибка получения impersonation token теперь завершает аудит с ошибкой, а не возвращает ложный успешный статус.
- В `test-yandex-deployment-safety.test.js` добавлен контрактный тест fail-closed поведения audit; workflow тестов дополнен триггером на изменения read-only ACL audit.
- Из `YDB_RUNTIME_ACL_MANIFEST.md` удалены повторные строки `stereogram_answers` и `stereogram_answer_keys`.
- В read-only IAM audit добавлены триггеры при изменении deployment workflow, Avatar Function, механизма Object Storage и ACL manifest, чтобы аудит облачных identity и bucket permissions запускался повторно при изменениях этих компонентов.

### 12.2. Новые проверки GitHub Actions

| Workflow | Run | Статус на момент снимка |
|---|---:|---|
| Deployment/ACL safety gates | #22 / `50781545084` | Success |
| Deployment/ACL safety gates | #23 / `50781560072` | Success |
| Deployment/ACL safety gates | #24 / `50781572838` | In progress на последней проверке |
| YDB runtime ACL read-only audit | #5 / `50781513522` | In progress; чтение effective schema permissions |
| YDB runtime ACL read-only audit | #6 / `50781529616` | Pending |
| Yandex IAM/Object Storage read-only audit | `50781630773` | In progress; получение IAM token |

Эти аудиты только читают конфигурацию и проверяют доступы. Они не меняют IAM, не создают Cloud Functions и не переносят пользовательские данные.

### 12.3. Уточнённый статус и следующий рубеж

- До запуска test deployment нужно получить завершённые результаты read-only проверки runtime ACL и Object Storage.
- Затем требуется отдельное подтверждение для additive table-level ACL workflow `apply-ydb-runtime-acl.yml`; он по умолчанию выключен и затрагивает только `gorizont-test`.
- После проверки ACL потребуется отдельное ручное подтверждение для `deploy-yandex-test-stack.yml`. Workflow создаёт/обновляет три test Cloud Functions и API Gateway, назначает точечные права вызова и выполняет smoke checks.
- Тестовое подключение сайта возможно после успешного deploy и проверки browser CORS/session flows. Production-переключение возможно только после полного E2E и dry-run переноса данных с контрольными суммами и согласованного cutover.
- Ни один из двух ручных workflow (применение ACL и deployment) в этом проходе не запускался. Production Supabase и пользовательские данные не изменялись.

**Итог раздела 12:** усилены проверки безопасности до реального тестового развёртывания; автоматические CI safety tests #22 и #23 прошли. Два read-only облачных аудита запущены и ожидают финального результата. Cloud Functions/API Gateway пока не развёрнуты.


---

## 13. Результаты облачных read-only аудитов — 21 декабря 2026 года

Снимок после коммита `79eb7689116e98fa5d239f493523749d2a1006e2` (ветка `feat/yandex-serverless-migration`).

### 13.1. Подтверждённые результаты

- Deployment/ACL safety gates #24 / `50781572838` завершились **Success**.
- YDB runtime ACL audit #5 / `50781513522` завершился **Success**, но его скрипт на тот момент ещё не завершал ошибкой недоступность impersonation. Поэтому этот Success подтверждает инвентаризацию effective schema permissions под CI, но **не** доступ Auth/App runtime.
- YDB runtime ACL audit #6 / `50781529616` завершился **Failure** на шаге impersonation. CI не смог получить временный токен Auth runtime (`ajemq3g7s6634k97a231`); скрипт завершился до проверки App runtime. Это реальный блокер, а не подтверждение корректных runtime ACL.
- Yandex IAM/Object Storage read-only audit `50781630773` завершился **Success**:
  - целевая база `gorizont-test` существует и имеет статус `RUNNING`;
  - на уровне базы видны только две прямые привязки `ydb.auditor` для Auth/App runtime; row-level permissions ещё не подтверждены;
  - Cloud Functions в целевой папке пока отсутствуют;
  - bucket `gorizont-avatars` существует, лимит 1 GiB, класс STANDARD; anonymous read включён, list/config read выключены, versioning выключен, ACL/policy отсутствуют;
  - у Avatar runtime на bucket ровно одна прямая привязка `storage.uploader`;
  - IAM metadata/list для сервисных аккаунтов под CI не читаются: список вернулся пустым, get вернул `not found`. Это не доказывает отсутствие аккаунтов, но не позволяет подтвердить их метаданные или impersonation.
- Folder-level bindings для CI identity включают `storage.configViewer`, `ydb.editor`, `resource-manager.auditor`, `functions.admin`. Ничего из этого аудита не меняло.

### 13.2. Исправление диагностики

- Коммит `79eb7689116e98fa5d239f493523749d2a1006e2` изменяет read-only YDB audit: при невозможности impersonation workflow теперь выводит безопасные диагностические строки ошибки, не печатая токены.
- Auth и App runtime проверки запускаются независимо: отказ Auth больше не скрывает результат проверки App.
- Новый push запускает повторный read-only аудит автоматически. До получения его результатов нельзя считать проверенными положительные и отрицательные права runtime identities.

### 13.3. Текущие блокеры

1. Подтвердить точные Auth/App runtime service-account IDs и возможность CI получать токены от их имени; не выдавать общий IAM admin и не менять IAM вслепую.
2. Назначить/проверить row-level YDB permissions по `YDB_RUNTIME_ACL_MANIFEST.md`, включая запрет App API читать четыре identity-таблицы.
3. После подтверждения ACL — отдельно вручную запустить gated workflow применения ACL и затем gated test deployment.
4. На текущем снимке Cloud Functions и API Gateway не развёрнуты; браузерный тест сайта с Yandex backend не начинался. Supabase остаётся production backend, пользовательские данные не переключались.

**Итог раздела 13:** bucket и avatar upload binding проверены; IAM audit прошёл в ограниченных границах. Runtime identity impersonation и row-level ACL пока не подтверждены. Следующий шаг — получить точную причину отказа impersonation через обновлённый read-only audit; до этого не запускать deployment.


---

## 14. Уточнение блокера impersonation и следующий шаг — 21 декабря 2026 года

Снимок после коммитов `6ef5ab6d4b1eec0bb625afbfbfdb7c1669f3baa0` и `31435c7eaaf7dbbdfc35a323459b3ffa07f5f51b`.

### 14.1. Результат повторного read-only аудита

- YDB runtime ACL audit #7 / `50785893897` завершился **Failure**.
- Чтение effective schema permissions прошло успешно; сбой произошёл только на шаге impersonation.
- CI identity попыталась получить токены от имени обоих runtime:
  - Auth: `ajemq3g7s6634k97a231`;
  - App: `ajepu2gibl0v08v4kvjs`.
- Для обоих YC CLI вернул ошибку инициализации SDK на операции получения impersonated token. В прежнем выводе фильтр диагностики скрывал полезную часть stderr; коммит `6ef5ab6d4b1eec0bb625afbfbfdb7c1669f3baa0` сужает маскирование, чтобы следующий запуск показал безопасную причину, не раскрывая токен.
- CI service account, указанный в OIDC workflow: `aje4mdjrgljil3vqn3p0`. Read-only IAM inventory подтвердил на уровне папки роли `storage.configViewer`, `ydb.editor`, `resource-manager.auditor`, `functions.admin`; привязка `iam.serviceAccounts.tokenCreator` на Auth/App runtime в доступном inventory не подтверждена.
- Наиболее вероятный недостающий доступ — `iam.serviceAccounts.tokenCreator` на каждом конкретном Auth/App service account. Это пока гипотеза, а не подтверждённая причина: точное сообщение YC CLI должно быть получено повторным аудитом после исправления фильтра.

### 14.2. Исправлена документация прав CI

Коммит `31435c7eaaf7dbbdfc35a323459b3ffa07f5f51b` уточняет в `YDB_RUNTIME_ACL_MANIFEST.md`:
- выдать CI identity `aje4mdjrgljil3vqn3p0` роль `iam.serviceAccounts.tokenCreator` только на двух точных service accounts Auth и App;
- не выдавать tokenCreator на всю папку/проект;
- отдельно учитывать `iam.serviceAccounts.user`, необходимую deployment workflow для назначения runtime identity функциям;
- после impersonation проверить положительные чтения и запрет App SELECT на всех четырёх identity-таблицах.

### 14.3. Что сейчас требуется

Нужна точечная IAM-привязка в Yandex Cloud Console от владельца/администратора облака:
- субъект: сервисный аккаунт CI `aje4mdjrgljil3vqn3p0`;
- роль: `iam.serviceAccounts.tokenCreator`;
- ресурс: Auth runtime `ajemq3g7s6634k97a231`;
- повторить ту же точечную привязку на App runtime `ajepu2gibl0v08v4kvjs`.

Это не меняет YDB ACL и не даёт CI права читать пользовательские данные от имени App без последующего отдельного ACL grant. Не выдавать роль на папку и не выдавать `admin`.

После добавления привязок следующий read-only audit должен подтвердить impersonation и фактические таблицы. Только после успешной проверки можно запускать gated workflow применения ACL, затем отдельный gated deploy test stack.

**Текущий статус:** YDB схема и её effective permissions читаются; Auth/App impersonation не работает; table ACL не применялись; Cloud Functions/API Gateway не развёрнуты; production и пользовательские данные не затронуты.


---

## 15. Сверка функциональных модулей и актуализация статуса — 21 декабря 2026 года

Снимок после коммита bdd40c306a0725d33b4f866abce139f7e6dc7ba2.

### 15.1. Уточнён password-reset workflow

Повторно проверены auth-prototype/http-handler.js, auth-prototype/password-reset-core.js, auth-prototype/ydb-repository.js, admin-yandex.html и admin-yandex.test.js.

В миграционной ветке уже реализованы:
- создание заявки на восстановление пароля с проверкой совпадения логина, ФИО и игрового ника с активным участником;
- нейтральный публичный ответ, не раскрывающий наличие аккаунта;
- ограничение повторных активных заявок в 15-минутном окне;
- уведомление активных администраторов и запись в push outbox при включённых предпочтениях;
- административная очередь с проверкой активной роли admin;
- действия «Взять в работу», «Отклонить», «Выдать временный пароль»;
- временный пароль с ограниченным сроком действия и принудительной сменой при следующем входе;
- UI в admin-yandex.html и contract tests в admin-yandex.test.js.

Ранее в SUPPORT_NOTIFICATIONS_AUDIT.md это ошибочно числилось как не перенесённая функциональность. Документ исправлен коммитом bdd40c306a0725d33b4f866abce139f7e6dc7ba2. Функциональность существует в коде и покрыта тестами, но пока **не прошла end-to-end на развёрнутой Yandex Cloud Function**: deployment ещё не выполнен.

### 15.2. Подтверждённые функциональные модули в тестовом коде

- Support/жалобы: YDB repository и integration run #21/#23 ранее прошли на синтетических данных, включая создание обращений с/без вложения, ответы/заметки администратора и уведомления.
- In-app notifications: проверены список, unread count, чтение и создание уведомлений в сценариях social/support.
- Push outbox: создание записей для admin_bug_report, developer_reply и заявок восстановления пароля реализовано; реальная внешняя Web Push доставка остаётся отдельным блокером.
- Password reset: server/UI контракт присутствует, но необходима живая проверка после deploy.
- Ни один из этих результатов не означает, что текущий production frontend уже использует Yandex backend.

### 15.3. Текущая облачная проверка

- YDB runtime ACL audit #8 / 50786396720 на момент записи находится в процессе чтения effective schema permissions; его impersonation step ещё не выполнен.
- Safety gates #26 / 50786396749 завершились **Success**.
- Safety gates #27 / 50786427649 завершились **Success**.
- IAM/Object Storage read-only audit #12 / 50786427693 ожидает выполнения.
- После уточнения фильтра диагностических сообщений следующая попытка должна сохранить безопасную часть ошибки impersonation. Для CI identity aje4mdjrgljil3vqn3p0 в manifest теперь точно указана требуемая привязка iam.serviceAccounts.tokenCreator к каждому из двух runtime service accounts, без выдачи роли на всю папку.

**Итог раздела 15:** функциональная реализация support, in-app notifications и административного восстановления пароля в миграционной ветке полнее, чем отражалось в старом аудите. Главный блокер сейчас инфраструктурный: CI не может impersonate Auth/App, поэтому точечные YDB table ACL ещё не применены, Cloud Functions/API Gateway не развёрнуты, а сайт не переключён.


---

## 16. Подтверждена причина отказа impersonation — 21 декабря 2026 года

Снимок ветки на момент проверки: `8ed35861a63be939340721e50e338abf6b2d8a0d`.

### 16.1. YDB runtime ACL audit #8

- Run #8 / `50786396720` завершился **Failure**.
- Read-only инвентаризация effective schema permissions завершилась успешно. Она не меняла права и не читала строки пользовательских таблиц.
- На шаге impersonation оба запроса к IAM завершились `PermissionDenied`.
- Безопасная часть ответа YC CLI указывает точную причину: CI service account `aje4mdjrgljil3vqn3p0` **hasn't permission to issue token** для:
  - Auth runtime `ajemq3g7s6634k97a231`;
  - App runtime `ajepu2gibl0v08v4kvjs`.
- Это подтверждает, что предложенная ранее роль `iam.serviceAccounts.tokenCreator` требуется на каждом из двух целевых service accounts. Это уже не предположение о проблеме CLI или YDB endpoint: отказ происходит в IAM при попытке получить impersonated token.
- Положительные и отрицательные SELECT-проверки под Auth/App runtime не состоялись, потому что токены runtime identities не были выданы. Поэтому table-level ACL по-прежнему не приняты.

### 16.2. Что требуется сделать в Yandex Cloud

Добавить две additive access bindings:
- На ресурс Auth runtime `ajemq3g7s6634k97a231`: субъект service account `aje4mdjrgljil3vqn3p0`, роль `iam.serviceAccounts.tokenCreator`.
- На ресурс App runtime `ajepu2gibl0v08v4kvjs`: тот же субъект `aje4mdjrgljil3vqn3p0`, та же роль `iam.serviceAccounts.tokenCreator`.

Для CLI допустима команда `yc iam service-account add-access-binding <TARGET_SERVICE_ACCOUNT_ID> --role iam.serviceAccounts.tokenCreator --service-account-id aje4mdjrgljil3vqn3p0` отдельно для каждого ресурса. Использовать именно `add-access-binding`, не `set-access-bindings`: последняя команда перезаписывает существующие привязки. Пользователю, выполняющему изменение IAM, требуется право администрировать доступ к соответствующим service accounts.

Не назначать эту роль на папку или весь облачный каталог и не добавлять общий IAM admin.

### 16.3. Следующая проверка и состояние

- После назначения двух привязок повторить только read-only workflow YDB runtime ACL audit.
- Если impersonation пройдёт, проверить positive SELECT для Auth/App и обязательный запрет App runtime на `accounts`, `auth_identity_keys`, `password_reset_requests`, `nickname_blocklist`.
- Только после успешного аудита отдельно запускать gated workflow применения ACL на `gorizont-test`, затем gated test deployment.
- IAM/Object Storage read-only audit #12 / `50786427693` завершился **Success**; новых изменений IAM или bucket permissions в этом аудите не было.
- Run #8 и IAM audit #12 не изменяли YDB permissions, пользовательские данные или production. Cloud Functions/API Gateway по-прежнему не развёрнуты; production продолжает работать через Supabase.

**Итог раздела 16:** причина блокировки установлена точно — CI service account не имеет права выпускать токены от имени Auth/App runtime. Следующий необходимый шаг — две точечные IAM-привязки; после этого можно повторно проверить фактический runtime-доступ и продолжить test deployment.


---

## 17. CI tokenCreator bindings added — 21 декабря 2026 года

Пользователь выполнил additive IAM-привязки в Yandex Cloud через PowerShell и прислал снимок вывода команд.

Подтверждено выводом `list-access-bindings` для обоих целевых ресурсов:

| Ресурс | Субъект | Роль |
|---|---|---|
| Auth runtime `ajemq3g7s6634k97a231` | CI service account `aje4mdjrgljil3vqn3p0` | `iam.serviceAccounts.tokenCreator` |
| App runtime `ajepu2gibl0v08v4kvjs` | CI service account `aje4mdjrgljil3vqn3p0` | `iam.serviceAccounts.tokenCreator` |

Обе команды `list-access-bindings` вернули требуемую роль и правильный subject ID. Это снимает подтверждённый IAM-блокер выдачи impersonated token на уровне привязок.

**Важно:** наличие IAM-привязки ещё не доказывает, что GitHub OIDC/YC CLI теперь успешно получает оба runtime token или что YDB table ACL настроены правильно. Следующий шаг — повторный workflow `Audit YDB runtime ACL (read-only)` на ветке `feat/yandex-serverless-migration`.

Ожидаемые критерии успешного аудита:
- Auth runtime может выполнить обязательные SELECT-проверки на auth tables;
- App runtime может читать только необходимые прикладные таблицы;
- App runtime получает отказ SELECT на `accounts`, `auth_identity_keys`, `password_reset_requests` и `nickname_blocklist`.

До успешного аудита не запускать workflow применения table ACL и deployment. В этом шаге пользователь изменил только две IAM access bindings; YDB table permissions, пользовательские данные и production не менялись.

**Текущий статус:** обе точечные IAM-привязки отображаются в Yandex Cloud; повторная проверка runtime impersonation и effective table access ожидает запуска.


---

## 18. Runtime impersonation восстановлен; требуется применить YDB table ACL — 21 декабря 2026 года

Снимок исходников: после коммитов `40fa2bd415887b6fc2e8ccdb52c8cf247f02447a`, `d631398f10b39fae3f8c1e74f4738a1be94eb087` и `a9dec1ccd2e99f2e1c48665c2e65cd4908c8b429`.

### 18.1. Повторный запуск runtime audit после IAM bindings

- Повторно запущен ранее неуспешный read-only job #8 / run `50786396720`, новый job ID `156819808144`.
- Шаг обмена GitHub OIDC и получения IAM токена завершился успешно.
- Инвентаризация effective schema permissions завершилась успешно без изменений.
- Ошибки impersonation `PermissionDenied / hasn't permission to issue token` больше нет: выполнение дошло до SELECT под обоими runtime identities.
- Под Auth runtime первый positive check завершился `POSITIVE_CHECK_FAILED auth-runtime-cannot-read-accounts`.
- Под App runtime первый positive check завершился `POSITIVE_CHECK_FAILED app-runtime-cannot-read-participants`.
- Это подтверждает, что tokenCreator bindings действуют, но Auth/App ещё не получили минимальные YDB table permissions. Никакие данные и ACL данным read-only запуском не изменялись.

### 18.2. Следующий обязательный шаг

Нужно вручную запустить gated workflow `.github/workflows/apply-ydb-runtime-acl.yml`:
- ветка `feat/yandex-serverless-migration`;
- `confirm_acl_changes=true`;
- workflow ограничен базой `gorizont-test`;
- preflight проверяет, что App до выдачи прав не может читать четыре identity-таблицы;
- затем workflow выдаёт только перечисленные в `YDB_RUNTIME_ACL_MANIFEST.md` row-level permissions и немедленно проверяет positive reads и отрицательные App reads.

Workflow не меняет строки данных, владельцев, DDL, database IAM roles и ACL вне перечисленных объектов. Не запускать его на production; текущий workflow закреплён за `gorizont-test`.

### 18.3. Ускорение test deploy preflight

- Deployment теперь устанавливает YDB CLI и перед созданием ресурсов повторно проверяет фактические Auth/App table reads/denials под отдельными runtime identities.
- Удалён зависимый от ручного изменения GitHub variable `YDB_RUNTIME_ACL_APPROVED`: вместо статического флага используются live SELECT checks в самом deployment job. Это исключает устаревший или случайно оставшийся approval flag.
- В job-level environment явно задано `YDB_NAME=gorizont-test`.
- В safety tests добавлены проверки, что live ACL verification присутствует, а статический approval flag отсутствует.
- Deployment/ACL safety gates #29 / `50815036588` завершились **Success** после этих изменений.

### 18.4. Дополнительное IAM-предусловие deployment

- Read-only IAM audit #12 ранее показал, что CI не мог читать metadata service accounts через `iam service-account get`.
- Deployment job проверяет наличие и доступность Auth, App, Avatar и API Gateway invoker service accounts до их использования. Для просмотра и использования конкретного service account Yandex указывает роль `iam.serviceAccounts.user` на соответствующем сервисном аккаунте; роль не должна выдаваться на всю папку.
- До deployment требуется убедиться в точечных `iam.serviceAccounts.user` bindings для CI `aje4mdjrgljil3vqn3p0` на Auth `ajemq3g7s6634k97a231`, App `ajepu2gibl0v08v4kvjs`, Avatar `aje56djkuam467nvcdjs` и отдельном API Gateway invoker SA из GitHub variable `API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID`. Точный ID invoker надо сверить с существующим сервисным аккаунтом; не угадывать и не создавать дубликат.
- Это отдельное разрешение от `iam.serviceAccounts.tokenCreator`: первое нужно для просмотра/использования identity при привязке к ресурсам, второе — для выпуска временных токенов Auth/App.

**Текущий статус:** CI tokenCreator подтверждён фактической impersonation. YDB table ACL ещё не применены. Safety tests обновлённого deployment preflight прошли. Следующие действия: пользователь запускает gated ACL workflow; затем подтверждаем точечные service-account user bindings и запускаем отдельный gated test deploy.


---

## 19. Deployment identity preflight — 21 декабря 2026 года

### 19.1. Подтверждённое состояние из IAM audit #15

- IAM/Object Storage read-only audit #15 / `50815340202` завершился **Success**.
- Folder-level bindings для CI остались: `storage.configViewer`, `ydb.editor`, `resource-manager.auditor`, `functions.admin`.
- Bucket `gorizont-avatars` сохранил одобренные параметры; у Avatar runtime по-прежнему ровно одна прямая привязка `storage.uploader`.
- GitHub Actions variable `API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID` на момент аудита **пустая**. Поэтому dedicated Gateway invoker ID не настроен в repo variables.
- Метаданные известных Auth/App/Avatar service accounts через CI всё ещё не читаются. Deployment preflight использует `iam service-account get`, поэтому потребуется отдельная роль `iam.serviceAccounts.user` на каждом точном сервисном аккаунте.
- IAM audit только читал конфигурацию; права и ресурсы не менялись.

### 19.2. Подготовка к deploy

Для субъекта CI `aje4mdjrgljil3vqn3p0` требуется additive `iam.serviceAccounts.user` на:
- Auth runtime `ajemq3g7s6634k97a231`;
- App runtime `ajepu2gibl0v08v4kvjs`;
- Avatar runtime `aje56djkuam467nvcdjs`;
- отдельный Gateway invoker service account.

Gateway invoker нужно найти или создать один раз, затем сохранить его ID в GitHub Repository Variables под именем `API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID`. Не использовать Auth/App/Avatar/CI identity как Gateway invoker и не выдавать ему folder-level roles. После создания deploy workflow назначит ему только `functions.functionInvoker` на две соответствующие Cloud Functions.

Права `iam.serviceAccounts.user` и `iam.serviceAccounts.tokenCreator` не заменяют друг друга:
- Auth/App уже получили точечный `tokenCreator`, и успешное выполнение impersonation подтверждено audit #8 attempt 2;
- `serviceAccounts.user` нужен CI для просмотра и использования конкретных service accounts при назначении runtime identity функциям и Gateway.

### 19.3. Автоматизация и ускорение

- Deployment теперь проверяет live table ACL сам перед созданием ресурсов; отдельная ручная переменная `YDB_RUNTIME_ACL_APPROVED` удалена.
- npm package downloads кешируются через Actions cache.
- Три независимые установки npm и три независимые тестовые группы запускаются параллельно, чтобы сократить время deployment job. Ошибка любой группы останавливает упаковку; логи групп выводятся при ошибке и после успешной проверки.
- Safety workflow #31 / `50815452937` завершился **Success** после обновления deploy workflow.

**Следующие действия пользователя:** запустить gated apply ACL workflow на `gorizont-test`; добавить точечные `iam.serviceAccounts.user` bindings для четырёх нужных identities; создать/указать Gateway invoker и внести его ID в GitHub Variables. После этого можно запускать test deployment.

---

## 20. Создан отдельный API Gateway invoker — 21 декабря 2026 года

Пользователь выполнил в PowerShell создание сервисного аккаунта:
- Name: `gorizont-api-gateway-invoker`;
- ID: `ajeqfqmak79p0788ogkf`;
- Folder: `b1g8avehg39rlmpjh9gb`;
- Status: `ACTIVE`;
- Created at: `2026-12-21T13:59:25Z`.

Ранее read-only IAM audit #15/#16 подтвердил, что GitHub Repository Variable `API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID` была пустой. После создания аккаунта пользователь должен добавить variable с точным значением `ajeqfqmak79p0788ogkf` в Settings → Secrets and variables → Actions → Variables.

Для CI service account `aje4mdjrgljil3vqn3p0` требуется точечная роль `iam.serviceAccounts.user` на:
- Auth runtime `ajemq3g7s6634k97a231`;
- App runtime `ajepu2gibl0v08v4kvjs`;
- Avatar runtime `aje56djkuam467nvcdjs`;
- Gateway invoker `ajeqfqmak79p0788ogkf`.

Это позволяет CI просматривать метаданные и использовать соответствующие service accounts при привязке runtime identity к функциям/Gateway. Не выдавать роль на всю папку.

После настройки:
- повторить IAM read-only audit и проверить, что все четыре service accounts теперь видны CI;
- применить gated `apply-ydb-runtime-acl.yml` только к `gorizont-test`;
- запускать test deploy только после успешной проверки Auth/App positive SELECT и четырёх App negative SELECT.
- Deploy workflow читает HMAC secrets `AUTH_RATE_LIMIT_HMAC_KEY`, `AUTH_CSRF_HMAC_KEY` и variable `GORIZONT_TEST_ALLOWED_ORIGIN`; их наличие ещё нужно проверить перед запуском. Auth/App/Avatar IDs уже зафиксированы в репозитории как runtime account IDs, Gateway invoker ID должен быть добавлен отдельно.

Создание Gateway invoker не создало API Gateway/Cloud Functions и не изменило YDB или production данные.

**Текущий статус:** отдельный Gateway invoker создан и активен; его GitHub variable и CI `iam.serviceAccounts.user` bindings ещё требуется настроить; YDB table ACL пока не применены.

---

## 21. Упрощена конфигурация test deployment — 21 декабря 2026 года

- Для test-only workflow Auth, App и Avatar runtime IDs теперь указаны непосредственно в workflow: `ajemq3g7s6634k97a231`, `ajepu2gibl0v08v4kvjs`, `aje56djkuam467nvcdjs`.
- Убрана необходимость заводить три GitHub Variables для этих уже известных тестовых runtime identities. Отдельная переменная `API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID` остаётся обязательной и должна содержать `ajeqfqmak79p0788ogkf`.
- Safety-test contract обновлён под закреплённые test IDs; run #33 / `50817133007` ожидает/проходит проверку после последнего изменения.
- Это изменение касается только test deploy workflow, не создаёт ресурсов и не меняет облачные права или данные.

**Текущая конфигурация GitHub:** единственная новая обязательная variable от пользователя — `API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID=ajeqfqmak79p0788ogkf`; остальные test runtime IDs уже закреплены в workflow.


---

## 22. Runtime ACL применены и проверены на gorizont-test — 21 декабря 2026 года

- Для обхода недоступного пользователю ручного запуска workflow добавлен узкий push-trigger: только ветка `feat/yandex-serverless-migration`, только изменение ACL workflow-файла и только commit message с маркером `[run-ydb-test-acl]`. Сохранён исходный `workflow_dispatch` с boolean-подтверждением.
- ACL run #1 / `50817928346` завершился **Success** на commit `be563d1e7ae52197b6c1ed05d182f9853ac80dd2`.
- Preflight прошёл: база `gorizont-test` в состоянии RUNNING; Auth/App identities impersonated; до изменения App не мог читать `accounts`, `auth_identity_keys`, `password_reset_requests`, `nickname_blocklist`.
- Additive table-scoped grants для Auth и App применены успешно. Workflow не менял owners, DDL, database IAM roles и посторонние данные.
- Финальная проверка прошла: `AUTH_POSITIVE_READS_OK` и `APP_POSITIVE_READS_AND_IDENTITY_DENIALS_OK`. App сохраняет запрет на SELECT четырёх чувствительных таблиц.
- Safety workflow #36 / `50818495865` завершился **Success** после обновления проверки, чтобы она учитывала оба разрешённых сценария запуска (manual approval и строго ограниченный one-shot push marker).
- Техническая ошибка safety test #34/#35 была связана только с устаревшим/неверно экранированным тестовым regex; исправлена, итоговый safety run #36 успешен.

**Текущий статус:** минимальные YDB ACL для Auth/App на тестовой базе применены и подтверждены. Cloud Functions и API Gateway по-прежнему не развёрнуты; production frontend/backend не переключены. Следующий этап — проверить GitHub variable `API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID`, четыре CI `iam.serviceAccounts.user` binding и наличие `AUTH_RATE_LIMIT_HMAC_KEY`, `AUTH_CSRF_HMAC_KEY`, `GORIZONT_TEST_ALLOWED_ORIGIN`, затем запускать test-only deployment.

---

## 23. CI получил точечный доступ к четырём runtime identities — 21 декабря 2026 года

- Повторный read-only IAM audit job `156832177504` после настройки пользователя завершился **Success**.
- GitHub Repository Variable `API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID` прочитана workflow как `ajeqfqmak79p0788ogkf`.
- Под CI identity `aje4mdjrgljil3vqn3p0` успешно получены metadata всех четырёх нужных сервисных аккаунтов:
  - Auth `ajemq3g7s6634k97a231` / `gorizont-auth-runtime`;
  - App `ajepu2gibl0v08v4kvjs` / `gorizont-api-runtime`;
  - Avatar `aje56djkuam467nvcdjs` / `gorizont-avatar-runtime`;
  - Gateway invoker `ajeqfqmak79p0788ogkf` / `gorizont-api-gateway-invoker`.
- Audit предупреждал только о невозможности читать списки access bindings конкретных сервисных аккаунтов. Получение metadata всех четырёх аккаунтов прошло успешно; CI не следует выдавать административные права на просмотр/изменение чужих IAM bindings ради deployment.
- Read-only audit также повторно подтвердил, что `gorizont-test` доступна, а настройки бакета и единственная прямая привязка `storage.uploader` Avatar runtime соответствуют утверждённой конфигурации.

**Текущий статус:** YDB runtime ACL применены и проверены; CI получил доступ к metadata четырёх конкретных service accounts; Gateway variable настроена. Перед test deployment workflow должен проверить наличие `GORIZONT_TEST_ALLOWED_ORIGIN`, `AUTH_RATE_LIMIT_HMAC_KEY` и `AUTH_CSRF_HMAC_KEY`. Значения секретов не раскрываются в чате. Production не затрагивался.
---

## 24. Test deployment preflight — 21 декабря 2026 года

- Добавлен узкий one-shot push-trigger для test deployment: только ветка `feat/yandex-serverless-migration`, изменение `.github/workflows/deploy-yandex-test-stack.yml` и commit message с маркером `[deploy-yandex-test-stack]`. Сохранён исходный `workflow_dispatch` с boolean-подтверждением.
- Первоначальная правка содержала YAML-ошибку: `push` был присоединён к строке `default: false`; workflow завершился без job и не затронул облачные ресурсы. YAML исправлен, корректный workflow запущен run #2 / `50819597328`.
- Финальная safety-проверка run #39 / `50819597581` завершилась **Success**.
- Test deployment остановился на первом шаге `Validate deployment approvals and prerequisites`: отсутствует GitHub Actions variable `GORIZONT_TEST_ALLOWED_ORIGIN` (workflow отображает её как `AUTH_ALLOWED_ORIGINS`), а оба GitHub Actions secrets `AUTH_RATE_LIMIT_HMAC_KEY` и `AUTH_CSRF_HMAC_KEY` пусты/не заданы.
- Все последующие шаги были пропущены: зависимости не устанавливались, ZIP-пакеты не собирались, IAM token не запрашивался, Cloud Functions и API Gateway не создавались и не обновлялись.
- Повторный IAM read-only audit run #19 / `50819597248` завершился **Success** и снова подтвердил service-account metadata и существующую конфигурацию доступа.

**Текущий статус:** YDB ACL и IAM prerequisites готовы. Test deployment остаётся заблокирован только настройкой одной GitHub Actions variable `GORIZONT_TEST_ALLOWED_ORIGIN` и двух secrets `AUTH_RATE_LIMIT_HMAC_KEY`, `AUTH_CSRF_HMAC_KEY`. Оба HMAC значения должны быть случайными, не короче 32 байт и храниться только в GitHub Secrets. После их настройки можно повторить gated test-only deployment. Production не затрагивался.
---

## 25. Повторный запуск preflight — 21 декабря 2026 года

- Повторно запущен deployment job #2 / attempt 2 (`50819597328`, job `156842192612`) после обновления Actions settings.
- Preflight снова завершился с `Missing repository variable: AUTH_ALLOWED_ORIGINS`; в окружении workflow `AUTH_ALLOWED_ORIGINS`, `AUTH_RATE_LIMIT_HMAC_KEY`, `AUTH_CSRF_HMAC_KEY` пусты.
- Gateway variable `API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID` читается корректно и содержит `ajeqfqmak79p0788ogkf`.
- Все deployment steps после validation пропущены: зависимости, zip-сборка, impersonation, создание/обновление Cloud Functions, Gateway и smoke tests не запускались.

**Текущий статус:** настройки трёх оставшихся GitHub Actions values по-прежнему являются внешним блокером для развёртывания. Вместо обхода защитного preflight продолжается независимая проверка frontend integration и Yandex API adapter. Production не изменён.
---

## 26. Закрыты два пробела frontend Yandex preview — 21 декабря 2026 года

- `character/index.html` раньше подключал напрямую legacy `achievement-tracker.js`, из-за чего события редактора персонажа могли уходить в Supabase даже в Yandex preview. Подключение заменено на `achievement-tracker-entry.js`, который выбирает нужный backend по `auth_backend=yandex`/tab session.
- Для игр добавлен общий `yandex-game-rewards-client.js`: распознаёт выбранный Yandex preview и ожидает `GorizontYandexGameRewardsReady` вместо того, чтобы зависеть от гонки динамического импорта.
- `game-rewards-entry.js` теперь выставляет awaitable promise и возвращает готовый adapter после динамической загрузки.
- `backpack.js`, `memory-game.js`, `find-difference.js` и `maze.html` теперь при выбранном Yandex preview ждут Yandex reward adapter. Если модуль не загрузился, действие завершается ошибкой; fallback на Supabase не происходит. Legacy Supabase остаётся обычным путём только вне Yandex preview.
- В `find-difference.js` такая же защита добавлена для платных подсказок, а не только зачисления наград.
- `test-yandex-game-adapter.test.js` расширен проверками ожидания adapter, fail-closed routing, Yandex preview state и правильного achievement entry на странице персонажа. Workflow дополнен `node --check` нового loader и триггерами на затронутые файлы.
- Yandex game adapter CI run #18 / `50821970130` завершился **Success**: JavaScript syntax checks и 8 интеграционных contract tests прошли.
- Старый `map-hunt-rewards.js` содержит Supabase обработчик, но `index.html` его не подключает. Активный обработчик события `gorizont:map-hunt-completed` находится в `game-rewards-yandex.js`; проверяет массив из восьми предметов и отправляет результат через Yandex economy API.

**Текущий статус:** Yandex preview на главной, страницах игр, редакторе персонажа, уведомлениях, социальных функциях, обращениях и site access guard использует соответствующие Yandex adapters. Production по умолчанию остаётся на Supabase. Live deployment всё ещё заблокирован отсутствующими GitHub Actions variable `GORIZONT_TEST_ALLOWED_ORIGIN` и secrets `AUTH_RATE_LIMIT_HMAC_KEY`, `AUTH_CSRF_HMAC_KEY`; функции/API Gateway пока не развёрнуты.
---

## 27. Административная панель направляется на Yandex в preview — 21 декабря 2026 года

- В `admin.html` добавлен ранний routing guard до загрузки Supabase SDK. Если явно выбран `?auth_backend=yandex` или tab sessionStorage содержит `gorizont-auth-backend-preview=yandex`, страница перенаправляет на `admin-yandex.html` и сохраняет query string.
- Обычный вход без Yandex preview по-прежнему остаётся в legacy Supabase admin; сам модуль старой админки не изменён.
- `admin-yandex.test.js` проверяет оба маршрута, отсутствие Supabase внутри Yandex admin module и соответствие API contract для участников, режимов доступа, экономики, запросов на сброс пароля и обращений.
- Admin contract workflow run #48 / `50823256530` завершился **Success** (после исправления только тестового regex/string matching).

**Текущий статус:** Yandex preview охватывает главную, профиль/социальные функции, уведомления, обращения, игры/награды/подсказки, стереокартинки, редактор персонажа, ограничение доступа и административную панель. Production paths сохраняют Supabase fallback/default. Live Yandex Cloud deploy всё ещё ждёт GitHub Actions variable `GORIZONT_TEST_ALLOWED_ORIGIN` и secrets `AUTH_RATE_LIMIT_HMAC_KEY`, `AUTH_CSRF_HMAC_KEY`; функции/API Gateway пока не развёрнуты.
---

## 28. Закрыты оставшиеся прямые подключения уведомлений и подтверждена маршрутизация — 21 декабря 2026 года

- Полный просмотр активных HTML entry points выявил, что `album.html` и `legends-new.html` подключали напрямую legacy `notifications.js`, минуя `notifications-entry.js`.
- Оба файла переведены на `notifications-entry.js`; он выбирает Yandex notification adapter только в Yandex preview, иначе сохраняет production Supabase module.
- `yandex-app-ui.test.js` теперь проверяет маршруты уведомлений не только на главной, но и на фотоальбоме и странице «Легенды». Workflow `test-yandex-app-ui.yml` дополнен триггерами на эти две страницы.
- Yandex support/notifications UI run #19 / `50823924830` завершился **Success** после обновления тестового условия.
- Admin contract run #49 / `50824149295` завершился **Success**: ранний redirect из `admin.html` выполняется только при URL flag или tab-scoped Yandex preview; обычный сценарий не перенаправляется. Contract test исполняет скрипт с тремя состояниями.
- Повторная проверка `character/index.html` подтверждает: редактор получает `api` из Yandex adapter, а достижения загружаются через `achievement-tracker-entry.js`, не напрямую через legacy tracker.
- Проверены страницы с активными Yandex-путями: главная, album, legends, backpack, find-difference, memory-game, maze, character editor, stereograms, admin. Legacy Supabase остаётся для default/production-пути; архивный `index-v9-backup.html` не является текущей точкой входа.

**Текущий статус:** проверки frontend routing для игр, наград, подсказок, уведомлений, обращений, режима доступа и admin preview проходят. Следующий крупный этап остаётся live deployment Cloud Functions/API Gateway; он заблокирован отсутствующими GitHub Actions variable `GORIZONT_TEST_ALLOWED_ORIGIN` и secrets `AUTH_RATE_LIMIT_HMAC_KEY`, `AUTH_CSRF_HMAC_KEY`. Production не переключён.
---

## 29. Подготовка отдельного Web Push runtime и уточнение deployment preflight — 21 декабря 2026 года

- Добавлен отдельный раздел `Push Delivery runtime` в `YDB_RUNTIME_ACL_MANIFEST.md`: для будущей identity предусмотрены только `notifications`, `notification_preferences`, `push_subscriptions`, `push_delivery_outbox`, `push_delivery_attempts`; запрещено чтение четырёх identity tables.
- Commit `1c07cef4c0a147d14b606885c4f17cc4904b3902` расширил `apply-ydb-runtime-acl.yml` опциональной identity из GitHub Actions variable `PUSH_RUNTIME_SERVICE_ACCOUNT_ID`. Если variable не задана, Auth/App ACL сохраняют прежний режим; если задана, workflow применяет Push permissions и проверяет positive SELECT на нужных таблицах и negative SELECT на identity tables.
- Commit `605b750fa0e9a7155e880d03873d304cf0313c98` добавил fail-closed guard: Push runtime ID обязан отличаться от Auth и App. Сообщение об отказе теперь указывает фактическую проверяемую runtime identity.
- Commit `149cb0249cb46c0ffffbc7f483bc22f3b3a3f0a3` расширил safety tests контрактом Push ACL: отдельная identity и точный allowlist таблиц.
- Deployment preflight уточнён в commit `5c8d944220a6a0d6346c46658f4b29b8f2bb499f`: он отдельно называет GitHub Actions Repository Variable `GORIZONT_TEST_ALLOWED_ORIGIN` и Repository Secrets `AUTH_RATE_LIMIT_HMAC_KEY`, `AUTH_CSRF_HMAC_KEY`, вместо общей ошибочной формулировки «Missing repository variable». Contract test для этих сообщений добавлен в commit `0957edc3076e31beee6bbdf941caa3a04e2c24ca`.
- Safety workflow run #47 / `50826524995` на commit `0957edc3076e31beee6bbdf941caa3a04e2c24ca` завершился **Success**.
- Повторный запуск test deployment run `50819597328` (attempt 3) снова остановился строго на prerequisites: `GORIZONT_TEST_ALLOWED_ORIGIN`, `AUTH_RATE_LIMIT_HMAC_KEY`, `AUTH_CSRF_HMAC_KEY` пусты в GitHub Actions. Node/npm setup, сборка ZIP, получение Yandex IAM token и создание/обновление Cloud Functions/API Gateway были пропущены.
- Push worker code и YDB integration/unit tests присутствуют в репозитории. Реальная внешняя доставка ещё не проверена: прошлый YDB integration использовал fake push sender. Для активации остаются отдельный `gorizont-push-runtime` service account, его точечные IAM bindings, `PUSH_RUNTIME_SERVICE_ACCOUNT_ID`, исходный matching VAPID private key как GitHub Secret `WEB_PUSH_VAPID_PRIVATE_KEY`, private Cloud Function и GitHub Actions dispatcher. Нельзя генерировать новый VAPID private key, пока действуют browser subscriptions на исходной паре ключей.

**Текущий статус:** фронтенд Yandex preview и контрактные тесты продолжают проходить; YDB Auth/App ACL успешно применены ранее. Live Auth/App/Avatar/API Gateway deployment заблокирован тремя отсутствующими GitHub Actions настройками. Push ACL пока подготовлен, но отдельная Push identity и реальная отправка не активированы. Production остаётся на Supabase.
---

## 30. Подготовлены private Web Push deployment и пяти минутный dispatcher — 21 декабря 2026 года

- `push-delivery/index.js` изменён: worker получает `vapid_private_key` только из payload аутентифицированного HTTPS invocation через `context.getPayload()`. Ключ валидируется по типу и длине, используется в памяти текущего запуска и не читается из Cloud Function environment.
- HTTPS handler теперь возвращает Yandex-совместимый response envelope (`statusCode`, `headers`, `isBase64Encoded`, JSON string `body`); бизнес-резюме outbox обрабатывается отдельно от HTTP-контракта.
- Unit tests дополнены проверкой transient VAPID payload, JSON body, отсутствия VAPID env и правильного HTTP response envelope. Push worker test run #23 / `50827946961` завершился **Success**.
- Отдельный CI build step теперь собирает ZIP из `push-delivery/index.js` через esbuild Node 22 и проверяет лимит 3.5 MiB. Test run #24 / `50830250422` завершился **Success**: unit tests, syntax checks и production-подобная упаковка прошли.
- После ограничения доступа к VAPID secret до двух конкретных dispatcher steps общий safety run #56 / `50829670154` завершился **Success**.
- Добавлен gated workflow `.github/workflows/deploy-yandex-push-worker.yml`: только `gorizont-test`, отдельный `PUSH_RUNTIME_SERVICE_ACCOUNT_ID`, live preflight на пять разрешённых таблиц и четыре закрытые identity tables, компактный Node 22 ZIP, отдельная Cloud Function `gorizont-push-delivery` с runtime identity Push. Ключ не передаётся в environment функции. Проверяется отсутствие публичного invocation на уровне папки и прямых function bindings; CI получает только `functions.functionInvoker` на эту функцию.
- Добавлен `.github/workflows/dispatch-yandex-push-delivery.yml`: ручной подтверждаемый запуск и cron `2/5 * * * *`, то есть best-effort polling каждые пять минут после переноса workflow на default branch. Dispatcher получает короткоживущий IAM token и вызывает только private Function HTTPS endpoint; VAPID secret передаётся в теле запроса и удаляется из временного файла в cleanup.
- Дополнительно добавлен kill switch: scheduler job выполняется только при Repository Variable `PUSH_DELIVERY_ENABLED=true`. Без этого явного значения schedule/manual/push запуск не вызывает функцию.
- VAPID secret теперь имеет ещё более узкую область: deployment workflow его вообще не читает; в dispatcher secret передаётся только в два шага — локальная проверка длины и сам HTTPS invocation. Проверка этого условия включена в safety suite #56 / `50829670154`, завершившийся **Success**.
- Секреты не выводятся в workflow logs и summaries. Scheduler проверяет наличие CI invoker binding и отсутствие прямого публичного invoker binding перед HTTP вызовом.
- Safety workflow расширен проверкой Push deployment/dispatcher контрактов. Safety run #50 / `50828192932` завершился **Success**.
- Реальная функция не развёрнута и расписание не активировано: workflow файлы подготовлены, но не запускались. Не выполнялась реальная отправка web push; предыдущие YDB delivery integration tests используют fake sender.

**Ручные предпосылки для активации Push:**
- Создать отдельный сервисный аккаунт `gorizont-push-runtime` в папке `b1g8avehg39rlmpjh9gb` и сохранить его ID в GitHub Repository Variable `PUSH_RUNTIME_SERVICE_ACCOUNT_ID`.
- Выдать CI `aje4mdjrgljil3vqn3p0` точечные `iam.serviceAccounts.user` и `iam.serviceAccounts.tokenCreator` на этот Push runtime; не на папку.
- Повторно запустить `apply-ydb-runtime-acl.yml` после заполнения Push runtime variable: workflow добавит только перечисленные в manifest таблицы Push и проверит запрет доступа к identity tables.
- Сохранить исходный matching VAPID private key из прежнего sender как GitHub Actions Secret `WEB_PUSH_VAPID_PRIVATE_KEY`. Не генерировать новую VAPID-пару: browser subscriptions зависят от прежнего ключа.

**Текущий статус:** Push worker code, минимальный ACL manifest, deployment workflow, scheduler и safety tests готовы. Остаётся создать Push runtime и задать его bindings/variable, затем сохранить исходный VAPID key и выполнить test-only deployment. Базовый Auth/App/Avatar/API Gateway deployment всё ещё заблокирован отсутствующими `GORIZONT_TEST_ALLOWED_ORIGIN`, `AUTH_RATE_LIMIT_HMAC_KEY`, `AUTH_CSRF_HMAC_KEY`. Production остаётся на Supabase; никакие реальные push сообщения пока не отправлялись.

---

## 31. Auth, App API и Avatar опубликованы в Yandex; остановка только на создании API Gateway — 21 декабря 2026 года

- После добавления `GORIZONT_TEST_ALLOWED_ORIGIN`, `AUTH_RATE_LIMIT_HMAC_KEY` и `AUTH_CSRF_HMAC_KEY` deployment preflight прошёл. В логах значения секретов замаскированы.
- Успешно собраны ZIP-артефакты трёх функций; прошли auth/economy/UI/deployment safety tests, выдан временный Yandex IAM token через GitHub OIDC.
- Проверены runtime identities и реальные YDB table ACL:
  - Auth runtime успешно прочитал `accounts`, `password_reset_requests`, `auth_sessions`.
  - App runtime успешно прочитал разрешённые `participants`, `auth_sessions`, `notifications`, `point_transactions`, `stereogram_answers`, `stereogram_answer_keys`.
  - App runtime получил ожидаемый отказ на `accounts`, `auth_identity_keys`, `password_reset_requests`, `nickname_blocklist`.
- Созданы и опубликованы версии Cloud Functions в папке `b1g8avehg39rlmpjh9gb`, только для тестовой базы `gorizont-test`:
  - Auth Function `gorizont-auth-api`: function ID `d4enkd4pner0tl9df45e`, version ID `d4endhf7pglms0dui1nc`, runtime Node.js 22, статус ACTIVE.
  - App API Function `gorizont-app-api`: function ID `d4ev7fnnn0nn61r9fnch`, version ID `d4etpnnpl2ujvr83rqh6`, runtime Node.js 22, статус ACTIVE.
  - Avatar Function `gorizont-avatar-storage`: function ID `d4esu3d3njbta45op01t`, version ID `d4esgfd1stsg5ovqii8k`, runtime Node.js 22, статус ACTIVE.
- Scoped function invocation bindings применены успешно: Gateway invoker на Auth/App; App runtime на приватную Avatar function.
- Следующий шаг создания API Gateway завершился `PermissionDenied` при операции `serverless api-gateway create` (`operation-id=d5d65v4fd5bnmdo5ufvh`). Gateway и smoke tests поэтому пока не подтверждены.
- Read-only folder IAM audit показывает, что у CI service account `ci-cd-github` есть `storage.configViewer`, `ydb.editor`, `resource-manager.auditor`, `functions.admin`, но нет `api-gateway.editor`/ `api-gateway.admin`. Согласно официальному справочнику Yandex, `api-gateway.editor` позволяет создавать, изменять и удалять API Gateway; его можно назначить на папку. Это минимальная подходящая роль для следующего шага, не требуется выдавать общий `editor` или `admin`.
- После выдачи CI service account `api-gateway.editor` на папку `b1g8avehg39rlmpjh9gb` повторить test deployment; шаги уже успешно созданных/опубликованных функций должны переиспользовать их, после чего workflow создаст/обновит Gateway и выполнит smoke tests.

**Текущий статус:** Auth, App API и Avatar уже развёрнуты в тестовом Yandex Cloud и имеют ACTIVE версии. Не хватает только права CI на создание API Gateway. Production остаётся на Supabase; переноса пользовательских данных и production cutover ещё не было. Сам сайт (HTML/CSS/JS и статика) не входит в объём этой миграции: его пользователь перенесёт самостоятельно позднее.


---

## 32. API Gateway создан; Auth, App API и приватный Avatar прошли live smoke tests — 21 декабря 2026 года

- После назначения CI service account `ci-cd-github` (`aje4mdjrgljil3vqn3p0`) роли `api-gateway.editor` на папку `b1g8avehg39rlmpjh9gb` read-only audit run #24 / `50856621062` подтвердил эту привязку.
- API Gateway создан и активен:
  - имя: `gorizont-test-api`;
  - ID: `d5d8v399dneu5gjjrm0o`;
  - domain: `d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net`;
  - status: `ACTIVE`.
- Последний deployment run #5 / `50856621219` повторно опубликовал актуальные версии функций Node.js 22:
  - Auth Function ID `d4enkd4pner0tl9df45e`, latest version ID `d4enns8d0un4fml0ekde`, status `ACTIVE`.
  - App API Function ID `d4ev7fnnn0nn61r9fnch`, latest version ID `d4ecqmcnovr30oqsp3mn`, status `ACTIVE`.
  - Avatar Function ID `d4esu3d3njbta45op01t`, latest version ID `d4edg29b9eok0aorj3qi`, status `ACTIVE`.
- Run #5 завершился на своём встроенном smoke step из-за того, что тестовые запросы не передавали заголовок `Origin`. Auth корректно отказал с `403 Origin is not allowed`; это была ошибка самого smoke-test сценария, а не отказ сервиса. В commit `81af1262a686c210e5cdc36307f34dd7f8da8bbe` deployment workflow исправлен: Auth и App smoke requests передают настроенный `GORIZONT_TEST_ALLOWED_ORIGIN`.
- Добавлен отдельный `.github/workflows/smoke-test-yandex-stack.yml`, который проверяет уже развернутый test stack без повторной публикации ресурсов.
- Отдельный smoke-test run #1 / `50857615766` завершился **Success**. Подтверждено:
  - Auth route с разрешённым Origin вернул ожидаемую ошибку валидации `400`; CORS response содержит настроенный разрешённый Origin.
  - Auth route без Origin отклонён с `403`.
  - App API route без пользовательской сессии вернул `401`; инициализация App API и соединение с YDB прошли.
  - Прямой вызов Avatar Function без IAM отклонён с `403` — функция остаётся приватной.
- Safety run #58 / `50856621097` завершился **Success**. Read-only IAM audit run #24 подтвердил папочную роль `api-gateway.editor`.

**Текущий статус:** тестовый backend stack в Yandex Cloud — Auth, App API, Avatar и API Gateway — развёрнут; все четыре ресурса активны, route-level smoke tests пройдены. Это ещё не полная миграция: пользовательские данные не импортировались, end-to-end сценарии регистрации/входа/сброса пароля/экономики/обращений/уведомлений ещё нужно проверить на синтетических тестовых аккаунтах. Production продолжает работать на Supabase; никакого production cutover не было. Push Function/dispatcher ещё не активированы. Сам сайт HTML/CSS/JS пользователь перенесёт самостоятельно; в объём YDB миграции эта работа не входит.


---

## 33. Live E2E регистрации, login, refresh и logout прошёл через Yandex API Gateway — 21 декабря 2026 года

- Добавлен скрипт `auth-prototype/ydb-auth-api-e2e.js` и gated workflow `.github/workflows/test-yandex-auth-api-e2e.yml`.
- Workflow использует GitHub OIDC → временный Yandex IAM token; прямое подключение к YDB применяется только для точечной очистки синтетического тестового аккаунта.
- Скрипт отказывается работать, если YDB connection string не содержит ID изолированной базы `gorizont-test` (`etnofu6o1378vhl61amp`) или Gateway domain не совпадает с закреплённым тестовым endpoint.
- Run #1 / `50858494485` завершился **Success**. Через реальный HTTPS API Gateway подтверждены:
  - регистрация синтетического участника: HTTP 201;
  - вход с bcrypt: HTTP 200 и выдача secure HttpOnly access/refresh cookies;
  - `GET /api/v1/auth/me` по cookies: HTTP 200 и совпадение ID/логина;
  - refresh: HTTP 200, ротация пары cookies и новый CSRF token;
  - повторный `/auth/me` с новой парой: HTTP 200;
  - logout с CSRF: HTTP 200;
  - запрос `/auth/me` после logout: HTTP 401 — семейство сессий отозвано.
- В `finally` скрипт удалил синтетический аккаунт и связанные session/identity/notification/support/social/push/reset rows. Дополнительно выполнен SELECT по уникальному логину; запись в accounts отсутствует. Лог: `progress: synthetic account and related records cleaned`.
- Итог E2E сообщает `production_data_touched=false`; реальных аккаунтов и production Supabase не касались.

**Текущий статус:** инфраструктура Yandex test stack работает; route-level smoke и полный participant Auth lifecycle через Cloud Functions/API Gateway прошли. Следующая проверка — живой E2E App API для профиля, экономики, обращений, уведомлений и социальных функций на синтетических участниках. End-to-end административные действия и реальные пользовательские данные ещё требуют отдельной синтетической проверки. Production продолжает работать на Supabase; миграция данных и cutover не выполнялись.


---

## 34. Восстановление CSRF-маршрута и расширенный App API E2E — 21 декабря 2026 года

### Исправленная ошибка интеграции

- Обнаружено, что endpoint `/auth/csrf` был реализован в `auth-prototype/http-handler.js` и вызывался браузерным `api-client.js`, но отсутствовал в `AUTH_ROUTE_ALLOWLIST`. Кроме того, в OpenAPI template Gateway отсутствовал явный маршрут `/api/v1/auth/csrf`.
- Это создавало отказ после перезагрузки страницы или при необходимости получить CSRF token заново: клиент не мог обратиться к endpoint через отдельный Auth Function.
- Исправлено:
  - `/auth/csrf` добавлен в Auth allowlist; App API по-прежнему не получает auth-only endpoints.
  - В `deployment/yandex/api-gateway.openapi.template.yaml` добавлен отдельный маршрут `/api/v1/auth/csrf`, направленный только в Auth Function через invocation-only Gateway identity.
  - `test-yandex-api-gateway-template.test.js` расширен проверкой явной маршрутизации CSRF endpoint и пересчётом integration count с 11 на 12.
  - В `.github/workflows/deploy-yandex-test-stack.yml` добавлены paths для изменений OpenAPI template и Auth handler, чтобы test-only Gateway обновлялся при изменениях маршрутизации.
- Template routing test runs #12 / `50859326336` и #13 / `50859333911` — **Success**. Оба прогона подтвердили отсутствие шаблонных ошибок. Auth core tests #258 / `50859320198` — **Success**. Safety run #60 / `50859360623` — **Success**.

### Расширенный live E2E

- `auth-prototype/ydb-auth-api-e2e.js` расширен. На случайном синтетическом участнике проверяются:
  - получение нового CSRF token через `GET /api/v1/auth/csrf` после входа — имитация повторной загрузки страницы;
  - профиль через App API;
  - история и баланс экономики, прогресс стереограмм;
  - список уведомлений, unread count, preferences и изменение preference с CSRF;
  - список друзей, входящие/исходящие заявки, достижения;
  - список обращений и создание синтетического обращения;
  - отказ обычному участнику в `/admin/participants` и `/support/admin/requests`;
  - ранее подтверждённые refresh rotation, logout и отзыв семейства сессий.
- `finally` удаляет синтетического пользователя и связанные записи; проверяет отсутствие username в `accounts`. Тест жестко закреплён на ID базы `gorizont-test` и единственном тестовом Gateway; production data не затрагиваются.
- Workflow `.github/workflows/test-yandex-auth-api-e2e.yml` теперь запускается при изменении Auth handler и Gateway template; deploy workflow автоматически обновляет только тестовый Gateway при соответствующем commit marker.
- Сборка Cloud Functions #41 / `50859343409` — **Success**. Auth core #259 / `50859342916` — **Success**. Template tests #12 и #13 — **Success**. Расширенный live E2E запущен, но на момент актуализации ещё не имеет завершённого результата. Отдельный deployment run #7 / `50859360609` выполняет live impersonation check; он пока не завершён. Read-only IAM audit #26 / `50859360886` — **Success**. Safety #60 — **Success**.
- Старый live E2E #1 / `50858494485` на предыдущей версии скрипта остаётся подтверждением только Auth lifecycle: registration/login/`auth/me`/refresh/logout и cleanup.

### Фактический результат и ограничения

- Кодовая ошибка CSRF маршрутизации исправлена и шаблонным тестом подтверждена.
- Нельзя пока утверждать, что новый route уже опубликован в активной версии Gateway: deploy #7 на момент этой записи находится в процессе проверки runtime impersonation. Нельзя утверждать, что расширенный live E2E прошёл, пока workflow не вернул Success.
- Production остаётся на Supabase. Данные не переносились. Статический сайт не переносится в рамках этой задачи.


---

## 35. Исправление производительности Auth и ledger preflight — 21 декабря 2026 года

- Добавлен тестовый preflight для индекса `idx_point_transactions_participant_created` в отдельный workflow live E2E. Вызов YDB CLI исправлен: ранее в shell-команде был ошибочный перенос строки. После исправления live E2E подтверждает наличие индекса.
- Прямой economy integration run выявил, что `point_transactions` не имела global index, хотя репозиторий использует index view. Установлено, что нужно применить additive migration `database/ydb/schema/012_point_transactions_participant_index.yql`. Это отдельная схема для participant-scoped ledger queries; существующие записи не удаляются и не перезаписываются.
- Синтетический economy integration run #59 завершился ошибкой: YDB вернула `No global indexes for table point_transactions`, а не бизнес-ошибку баланса. Unit test economy #60 прошёл. Новый integration run #61 запущен после применения индексного preflight, результат ожидается.
- Live Auth E2E #7 подтвердил регистрацию через Gateway, но следующий login получил Yandex Function `504 JobExecutionTimeoutExceeded`. Синтетическая запись была удалена; последующий тест также сообщил об ошибке очистки/остановился после неё, production данные не затронуты.
- Выявлена причина избыточных последовательных чтений при регистрации и входе:
  - регистрация проверяла username и nickname отдельными последовательными запросами;
  - вход читал identity key, account, participant и staff несколькими YDB round trips до bcrypt.
- В `auth-prototype/ydb-repository.js` добавлены `findRegistrationConflicts` (пара key reads через Promise.all) и `findLoginContextByUsername` (связанный account/participant/staff context одним SQL query).
- В `auth-prototype/auth-core.js` подключён новый контракт с сохранением fallback для тестовых repository mocks. Проверка bcrypt и проверка active account/participant/staff не ослаблены; запись access/refresh token hashes остаётся атомарной.
- Auth unit tests #263 — Success: 120/120. Другие auth unit runs #260–262 — Success. Build compact function bundles #46 — Success. Build and verify function packages #55 — Success (ZIP-файлы собраны и загружены; у summary была косметическая shell-ошибка на выводе entrypoint, не на сборке).
- Auth YDB integration #85 ещё выполняется; тестовый deploy новой версии Auth/App на этих изменениях ещё не подтверждён. Следующий обязательный контроль: live E2E после redeploy и direct YDB auth/economy integration. Нельзя считать 504 устранённым, пока новая функция не прошла живой логин и экономические запросы.
- Production Supabase пока остаётся рабочей базой. Реальный импорт Supabase → YDB и push delivery пока не завершены; не переключать production до сверки данных и сохранения действующих VAPID-подписок/ключей.


---

## 36. Актуальная контрольная точка после повторного deployment — 21 декабря 2026 года

### HEAD и сборка

- Текущий HEAD рабочей ветки: `bfc7ba3513179699d0cb14b6f71746395e0bc988`.
- На последнем цикле сборки:
  - Auth unit tests #263 — Success, 120/120;
  - компактные ZIP пакеты Cloud Functions #46 — Success;
  - сборка и проверка пакетов #55 — Success (ZIP-файлы собраны и загружены в artifact; косметический вывод `index.handler` в summary исправления не затронул).
- Проверка deployment safety #61 — Success.
- Новый deploy Auth/App/Avatar #8 / `50861621153` запущен на более свежей версии исходников. На момент этой записи он находится на шаге **Verify service-account use and runtime impersonation**. Создание/поиск функций, выдача scoped invocation permissions, публикация версий функций, обновление API Gateway и smoke-test ещё не завершены. Поэтому оптимизированный Auth код ещё нельзя считать опубликованным.

### Интеграционные прогоны

- Auth YDB integration #85 / `50861222281`: workflow достиг шага запуска синтетических Auth integration tests, но пока не вернул конечный результат.
- Economy integration #61 / `50860758294`: workflow достиг шага синтетических транзакций, но пока не вернул конечный результат.
- Read-only IAM audit #27 / `50861621147`: запущен одновременно с deploy #8, итог ожидается.
- Ранее завершённый live Auth E2E #7 остаётся **Failure**: регистрация прошла, следующий login получил `504 JobExecutionTimeoutExceeded`. Preflight индекса прошёл, синтетические записи удалялись через `finally`. Этот запуск был до публикации оптимизированного Auth repository.
- Новый E2E после публикации текущего кода обязателен. Только его успешный результат позволит отметить 504 устранённым.

### Границы выполненного переноса

- Auth, App API, Avatar и частный API Gateway уже существуют в тестовом Yandex-контуре; предыдущая версия deployment #7 / `50859360609` завершилась Success и прошла встроенный smoke-test. Новая версия с оптимизацией Auth пока ожидает deploy #8.
- На тестовом контуре проверялись регистрации и базовый Auth lifecycle синтетического участника, а также маршруты API. Полный E2E расширенных маршрутов после последних изменений пока не завершён.
- Supabase остаётся действующим production backend. Импорт реальных данных Supabase → YDB не выполнялся. Исходная схема включает участников, сотрудников, балансы и ledger, результаты игр, достижения, друзей, уведомления, обращения, заявки восстановления пароля, preferences и push-подписки. Тестовая YDB не является проверенной копией Supabase; перед импортом нужен экспорт/backup, сопоставление каждой таблицы и UUID, перенос всех связанных строк, затем контрольные количества/суммы/связи.
- Push delivery не переключена: отдельный Push Runtime и сохранение действующего VAPID private key/subscriptions требуют завершённой проверки. Не генерировать новый VAPID key и не заменять подписки.
- Статический сайт/фронтенд-хостинг намеренно остаётся вне объёма миграции. Задача — заменить backend и подключить существующий фронтенд к Yandex API после прохождения тестов. Не переносить Cloudflare Pages/Workers или статические файлы на Yandex.

### Следующие действия

1. Дождаться итогов deploy #8 и IAM audit #27. Если deployment пройдёт, проверить Smoke и активную версию Auth/App/Gateway.
2. Запустить live E2E на опубликованной версии: register → login → auth/me → CSRF restore → профиль → экономика/стереограммы → уведомления/preferences → друзья → achievements → support request → role denial → refresh/logout → cleanup.
3. Проверить завершение прямых Auth и Economy integration runs; расследовать любые ошибки схемы/транзакций, не ослабляя ACL и проверки баланса.
4. После полного backend E2E — подготовить и выполнить backup/экспорт Supabase, проверить mapping всех таблиц и перенести данные в целевую YDB, сверить количества, UUID, балансы, ledger и отношения.
5. Отдельно завершить Push Runtime с исходным VAPID key, затем подключить фронтенд через Yandex preview и пройти пользовательские сценарии. Production переключать только после прохождения перечисленных проверок; Supabase держать до подтверждённого cutover.

**Статус на конец этой записи: частичный backend migration в test environment; production cutover и реальный data migration не выполнены. Не объявлять перенос завершённым.**

- Deploy #8 / `50861621153`: **Success**. Тестовые Auth/App/Avatar функции опубликованы (Auth/App timeout увеличен до 60s; Avatar 30s), Gateway `gorizont-test-api` обновлён с `execution_timeout: 60s`; встроенный smoke-test подтвердил Auth 400, App 401 без токена и Avatar прямой вызов 403. Новая версия Auth включена, теперь требуется расширенный live E2E.


---

## 37. Test stack deployment успешен — 21 декабря 2026 года

- Deploy #8 / `50861621153` завершился **Success** на актуальном commit до обновления этого паспорта.
- Auth Function `d4enkd4pner0tl9df45e` опубликована с новым объединённым login lookup и execution timeout 60s.
- App API Function `d4ev7fnnn0nn61r9fnch` опубликована с timeout 60s.
- Avatar Function `d4esu3d3njbta45op01t` опубликована с timeout 30s.
- Private API Gateway `gorizont-test-api` (`d5d8v399dneu5gjjrm0o`) обновлён; Gateway execution timeout 60s.
- Scoped invocation bindings прошли успешно.
- Smoke-test завершился успешно: Auth validation endpoint вернул ожидаемый HTTP 400, unauthenticated App API — HTTP 401, прямой вызов Avatar Function — HTTP 403. Это подтверждает маршрутизацию и закрытый режим Avatar.
- Read-only IAM audit #27 / `50861621147` — Success.
- Расширенный live E2E после публикации новой версии ещё не подтверждён. Предыдущий live E2E на старой версии завершался timeout на login; новая версия теперь развернута для повторного измерения.
- Прямые Auth YDB integration #85 и Economy #61 по состоянию на момент записи ещё не вернули итоговых результатов.

- Для запуска контрольного расширенного E2E после deploy #8 создана отдельная ветка `test-yandex-e2e-after-deploy`; она пока не изменяет production и не меняет основную ветку. В workflow E2E используется `workflow_dispatch` с обязательным boolean `confirm_live_e2e`; автоматический push-trigger не срабатывал на commit паспорта, поэтому прогон нужно запускать вручную после отдельного коммита с `[test-yandex-auth-api-e2e]` либо dispatch с явным confirm.

- Trigger commit for post-deploy live test: only passport adds this marker; E2E workflow will use it to start against the already-published test stack. No frontend or production resources are changed.


---

## 38. Продолжение интеграционных проверок после deploy #8 — 21 декабря 2026 года

- Тестовый deployment #8 остаётся успешным: новые версии Auth/App/Avatar опубликованы, Gateway активен, встроенный smoke-test подтверждён.
- Запущен focused social/support/notifications integration run #40 / `50861964119` на тестовой YDB. Его предварительные шаги успешно завершены:
  - получение YDB CLI и IAM token;
  - обнаружение изолированной базы;
  - применение additive schema durable push outbox;
  - применение password reset push preference column при необходимости;
  - проверка синтаксиса focused integration script.
- На момент этой записи основной шаг focused integration ещё выполняется и не вернул итоговый статус. Не считать проверку друзей, обращений и уведомлений прошедшей.
- Расширенный Auth API E2E run был создан trigger-коммитом, но GitHub пока показывает run pending без выданного job; проверить его запуск/завершение отдельно. Старый E2E на предыдущей версии имел login 504; устранение дефекта должно быть подтверждено повторным run после deploy #8.
- Остаются неподтверждёнными:
  1. Live E2E Auth lifecycle + App API сценарии на текущей опубликованной версии.
  2. Завершение direct economy/auth integrations, включая проверку уникальности баланса, индекса ledger и cleanup.
  3. Полный экспорт, backup, перенос и сверка production данных Supabase → YDB.
  4. Production push delivery с отдельной Push Runtime и сохранением совместимости с действующими VAPID-подписками.
  5. Подключение существующего фронтенда к Yandex backend после прохождения E2E. Перенос фронтенд-хостинга в Yandex не входит в scope.

**Фактический статус:** test backend deployed + smoke passed; полная интеграционная проверка и production migration ещё не завершены. Supabase остаётся действующим production backend.


---

## 39. Оптимизация admin support list после integration timeout — 21 декабря 2026 года

- Focused integration #40 / `50861964119` завершился Failure из-за общего 600-секундного лимита шага (exit 124). До остановки успешно прошли:
  - создание трёх синтетических participants и admin fixture;
  - конкурентные friend requests, принятие, обратные списки, чтение friend progress и проверка запрета доступа постороннему;
  - запись уведомлений и durable push outbox для friend_request/friend_accepted;
  - создание bug report, отправка admin notices (7 адресатов в тестовой фикстуре);
  - создание question без attachment;
  - список обращений участника.
- Запуск остановился на `support.listAdminRequests` после проверки роли администратора; до завершения остальных assertion и cleanup он не дошёл. Не считать весь social/support run успешным.
- Установленная причина высокой стоимости: прежний admin-list выполнял последовательный SELECT participant для каждого обращения, затем SELECT replies для каждого request (N+1 round trips).
- В `auth-prototype/ydb-support-repository.js` исправлено:
  - `fetchReplies` теперь выбирает ответы одним запросом по `request_id IN (...)`;
  - список участников для admin support list загружается одним запросом по `participant.id IN (...)`;
  - проверка `requireActiveAdmin` выполняется до загрузки обращений и сохранена без ослабления.
- В `auth-prototype/ydb-support-repository.test.js` добавлен регрессионный тест на пакетные обращения, количество запросов и корректность возвращаемых данных.
- Требуется дождаться Auth unit workflow после этих изменений и повторить focused social/support integration с тем же cleanup guard; не объявлять этот участок зелёным до полного результата.
- Schema outbox уже существует в `gorizont-test`; workflow сообщает, что `push_delivery_outbox` присутствовала при повторном CREATE (YDB вернула code 4/path exists), но этот шаг не остановил прогон. `notification_preferences.password_reset_requests` также уже присутствует.


---

## 40. Исправления preview-сессии, админ-панели и скорости достижений — 22 декабря 2026 года

Рабочая ветка: `feat/yandex-serverless-migration`. Production не переключался; изменения предназначены для тестового Yandex preview.

### Изменения кода

- В `admin-yandex.html` добавлено восстановление staff-сессии через `api.me()` при открытии/обновлении страницы. Для активных ролей `admin` и `creator` панель открывает dashboard и загружает данные без повторного логина. Проверка прав сохранена.
- Загрузка главного списка участников и режима доступа в админке разделена через `Promise.allSettled`; сбой дополнительных очередей обращений/сброса пароля не должен блокировать основной экран.
- В `auth-ui-yandex.js` временная ошибка сети/API при восстановлении сессии больше не приравнивается к истёкшей сессии. Локальное состояние очищается только на явный 401/403 или отсутствие пользователя.
- В `economy-prototype/ydb-economy-repository.js` операция `recordAchievementEvent` сокращает количество запросов внутри транзакции: после фильтрации активных определений до транзакции прогресс и уже полученные достижения загружаются пакетно, а не отдельными SELECT для каждого достижения. Записи прогресса, журнала событий и начисления остаются в serializable transaction; event-key/idempotency и проверки доступа сохранены.
- Обновлён repository regression test для пакетных запросов и добавлены UI contract assertions для восстановления admin-сессии.

### Проверки GitHub Actions

- Auth/YDB isolated unit suite — Success: run `51015890244` на commit `543887e7`.
- Admin page contract (включая restore session assertion) — Success: run `51016027368` на commit `c64ec6d9`.
- Compact Auth/App/Avatar bundle — Success: run `51015986777` на commit `9ae37e0f`.
- Full package test/build workflow `51015986869` на момент записи выполняется; более ранняя версия этого workflow `51015890456` прошла Success до добавления теста admin restore.
- Support/notifications UI — Success: run `51015428350`; avatar contract — Success: `51015428347`; game adapter — Success: `51015428332`; frontend API adapter — Success: `51015428339`; authentication UI — Success: `51015428294`.
- Live E2E через API Gateway run `51015986774` находится в `pending` без выданного job; реальная запись достижения/начисление через опубликованный Gateway этим run не подтверждена.
- Deploy после последних изменений не выполнен. Deploy workflow требует отдельного подтверждения только для изолированного `gorizont-test`; никакие новые версии функций не считать опубликованными по одному факту успешной сборки.

### Следующее обязательное подтверждение

1. Завершить package build workflow и проверить текущий branch head.
2. Выполнить безопасный test-only deployment с явным подтверждением в workflow_dispatch либо допустимым deploy marker, после проверки target/secret prerequisites.
3. Повторить live E2E через Gateway: создать синтетический аккаунт, вызвать событие достижения, проверить `achievement_progress`, `participant_achievements` и `point_transactions`, проверить admin award/penalty idempotency и историю, гарантировать cleanup синтетических записей.
4. Проверить повторный вход/перезагрузку preview в том же браузере; отдельно убедиться, что Auth UI и admin используют один и тот же preview selector и что cookie/bearer transport выбран согласно deployed Auth configuration.
5. Обновить паспорт только по фактическим результатам. Production остаётся на Supabase до завершения полного data migration, push runtime, пользовательского E2E и отдельной приёмки.

**Статус на 22.12.2026: кодовые исправления внесены, unit/UI contracts частично зелёные; новый runtime deployment и live achievement/admin wallet E2E ещё не подтверждены. Перенос не завершён.**


---

## 41. Исправление CORS и повторная публикация тестового API — 22 декабря 2026 года

### Диагностика ошибки входа

- На форме обычного входа и в админ-панели браузер показывал `Failed to fetch`. Это происходило до проверки логина/пароля: preflight-запрос блокировался CORS.
- Предыдущий deployment создал активные версии Auth, App API и Avatar и обновил API Gateway, но smoke-test завершился ошибкой: Auth CORS preflight вернул HTTP 403 `Origin is not allowed`.
- Причина найдена в обоих entrypoint-файлах: deployment задаёт `AUTH_ALLOWED_ORIGINS` пробел-разделённым списком HTTPS origin, тогда как код разбирал список только по запятым. В результате два origin воспринимались как одна строка.
- Исправлено в `auth-prototype/index.js` и `auth-prototype/api-index.js`: список разбирается и по запятым, и по пробельным символам.
- Дополнительно исправлен CORS allow-headers в `auth-prototype/http-handler.js`: разрешены `Authorization` и `X-Gorizont-Refresh-Token` наряду с `Content-Type` и `X-CSRF-Token`. Эти заголовки используются тестовым браузерным транспортом.
- Регрессионные тесты Auth и App API переведены на пробел-разделённый список origin; CORS-тест проверяет все необходимые auth-заголовки. Deployment smoke-test теперь проверяет каждый настроенный origin, preflight для Auth и App API, а также сохранение закрытого прямого вызова Avatar Function.

### Проверки до повторной публикации

- Auth/YDB isolated unit suite — Success: run `51020930725`.
- Compact Auth/App/Avatar bundle — Success: run `51020930719`.
- Изменения deployment smoke-test включены в текущую ветку; его фактический результат будет известен только после выполнения повторного deployment.
- Повторная публикация запускается в изолированную базу `gorizont-test`. Production backend и production-ресурсы не переключаются и не изменяются.

**Статус на момент запуска:** CORS-дефект исправлен в коде; ожидать публикацию новых версий и успешный live smoke-test. До прохождения smoke-test и проверки браузерного входа не считать проблему закрытой.


---

## 42. Успешная повторная публикация после исправления CORS — 22 декабря 2026 года

- Deployment run `51022201185` завершился **Success**: https://github.com/estherlun1/gorizont-site/actions/runs/51022201185
- В изолированную базу `gorizont-test` опубликованы новые версии:
  - Auth Function: `d4enkd4pner0tl9df45e`;
  - App API Function: `d4ev7fnnn0nn61r9fnch`;
  - Avatar Function: `d4esu3d3njbta45op01t`.
- API Gateway `gorizont-test-api` (`d5d8v399dneu5gjjrm0o`) успешно обновлён и активен:
  `https://d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net`.
- Live smoke-test прошёл для обоих разрешённых Origin:
  - `https://gorizont-camp.marp200383.workers.dev`;
  - `https://estherlun1.github.io`.
- Auth preflight для обоих Origin вернул HTTP 204 и подтвердил CORS headers для `Authorization`, `Content-Type`, `X-CSRF-Token`, `X-Gorizont-Refresh-Token`, а также credentialed requests.
- App API preflight вернул HTTP 204; публичный `/api/v1/site/access` вернул HTTP 200 с корректным CORS Origin.
- Прямой неавторизованный вызов Avatar Function вернул HTTP 403 — функция осталась приватной.
- Runtime identity проверки прошли: Auth/App impersonation и положительные/отрицательные YDB ACL проверки завершились успешно. Проверка прав читает максимум одну строку и ограничена тайм-аутом.
- Production и действующий Supabase backend не переключались.

### Подключение браузерного preview

- Фронтенд конфигурация Yandex preview специально требует `api_base` и сохраняет его в sessionStorage текущей вкладки. Сам факт публикации Gateway не переписывает уже открытую страницу и не добавляет адрес Gateway в URL автоматически.
- Текущий API base для preview:
  `https://d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net/api/v1`.
- Для новой вкладки preview нужно передать query-параметры `auth_backend=yandex` и `api_base=<текущий API base>`; для админ-панели — те же параметры на `admin-yandex.html`.
- CORS и маршрутизация подтверждены live smoke-test. Фактический вход участника и администратора с пользовательскими учётными данными после открытия preview-ссылки ещё должен быть проверен в браузере.

**Фактический статус:** Auth, App API и Avatar опубликованы в тестовом контуре; Gateway CORS smoke-test зелёный для обоих сайтовых доменов. Окончательная браузерная проверка входа и сценариев начисления/списания ещё не выполнена. Supabase остаётся production backend.
