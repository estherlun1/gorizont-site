# Паспорт миграции «Горизонта» на Yandex Cloud

Дата актуализации: 21 декабря 2026 года  
Рабочая ветка: `feat/yandex-serverless-migration`  
Репозиторий: `estherlun1/gorizont-site`  
Назначение документа: единая контрольная точка фактического состояния миграции. Более ранние планы и аудиты ниже не считаются доказательством развёртывания.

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
- По действующим лимитам Cloud Functions ZIP больше 3.5 MB должен загружаться через Object Storage. В текущей конфигурации `ci-cd-github` имеет `storage.configViewer`, не подтверждено право загрузки в отдельный package bucket. Бакет `gorizont-avatars` не переиспользовать для кода функций.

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
