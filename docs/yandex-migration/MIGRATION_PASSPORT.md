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
