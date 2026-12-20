# Аудит миграции Supabase → Yandex Cloud / YDB
Дата аудита: 2026-12-18
Статус: предварительная инвентаризация, без изменений production.

## Границы и безопасность
- Production Supabase остаётся действующим источником истины до отдельного согласованного переключения.
- Все эксперименты с YDB выполнять только в изолированной базе `gorizont-test`.
- Не выполнять повторный импорт реальных данных без отдельного согласия.
- Не менять frontend routing и DNS до прохождения интеграционных и приёмочных тестов.
- Секреты и персональные данные в этот документ не включать.
- Ветка аудита: `feat/yandex-serverless-migration`.
- Проверенный HEAD ветки на момент начала этого этапа: `18a2f2f836354233e2ca17091f4e4d0749c3f0f1`.

## 1. Объём существующей базы
В схеме `public` обнаружено 30 таблиц:
1. `participants`
2. `staff_profiles`
3. `camp_sessions`
4. `enrollments`
5. `games`
6. `game_results`
7. `achievements`
8. `participant_achievements`
9. `point_transactions`
10. `products`
11. `orders`
12. `activity_log`
13. `game_weekly_rewards`
14. `game_daily_rewards`
15. `achievement_progress`
16. `achievement_events`
17. `friend_requests`
18. `participant_friends`
19. `nickname_blocklist`
20. `nickname_moderation_log`
21. `game_hint_sessions`
22. `game_hint_uses`
23. `stereogram_answers`
24. `site_access_settings`
25. `developer_requests`
26. `developer_request_replies`
27. `notification_preferences`
28. `notifications`
29. `push_subscriptions`
30. `password_reset_requests`

Требуется сохранить первичные ключи, внешние ключи, уникальные ограничения, CHECK-ограничения и индексы. В частности:
- дружба хранится упорядоченной парой участников;
- заявки в друзья имеют статусы pending / accepted / rejected / cancelled;
- ежедневные награды уникальны по участнику, игре и московской календарной дате;
- еженедельные награды имеют отдельную таблицу и отдельное ограничение;
- game_results использует уникальный idempotency_key;
- покупки должны сохранять цену на момент заказа и проверку total = unit_price × quantity;
- история транзакций и кошельки должны сохранять тип кошелька.

## 2. Edge Functions (20)
Обнаружены следующие активные функции:
- `gorizont-social-achievements` — достижения, прогресс, события, никнейм, поиск/списки друзей и заявки.
- `admin-moderate-nickname` — административная модерация никнейма и штраф.
- `register-user` — создание аккаунта и профиля, проверка никнейма.
- `request-participant-password-reset` — запрос восстановления пароля с ограничением частоты и уведомлением администрации.
- `complete-daily-game` — проверка результата ежедневной игры и запрос награды.
- `complete-map-hunt` — проверка 8 идентификаторов карты и подтверждение прохождения.
- `change-participant-password` — установка нового пароля после временного пароля.
- `login-user` — вход участника по username/password.
- `site-access-status` — получение режима доступа и флага сотрудника.
- `use-game-hint` — списание за подсказки в игре «Найди отличия».
- `admin-deduct-points` — административное списание горизонтиков.
- `admin-update-participant-role` — изменение роли участника / зимнего теста.
- `admin-award-points` — ручное начисление горизонтиков.
- `admin-list-participants` — список участников, роли и балансы.
- `complete-game` — проверка 16 предметов рюкзака и подтверждение прохождения.
- `send-web-push` — отправка push-уведомлений по настройкам пользователя.
- `admin-manage-site-access` — чтение и изменение режима доступа.
- `admin-reset-participant-password` — выдача временного пароля администрацией.
- `admin-list-point-transactions` — история транзакций участника.
- `developer-requests` — обращения, ответы, статусы и уведомления.

## 3. SQL-функции (19)
- `admin_deduct_points`
- `admin_get_site_access_mode`
- `admin_set_site_access_mode`
- `apply_registration_access_mode`
- `award_daily_game_reward`
- `complete_backpack_game`
- `complete_game_and_award_points`
- `complete_map_hunt_game`
- `consume_game_hint`
- `create_friendship_after_accept`
- `current_gorizont_wallet_type`
- `gorizont_developer_reply_notification`
- `gorizont_developer_request_notification`
- `gorizont_friend_request_notification`
- `gorizont_notification_enabled`
- `gorizont_notify`
- `record_achievement_event`
- `rls_auto_enable`
- `submit_stereogram_answer`

Нужно перенести не только их названия, но и точные бизнес-правила, проверки прав, идемпотентность и транзакционные границы.

## 4. Обнаруженные триггеры
- BEFORE INSERT participants → `apply_registration_access_mode`.
- AFTER INSERT friend_requests → уведомление о заявке.
- AFTER UPDATE friend_requests.status → создание дружбы при принятии и уведомление об изменении статуса.
- AFTER INSERT developer_requests → уведомление.
- AFTER INSERT developer_request_replies → уведомление.
- AFTER INSERT notifications → вызов `send-web-push`.

Эти сценарии следует реализовать как явные серверные операции / фоновые задачи Yandex Cloud, сохраняя атомарность бизнес-изменения и запись события. Push-доставка должна быть повторяемой и не блокировать создание самой записи уведомления.

## 5. RLS / доступ
В public обнаружены политики на чтение собственных профилей, достижений, прогресса, событий, результатов игр, транзакций, заказов, друзей, заявок, уведомлений и подписок. Есть ограничения на изменение собственного аватара, отметку уведомлений прочитанными, управление собственными настройками уведомлений и push-подписками, а также отдельные административные политики для запросов восстановления пароля.

При переходе на YDB RLS не переносится буквально: все проверки должны быть реализованы в серверном слое на основании проверенной сессии и актуальных ролей из БД. Нельзя доверять participant_id, actor_id, role или wallet_type, пришедшим от браузера.

## 6. Режимы доступа сайта
В SQL зафиксированы режимы:
- `open_all`
- `winter_test`
- `closed_profile`

Правила затрагивают регистрацию, назначение access_role, доступ к играм и административные исключения. Их следует собрать в единый серверный policy-модуль, чтобы режим сайта одинаково применялся к страницам и API.

## 7. Игровая экономика: уже подтверждённые правила
- Карта сокровищ: ровно 8 корректных предметов `map_01`…`map_08`, 20 горизонтиков за первое прохождение в московский календарный день; повтор в тот же день не даёт повторную награду.
- Рюкзак: ровно 16 корректных предметов `good_01`…`good_16`.
- Ежедневные игры используют отдельные допустимые slug и score-правила; их полную таблицу правил нужно перенести в отдельную спецификацию.
- Подсказки имеют отдельную историю использования, стоимость, номер подсказки и idempotency key.
- Существуют как минимум regular и winter_test кошельки; точное правило выбора кошелька нужно сверить по всем SQL-функциям и текущим режимам.

## 8. Состояние миграционных прототипов и тестов
В ветке уже существуют прототипы авторизации, сессий, rate limit и экономики, а также YDB schema/workflows. Они остаются кандидатами для повторного использования после аудита; их нельзя считать готовой production-системой до проверки API Gateway, Cloud Functions, секретов, cookie flow, интеграции фронтенда и полного набора тестов.

По commit `0efbf3575a308db5b9d283ce0240047f598721b5` workflow `Integration test YDB economy transactions` завершился success. Все шаги, включая интеграцию на синтетических fixtures в изолированной YDB, завершены успешно. Отдельный workflow `Test YDB economy prototype` также завершился success. Это не подтверждает подключение игр или frontend к YDB.

## 9. Выявленные вопросы / риски для дальнейшей проверки
1. Полностью извлечь и сверить правила всех SQL-функций, включая кошельки, подсказки, ежедневные награды, достижения и режим доступа.
2. Проверить все действия внутри `gorizont-social-achievements` и сопоставить их с UI.
3. Проверить все frontend-вызовы Supabase, включая прямые запросы к таблицам, Auth, Storage, Realtime и Edge Functions.
4. Проверить Storage buckets, политики Storage и места, где хранятся аватары / игровые ресурсы / вложения.
5. Проверить конфигурацию push и webhook: в определении старого DB-триггера обнаружена чувствительная конфигурация авторизации в HTTP-заголовке. Значение намеренно не записано в аудит. До окончательного отключения Supabase нужно спланировать безопасную ротацию этого секрета.
6. Проверить согласованность административных операций: ручное начисление, штраф, модерация никнейма и смена роли должны быть атомарными и иметь корректный журнал.
7. Проверить правила восстановления пароля, сроки действия временного пароля и разграничение admin / creator.
8. Проверить магазин: наличие/отсутствие действующих бизнес-процессов заказа, списания, подтверждения и выдачи товара.
9. Проверить публикации Realtime и все внешние интеграции.

## 10. Следующий этап
Составить матрицу «экран/функция → текущий JS → Edge Function / SQL / таблица → новая Cloud Function/API → тест». После завершения матрицы уточнить целевую схему YDB и план реализации по вертикальным срезам: auth/profile, access control, economy/games, social/achievements, admin, notifications/push, shop/developer requests, storage/assets.


## 11. Frontend: подтверждённые точки связи с Supabase
Аудит выполнен по файлам миграционной ветки на commit `efdb66871fccd2797ed99ae234cb562048c3e097`. Это анализ кода, не сетевой runtime-тест всех страниц.

### Клиентские модули
- `auth-ui.js`: создаёт основной Supabase client; использует Auth session lifecycle; напрямую читает `point_transactions`, `achievements`, `achievement_progress`, `participant_achievements`; обновляет `participants.avatar_config`; вызывает Edge Function `gorizont-social-achievements`; вызывает динамические Edge Functions через общий helper; после регистрации/входа устанавливает Supabase access/refresh session и затем повторно читает профиль из `participants`.
- `site-access-guard.js`: читает Supabase Auth session и вызывает `site-access-status`; реагирует на `onAuthStateChange`.
- `notifications.js`: напрямую читает/обновляет `notifications`; читает/обновляет `notification_preferences`; создаёт/удаляет `push_subscriptions`; читает `staff_profiles` для определения admin UI; подписывается на Supabase Realtime INSERT в `notifications`.
- `developer-requests.js`: использует Auth session и Edge Function `developer-requests`.
- `achievement-tracker.js`: отправляет события в `gorizont-social-achievements`.
- `backpack.js`: использует Auth session и Edge Function `complete-game`.
- `map-hunt-rewards.js`: использует Auth session и Edge Function `complete-map-hunt`.
- `daily-game-rewards.js`, `find-difference.js`, `memory-game.js`, `maze.html`: используют Auth session и Edge Function `complete-daily-game`.
- `find-difference.js`: дополнительно вызывает Edge Function `use-game-hint`.
- `stereograms.html`: напрямую вызывает SQL RPC `submit_stereogram_answer` и читает `stereogram_answers`.
- `admin.html`: использует Supabase Auth для административной сессии; вызывает admin Edge Functions; напрямую читает/обновляет `notification_preferences` и `password_reset_requests`.

### Прямые обращения к таблицам из браузера
Подтверждённые таблицы:
- Профиль и аватар: `participants`.
- Экономика: `point_transactions`.
- Достижения: `achievements`, `achievement_progress`, `participant_achievements`.
- Уведомления и push: `notifications`, `notification_preferences`, `push_subscriptions`.
- Права персонала для UI: `staff_profiles`.
- Восстановление пароля в админке: `password_reset_requests`.
- Прогресс стереограмм: `stereogram_answers`.

Это важный объём работ: эти вызовы нельзя просто оставить после перехода на YDB. Их нужно заменить на методы нового API, где сервер определяет пользователя по сессии и сам ограничивает доступ к записям. Клиент не должен передавать доверенные `participant_id`, `user_id`, `role` или `wallet_type`.

### Текущие сетевые API-контракты
Фронтенд вызывает следующие Edge Function routes:
- `site-access-status`
- `gorizont-social-achievements`
- `developer-requests`
- `complete-game`
- `complete-map-hunt`
- `complete-daily-game`
- `use-game-hint`
- административные функции, вызываемые через общий helper `call(name, payload)`.

При переписывании следует сохранить совместимые request/response semantics там, где это возможно, чтобы минимизировать изменения игрового UI. Однако формат авторизации будет заменён на собственные сессии Yandex API; нельзя продолжать принимать Supabase access tokens после cutover.

### Auth/session coupling
Сейчас `auth-ui.js` после успешного ответа register/login вызывает `supabase.auth.setSession`, затем запрашивает профиль через PostgREST. Другие скрипты самостоятельно вызывают `supabase.auth.getSession()`, `refreshSession()` и `onAuthStateChange()`. Для новой системы нужен единый frontend auth client/adapter с эквивалентными методами: получить текущего пользователя, восстановить сессию, обновить сессию, выйти, уведомить UI об изменении состояния. Хранение токенов и CSRF-защиту следует оставить серверно-контролируемыми; HttpOnly cookies не должны читаться JavaScript. Нужно отдельно согласовать замену всех прямых чтений session access_token на cookie-based запросы.

### Realtime replacement
`notifications.js` подписывается на Postgres Changes для новых уведомлений текущего пользователя. YDB сама по себе не предоставляет тот же Supabase Realtime API. Нужен отдельный канал обновлений — например, server-sent events или WebSocket через поддерживаемую инфраструктуру — либо безопасный polling. Выбор зависит от стоимости, поддержки Yandex Cloud и требований к оперативности; пока решение не принято.

### Вложения обращений и push
В админском интерфейсе обращения могут содержать `attachment_url`, который открывается напрямую. Нужна проверка источника и текущего способа загрузки вложений: Storage bucket, политика доступа, сроки хранения и доступ к приватным файлам.
Push в браузере использует Service Worker `sw.js`, VAPID public key и сохранённые subscription keys. Эти функции должны сохраниться; endpoint и ключи подписок должны быть доступны только серверу, а отправка push должна быть повторяемой.

## 12. Матрица frontend → новая система (первый проход)
| Frontend | Текущая зависимость | Целевой серверный контракт |
|---|---|---|
| auth-ui.js | Auth + participants + transactions + achievements + social Edge Function | `/auth/*`, `/profile/me`, `/economy/transactions`, `/achievements/*`, `/social/*` |
| site-access-guard.js | Auth + site-access-status | `/auth/me` + `/site/access` |
| backpack.js | Auth + complete-game | `/games/backpack/complete` |
| map-hunt-rewards.js | Auth + complete-map-hunt | `/games/map-hunt/complete` |
| daily-game-rewards.js / find-difference.js / memory-game.js / maze.html | Auth + complete-daily-game | `/games/daily/complete` |
| find-difference.js | Auth + use-game-hint | `/games/hints/use` |
| achievement-tracker.js | Auth + social achievement events | `/achievements/events` |
| notifications.js | Auth + notifications/preferences/push + Realtime | `/notifications/*`, `/push/subscriptions`, SSE/WebSocket/polling |
| developer-requests.js | Auth + developer-requests | `/support/requests/*` |
| admin.html | Auth + admin Edge Functions + direct reset/preference tables | `/admin/*`, `/admin/password-resets/*`, `/admin/preferences` |
| stereograms.html | Auth + RPC + direct progress table | `/games/stereograms/answer`, `/games/stereograms/progress` |

## 13. Открытые вопросы frontend-аудита
1. Пройти все действия в `auth-ui.js` и перечислить точные social action names / request fields / response shapes; сопоставить их с Edge Function implementation.
2. Проверить полный список admin helper вызовов и payloads, включая роли, ручные начисления/штрафы, доступ сайта и историю транзакций.
3. Проверить все оставшиеся HTML/JS-файлы, включая страницы профиля, магазина, альбомов и контентные блоки, на Supabase URL, REST/Auth/Storage/Realtime.
4. Установить фактическое использование Storage: где загружаются аватары, вложения обращений и другие файлы; проверить bucket policies и public/private режимы.
5. Проверить все HTML script tags и динамически подгружаемые модули, чтобы не пропустить код, не найденный простым поиском по основным файлам.
6. Проверить Service Worker lifecycle, push payload contract и повторную регистрацию subscriptions после смены API/domain.
7. Подготовить единый frontend adapter, чтобы убрать дублирующиеся клиенты и зависимости от Supabase SDK централизованно, после завершения инвентаризации.


## 14. Дополнительная проверка HTML, Storage и Realtime
### HTML / динамические модули
Проверены HTML-страницы `index.html`, `admin.html`, `album.html`, `backpack.html`, `bear-runner-preview.html`, `character/index.html`, `find-difference.html`, `legends-new.html`, `maze.html`, `memory-game.html`, `stereograms.html`.
- На главной странице подключаются auth-ui, map-hunt-rewards, achievement-tracker, site-access-guard, developer-requests, notifications и другие визуальные модули.
- `character/index.html` содержит собственный inline Supabase client, читает/обновляет `participants`, сохраняет аватар в Storage bucket `participant-avatars` и получает public URL. Этот отдельный клиент нужно заменить общим frontend API adapter.
- На `stereograms.html` подтверждены прямые RPC/table обращения (см. выше).
- В проверенных контентных страницах album / bear-runner-preview / legends-new прямых Supabase вызовов не найдено.
- Это статический анализ известных HTML/JS файлов; дополнительно требуется проверить загружаемые через Tilda блоки, внешние скрипты и runtime network trace.

### Supabase Storage
Подтверждён bucket:
- ID/name: `participant-avatars`
- Public: `true`
- Limit: 2 MiB
- Allowed MIME: `image/webp`

В `character/index.html` аватар загружается в `participant-avatars` по пути с папкой пользователя, после чего используется public URL. Storage policies для authenticated разрешают select/insert/update/delete только если первая папка объекта равна `auth.uid()`. При переносе нужно сохранить ownership path и ограничения записи. Поскольку bucket public, публичная выдача по URL может быть доступна без пользовательской сессии; это следует осознанно сохранить или изменить после проверки требований приватности. Нельзя случайно сделать все будущие пользовательские файлы публичными по умолчанию.

### Realtime
В публикации `supabase_realtime` обнаружена таблица `public.notifications`. Подтверждённый frontend listener использует INSERT filter по user_id. Для Yandex реализации требуется scoped delivery: пользователь должен получать только собственные события. Возможные реализации: polling как наиболее простой/дешёвый старт; SSE/WebSocket — если будет подтверждена необходимость почти мгновенного обновления.

### Важные замечания для миграции
- Нельзя оставить `SUPABASE_URL`, Supabase SDK и старые `/functions/v1/*` маршруты в production bundle после cutover.
- Публичный Supabase publishable key сам по себе не является серверным секретом, но он не должен оставаться маркером того, что клиент продолжает ходить в старую базу.
- Нужно отдельно перенести файлы аватаров из Storage в Yandex Object Storage и проверить, что сохранённые `avatar_url` обновлены или совместимо перенаправляются. Сначала провести инвентаризацию и dry-run; не менять исходные объекты.
- После смены домена cookie/session и push subscription могут потребовать повторного входа и повторной подписки. UUID и парольные хеши при этом должны сохраняться, если формат хеширования и алгоритм входа совместимы.


## 15. Повторная live-проверка Storage и подготовка Yandex Object Storage
Дата проверки: 2026-12-20. Проверка Supabase выполнялась только SELECT-запросами; содержимое файлов не скачивалось.

### Фактическое состояние Supabase Storage

В `storage.buckets` подтверждён один bucket аватаров:
- name / id: `participant-avatars`;
- `public = true`;
- `file_size_limit = 2,097,152` bytes (2 MiB);
- `allowed_mime_types = [image/webp]`;
- на момент проверки в bucket находилось 4 объекта.

В `pg_policies` для `storage.objects` подтверждены четыре политики, каждая только для роли `authenticated`:
- `participant_avatars_insert_own`: INSERT разрешён только при bucket_id = `participant-avatars` и первой папке object key = `auth.uid()`;
- `participant_avatars_update_own`: UPDATE разрешён только для собственной папки; новое значение также обязано оставаться в собственной папке;
- `participant_avatars_delete_own`: DELETE разрешён только для собственной папки;
- `participant_avatars_select_own`: authenticated SELECT ограничен собственной папкой.

Bucket публичный, поэтому публичная выдача известных URL для чтения сохраняется отдельно от owner-only правил записи. Реальные object keys и содержимое файлов не читались.

### Уже подготовленный Yandex код

В `auth-prototype/avatar-storage.js` после обновления от 2026-12-20:
- принимает только WebP с проверкой RIFF/WEBP signature;
- ограничивает файл 2 MiB;
- использует постоянный ключ `participant-avatars/{authenticated YDB user UUID}/avatar.webp`;
- каждая новая фотография записывается через PUT в тот же объект и заменяет предыдущую;
- передаёт краткоживущий IAM token из контекста Cloud Function через `Authorization: Bearer`;
- задаёт системные метаданные `Cache-Control: no-cache, max-age=0, must-revalidate`, чтобы браузеры перепроверяли содержимое постоянного URL;
- не содержит Object Storage DELETE и не требует удаления старых файлов.

Официальная документация Yandex подтверждает IAM-token authentication для S3 API, PUT Object и сохранение Cache-Control как системных метаданных объекта. Бакет `gorizont-avatars` создан; runtime service account создан и пока имеет `storage.editor` на уровне бакета. Live-загрузка ещё не тестировалась: функция не создана/не подключена, файлы не загружались.

### Проверка доступа GitHub CI к Object Storage

В workflow `.github/workflows/audit-yandex-iam-readonly.yml` добавлен read-only шаг инвентаризации bucket metadata. Первоначальный run `50632875922` не имел прав на чтение Object Storage. После назначения `storage.configViewer` выполнен повторный запуск (attempt 2) того же run; он завершился `success`. Аудит подтвердил binding роли и успешное чтение bucket inventory.

Роль `storage.configViewer` назначена существующему CI service account `ci-cd-github` на уровне каталога `b1g8avehg39rlmpjh9gb`. По официальному справочнику Yandex она разрешает просматривать список бакетов и список объектов/метаданные без чтения содержимого объектов, а также настройки доступа/ACL/policy. Не выдавать CI роли `storage.viewer`, `storage.uploader`, `storage.editor` или `storage.admin` для read-only инвентаризации. При этом на этом же CI account остаются `ydb.editor` и `functions.admin`; он не является изолированной read-only audit identity.

### Созданный Yandex bucket

Фактическое имя: `gorizont-avatars`; resource ID, сообщённый Yandex Assistant: `e3ehe5n8qa11a0ka795j`. Перед созданием глобальная проверка имени вернула `NOT_FOUND`; создание прошло успешно.

Фактически заданные параметры:
- folder: `b1g8avehg39rlmpjh9gb`;
- storage class: STANDARD;
- max_size: 1 GiB = 1,073,741,824 bytes;
- public object read: enabled, because the legacy avatar bucket is public;
- public object listing: disabled;
- public bucket configuration read: disabled;
- versioning: disabled unless a concrete recovery need is established;
- file content: WebP only, max 2 MiB, enforced by API before PUT;
- no KMS key, CDN, NAT, always-on VM or paid secret service added.

Бакет создан через уже авторизованную учётную запись в Yandex Assistant. Для этого не выдавались роли `storage.editor` или `storage.admin` сервисному аккаунту CI. Не расширять права CI ради операций с бакетом.

### Runtime identity and Object Storage permissions (created; code now no longer needs DELETE)

Dedicated service account:
- name: gorizont-avatar-runtime;
- ID: aje56djkuam467nvcdjs;
- folder: b1g8avehg39rlmpjh9gb;
- status: ACTIVE;
- created: 2026-12-20 14:34 UTC;
- no direct roles on folder or cloud according to Yandex Assistant;
- no static access keys or API keys created.

Direct bucket IAM binding at the latest verified state:
- bucket: gorizont-avatars;
- resource ID: e3ehe5n8qa11a0ka795j;
- role: storage.editor;
- subject: serviceAccount aje56djkuam467nvcdjs;
- IAM access binding was used, not ACL.

Independent read-only verification of the current editor binding:
- GitHub Actions run 50638467347 (#5), job 156252957227, result success;
- workflow called Object Storage REST Bucket.ListAccessBindings API on the exact bucket resource ID;
- exactly one direct bucket binding for this subject was returned: storage.editor;
- no folder-level binding exists for this runtime service account; existing ci-cd-github folder roles remained unchanged.

Role comparison:
- storage.editor permits object upload, overwrite, read/list and deletion, bucket creation/deletion, and several configuration changes. Even when scoped to one bucket, the role can delete that bucket.
- storage.uploader permits uploading and overwriting objects but not deleting objects or configuring buckets. It includes storage.viewer capabilities, including viewing object lists and reading object contents. It is not write-only, but it removes the ability to delete the bucket or stored avatars.

The code no longer uses DELETE, so storage.uploader is now sufficient for the implemented avatar upload flow. The next administrative operation is to replace the existing storage.editor binding with storage.uploader on this same bucket, preserving all other subjects/bindings. Do not add a second role or apply it at folder/cloud level. Do not connect the account to a Cloud Function until the role replacement is independently verified.

Bucket-policy note:
- The S3 actions reference lists s3:DeleteObject, while the bucket-policy setup guide describes s3:GetObject, s3:PutObject and * as supported/example Action values. No bucket policy has been applied; the code no longer depends on DELETE, so do not experiment with it for this step.

No real avatars or test files have been uploaded. Supabase remains production source of truth.


## 16. Исторический снимок IAM / Object Storage до создания бакета
Дата: 2026-12-20. Источник: GitHub Actions run 50632875922, attempt 2, job 156238193605. Все команды в этом workflow были read-only. Этот снимок отражает состояние ДО создания `gorizont-avatars`; актуальное состояние приведено в разделе 17.

### Проверенные IAM bindings
На каталоге `b1g8avehg39rlmpjh9gb` CI service account `ci-cd-github` (`aje4mdjrgljil3vqn3p0`) имеет четыре роли:
- `storage.configViewer` — добавлена отдельной операцией ADD;
- `ydb.editor` — существующая;
- `resource-manager.auditor` — существующая;
- `functions.admin` — существующая.

Другие роли не добавлялись. Роль `storage.configViewer` позволяет видеть список бакетов, object names/metadata, ACL и bucket policy, но не позволяет читать содержимое объектов. Следует помнить, что сам CI account всё ещё имеет `ydb.editor` и `functions.admin`, поэтому это не отдельный low-privilege audit account. Разделять CI/deploy и read-only audit identities можно только отдельным согласованным решением.

### Результаты inventory
- YDB: `gorizont-test`, статус `RUNNING`.
- Cloud Functions: список пуст.
- Object Storage: `yc storage bucket list --format json` вернул пустой список `[]` для каталога `b1g8avehg39rlmpjh9gb`.
- `gorizont-avatars` в этом каталоге не найден.
- Bucket details не запрашивались, потому что целевой бакет отсутствует.
- Список бакетов в одном каталоге не доказывает глобальную доступность имени: имена Object Storage уникальны глобально; окончательно доступность имени покажет создание. Не менять имя в коде до результата этой проверки.

Сервисный account list из CLI вернул пустой список, а `yc iam service-account get` не нашёл ID. Эти диагностические команды не отменяют подтверждённые folder role bindings и успешный OIDC token exchange; это отдельная особенность видимости карточки аккаунта.

### Проверка роли storage.configViewer
Официальная документация Yandex указывает, что роль разрешает видеть бакеты, object list/metadata и конфигурацию/права, но не содержимое объектов. Это соответствует задаче инвентаризации. Важно, что role assignment сделан на folder level и распространяется на вложенные бакеты этого каталога.

### План создания bucket (выполнен позже; см. раздел 17)
Требуемые параметры:
- bucket name: `gorizont-avatars` (проверить global name availability во время create);
- folder: `b1g8avehg39rlmpjh9gb`;
- `default_storage_class = STANDARD`;
- `max_size = 1,073,741,824` bytes (1 GiB);
- anonymous read objects: `true`;
- anonymous list objects: `false`;
- anonymous read bucket config: `false`;
- versioning: `VERSIONING_DISABLED`;
- no custom KMS key, CDN, NAT, VM, paid secrets service;
- no data objects or real avatars uploaded at creation time.

Public object read intentionally preserves the legacy public-avatar model. This means anyone who knows an avatar URL may read that object; public listing remains disabled. Yandex documents these flags as independent access settings. Do not enable public list or public config read.

Bucket creation requires at least `storage.editor`; Yandex documentation also states that `storage.editor` does not permit creating public buckets. Use the already-authorized human/owner identity in the Yandex Cloud console/Assistant if it has sufficient permissions. Do not grant `storage.editor` or `storage.admin` to CI just to create this bucket. If the current human identity lacks the required permission to create a public-read bucket, stop and report the exact missing role; do not broaden service-account permissions.

На момент этого исторического снимка runtime service account ещё не создавался. Бакет впоследствии был создан; runtime identity и per-bucket object permissions остаются отдельным следующим этапом.


## 17. Создание bucket и повторная read-only проверка

Дата: 2026-12-20. Создание выполнено Yandex Assistant в 14:05 UTC; повторный аудит GitHub Actions завершился успешно.

### Фактическое состояние bucket

Yandex Assistant сообщил:
- name: `gorizont-avatars`;
- resource ID: `e3ehe5n8qa11a0ka795j`;
- folder: `b1g8avehg39rlmpjh9gb` (`default`);
- `max_size = 1,073,741,824` bytes (1 GiB);
- `default_storage_class = STANDARD`;
- anonymous access: `read=true`, `list=false`, `config_read=false`;
- versioning: `VERSIONING_DISABLED`;
- ACL: `grants=[]`;
- bucket policy: отсутствует (`null`);
- encryption: отсутствует (`null`), пользовательский KMS-ключ не создавался;
- CORS, lifecycle и tags пустые; website settings не заданы; Object Lock выключен.

Проверка глобального имени до создания вернула `NOT_FOUND`; создание прошло успешно без переименования. Это подтвердило глобальную доступность имени в момент создания.

Бакет создан пустым по результату операции: реальные аватары и тестовые файлы не загружались. Повторный GitHub аудит проверял конфигурацию бакета, но не перечислял его объекты; факт отсутствия загруженных объектов относится к отчёту Yandex Assistant.

### Повторная проверка GitHub Actions

Read-only workflow: `.github/workflows/audit-yandex-iam-readonly.yml`.

- run: `50635224565` (#4);
- commit: `34350aeaf1872ca81338a9895d847a2b0fa63671`;
- job: `156242837586`;
- итог: `success`;
- проверка конфигурации: `PASS: bucket settings match the approved configuration.`

Команда `yc storage bucket get gorizont-avatars --full` независимо подтвердила:
- имя, folder ID, max_size и STANDARD;
- anonymous flags: read true / list false / config_read false;
- versioning disabled;
- пустую конфигурацию ACL (CLI вернул `acl: {}`, без grants);
- `policy = null`;
- `encryption = null`.

Поле `id` в ответе CLI было `null` / не выведено, поэтому resource ID `e3ehe5n8qa11a0ka795j` фиксируется по результату Yandex Assistant, а не как независимо подтверждённый CLI-полем ID.

### Контроль остальных ресурсов и ролей

На folder `b1g8avehg39rlmpjh9gb` подтверждены четыре роли CI service account `ci-cd-github` (`aje4mdjrgljil3vqn3p0`):
- `storage.configViewer`;
- `ydb.editor`;
- `resource-manager.auditor`;
- `functions.admin`.

Другие роли не добавлялись. В частности, `storage.editor` и `storage.admin` CI не выдавались. YDB `gorizont-test` имеет статус `RUNNING`; список Cloud Functions пуст. Диагностический `service-account list/get` по-прежнему не показывает карточку CI account, но folder bindings и OIDC token exchange успешны; это не отменяет проверенные bindings.

Сам workflow выполнял только read-only команды и не менял IAM, YDB, Object Storage, Cloud Functions или Supabase.

### Следующий шаг (состояние обновлено в разделе 18)

Bucket создан и независимо проверен. Runtime service account создан и его bucket IAM binding независимо проверен в разделе 18. До выбора безопасной модели прав и обновления кода не подключать учётную запись к Cloud Functions и не проводить live upload. Supabase остаётся production-источником истины.


## 18. Runtime service account и bucket IAM binding

Дата: 2026-12-20. Источник создания: результат Yandex Assistant; независимая проверка текущей привязки: GitHub Actions run 50638467347 (#5), job 156252957227.

### Созданная учётная запись

- name: gorizont-avatar-runtime;
- service account ID: aje56djkuam467nvcdjs;
- folder: b1g8avehg39rlmpjh9gb;
- description: Runtime service account for Horizont avatar uploads to Object Storage;
- status: ACTIVE;
- created: 2026-12-20 14:34 UTC.

По отчёту Yandex Assistant у аккаунта нет прямых ролей на folder или cloud. Статические ключи, API-ключи и секреты не создавались.

### IAM binding бакета

Изначально Yandex Assistant назначил storage.editor на ресурс bucket ID e3ehe5n8qa11a0ka795j (gorizont-avatars) через IAM access bindings, не через ACL. После изменения кода эта роль была заменена на storage.uploader; текущая привязка приведена в разделе 20.

Историческая независимая проверка первоначального storage.editor зафиксирована в run #5. Актуальная read-only проверка финальной storage.uploader выполнена в GitHub Actions run #7 (50640693936), job 156260010406: Object Storage REST API Bucket.ListAccessBindings на точном bucket resource ID вернул ровно одну прямую привязку storage.uploader для service account aje56djkuam467nvcdjs; nextPageToken пустой; storage.editor отсутствует.

В folder bindings runtime service account отсутствует. Существующие четыре folder roles ci-cd-github остались прежними. YDB gorizont-test находится в статусе RUNNING; Cloud Functions пока отсутствуют.

### Изменение кода после назначения роли

Роль storage.editor временно была назначена на этапе настройки runtime identity. Затем обработчик аватара переделан так, что удаление объекта больше не требуется:
- постоянный object key: participant-avatars/{userId}/avatar.webp;
- новый PUT заменяет содержимое этого же объекта;
- Cache-Control: no-cache, max-age=0, must-revalidate предотвращает показ устаревшего содержимого из браузерного кэша;
- Object Storage DELETE вызовы удалены из аватарного пути.

Поэтому теперь storage.uploader достаточно для этого конкретного кода. Эта роль не позволяет удалить объект или бакет и не позволяет менять конфигурацию бакета, но включает storage.viewer: список объектов и чтение их содержимого. Роль storage.editor заменена на storage.uploader на уровне только этого бакета; финальная привязка независимо проверена в GitHub Actions audit run #7.

### Текущий статус

- bucket created and verified;
- runtime service account created;
- bucket-level storage.uploader binding independently verified by read-only audit run #7 (50640693936), job 156260010406; storage.editor is absent;
- avatar upload code now uses a stable per-user object key and has no DELETE call;
- auth workflow run #200 (50639683034), job 156256848343: 98/98 tests passed;
- no runtime service account attached to Cloud Function;
- no live or test avatar objects uploaded;
- no Cloud Function / API Gateway created;
- YDB and Supabase unchanged by this code-only change.


## 19. Изменение схемы загрузки аватаров на постоянный ключ без DELETE

Дата: 2026-12-20. Ветка: feat/yandex-serverless-migration. Последний коммит с изменениями кода тестов: d855c2e41a0d134b1a6bfa743ad50495070c1b3c.

### Изменения в коде

Файлы:
- auth-prototype/avatar-storage.js;
- auth-prototype/avatar-storage.test.js;
- auth-prototype/http-handler.js;
- auth-prototype/http-handler.test.js.

Реализовано:
1. Для каждого участника используется один постоянный ключ: participant-avatars/{userId}/avatar.webp.
2. Повторный PUT перезаписывает один объект вместо создания нового UUID-файла.
3. Функция deleteOwnAvatarFromObjectStorage удалена, обработчик больше не отправляет DELETE.
4. После успешного PUT обновляется participants.avatar_url тем же постоянным публичным URL.
5. Если профиль раньше ссылался на другой URL (например, прежний storage URL), обработчик просто переключает запись профиля на новый Yandex URL; прежний объект не удаляется автоматически.
6. PUT отправляет Content-Type image/webp и Cache-Control: no-cache, max-age=0, must-revalidate. Yandex Object Storage сохраняет Cache-Control как системные метаданные и возвращает его при чтении объекта, что заставляет браузер перепроверять один и тот же URL после обновления.
7. Ограничения WebP signature и 2 MiB сохранены.

### Проверка

GitHub Actions workflow: Test YDB auth prototype, run #200, ID 50639683034; job ID 156256848343; итог success. В полном пакете тестов:
- 98 passed;
- 0 failed;
- отдельно проверяется постоянство object key;
- два последовательных запроса используют одинаковый URL и оба вызывают только PUT;
- Cache-Control header отправляется при каждом upload;
- handler не вызывает DELETE и привязывает URL к UUID из аутентифицированной сессии.

Это unit/integration test с имитацией S3 fetch; реальная загрузка в Yandex bucket ещё не выполнялась. Cloud Function не создана и не подключена, YDB и Supabase не менялись.

### Оставшиеся шаги

1. Выполнено: storage.editor заменена на storage.uploader на уровне только бакета.
2. Выполнено: GitHub Actions audit run #7 подтвердил ровно одну прямую привязку storage.uploader и отсутствие storage.editor.
3. Следующее: отдельно назначить runtime service account минимально необходимые права на тестовую YDB database gorizont-test; не выдавать роли на каталог или облако.
4. Затем развернуть тестовую Cloud Function на gorizont-test и проверить реальный PUT/overwrite на синтетическом WebP объекте.
5. Проверить публичное чтение аватара и обновление avatar_url в тестовом профиле. Production Supabase остаётся действующим до полного cutover; реальные аватары пока не переносить.


### Контроль IAM после изменения audit workflow

GitHub Actions audit run #6, ID 50639810039, job 156257228112, завершился success. Полный `Bucket.ListAccessBindings` снова вернул ровно одну прямую binding `storage.editor` для `gorizont-avatar-runtime` на бакете `gorizont-avatars`; в workflow специально выведено warning, что роль всё ещё позволяет удалить бакет. Никаких изменений ресурсов workflow не делал. Проверка уже умеет принимать `storage.editor` или `storage.uploader`, но ожидаемый конечный результат следующего шага — `storage.uploader`.


## 20. Замена storage.editor на storage.uploader и независимая проверка

Дата: 2026-12-20.

### Результат операции Yandex Assistant

- service account: gorizont-avatar-runtime (aje56djkuam467nvcdjs);
- bucket: gorizont-avatars (e3ehe5n8qa11a0ka795j);
- IAM operation: e3eepj0kf6nic9lild93;
- changes: ADD storage.uploader and REMOVE storage.editor;
- final full binding list reported by Yandex Assistant: exactly one binding for this service account, storage.uploader; nextPageToken empty;
- no other bucket access bindings existed, and no catalog/cloud roles were added for the runtime account.

### Independent GitHub read-only audit

- workflow run #7: 50640693936;
- job: 156260010406;
- trigger commit: bb0b08787983c8d59c77287f21d8f3035ca80d05;
- conclusion: success;
- bucket metadata check passed;
- Bucket.ListAccessBindings returned exactly one direct binding:
  - roleId: storage.uploader;
  - subject id: aje56djkuam467nvcdjs;
  - subject type: serviceAccount;
  - nextPageToken: null.
- the audit explicitly requires storage.uploader and will fail for storage.editor, an extra binding, or an unexpected role;
- folder access bindings remained the four existing ci-cd-github roles (storage.configViewer, ydb.editor, resource-manager.auditor, functions.admin);
- YDB gorizont-test remained RUNNING;
- Cloud Functions list remained empty.

### Bucket configuration / no collateral changes

Repeated read-only bucket metadata check confirmed:
- anonymous read=true, list=false, config_read=false;
- ACL grants empty;
- bucket policy null;
- versioning VERSIONING_DISABLED;
- class STANDARD;
- max_size 1,073,741,824 bytes;
- encryption null.

No static keys, API keys, or secrets were created. No files were uploaded. No Cloud Functions or API Gateway were created. YDB and Supabase were not modified by the IAM role replacement. Production continues to use Supabase.

### Current state and next safe stage

The runtime identity now has the selected upload/overwrite role on one bucket only. Avatar code uses a stable key and does not issue DELETE. This pair of choices is consistent.

Next, grant this service account the minimum required YDB permission scoped to database gorizont-test only. Inspect supported database-level access bindings first; do not grant ydb.editor on the whole folder unless a database-scoped mechanism is unavailable and that broader scope is separately reviewed. After that, deploy an isolated test Cloud Function and test PUT/overwrite using a synthetic file only.


## 21. YDB gorizont-test direct access bindings: read-only inventory

Дата: 2026-12-20. Источник: GitHub Actions audit run #8, ID 50641851625, job 156263586741; commit a8e69cef630c1dc6a5fe17b8acf27b53e8358658.

### Результаты

- YDB database: gorizont-test.
- Database ID: etnofu6o1378vhl61amp.
- Folder: b1g8avehg39rlmpjh9gb.
- Status: RUNNING.
- Command: yc ydb database list-access-bindings --id etnofu6o1378vhl61amp --format json.
- Result: [] (no direct database-level IAM access bindings).
- Inherited folder bindings still include ydb.editor for ci-cd-github (aje4mdjrgljil3vqn3p0) only; this is a pre-existing CI role, unchanged.
- gorizont-avatar-runtime (aje56djkuam467nvcdjs) has no direct database binding and no folder-level YDB role.
- Cloud Functions list remains empty.
- The same audit reconfirmed bucket config and exactly one bucket-level storage.uploader binding for gorizont-avatar-runtime.

### Security interpretation

The runtime identity currently cannot connect to gorizont-test through any direct database role or inherited folder YDB role. This is intentional at this stage. No YDB access was opened accidentally.

Yandex documentation allows IAM roles to be assigned directly to an individual YDB database. However, ydb.editor includes much more than data reads/writes: it manages schema objects and backups and can create/run/stop/modify/delete databases. Avoid assigning folder-level ydb.editor to the runtime identity.

### Next design task

Inspect actual YDB ACL / schema permissions and the auth/social/support/notifications/economy repositories. Evaluate a narrower combination:
- database-scoped ydb.auditor (connection and metadata visibility);
- explicit YDB ACL rights for the runtime IAM SID only on the tables it must read/update/insert/delete;
- no schema DDL, backup management, database create/drop, or access administration.

YDB documents row-level permissions such as ydb.granular.select_row, ydb.granular.update_row and ydb.granular.erase_row; the exact set and inheritance must be validated against gorizont-test's current ACLs. The Yandex IAM service-account SID format uses the @as authentication domain; verify the exact SID in a safe read-only identity check before issuing any GRANT.

This is still design-only. Do not assign ydb.auditor/ydb.viewer/ydb.editor, do not run GRANT/REVOKE/ALTER GROUP, and do not deploy Cloud Functions until the required table map and exact permissions are confirmed.


## 22. Проверка runtime IAM и подтверждение запрета чтения данных

Дата: 2026-12-20. Источники: результаты ручной проверки YDB CLI под временными IAM-токенами service accounts и отчёт Yandex Assistant о переносе database binding.

### Итоговые IAM-привязки

Тестовая база: `gorizont-test`, ID `etnofu6o1378vhl61amp`.

После операции Yandex Assistant:
- `gorizont-api-runtime` (`ajepu2gibl0v08v4kvjs`) — прямая database binding `ydb.auditor`.
- `gorizont-avatar-runtime` (`aje56djkuam467nvcdjs`) — прямой YDB binding отсутствует.
- Операция удаления старой binding: `etn1cdi9g783vlkgjvv6`.
- `gorizont-avatar-runtime` сохранил единственную прямую binding `storage.uploader` на bucket `gorizont-avatars`.
- Folder roles `ci-cd-github` не менялись; в частности, `ydb.editor` остаётся назначенной на весь folder. Это отдельный риск и отдельная задача, не решённая этим этапом.

### Проверка YDB CLI

- YDB CLI 2.36.0 и Yandex Cloud CLI 1.55.0 установлены на Windows.
- Для получения токенов использовался `yc iam create-token --impersonate-service-account-id ...`.
- Для avatar SA до удаления его database binding `discovery whoami` вернул SID `aje56djkuam467nvcdjs@as`.
- Под этой identity команда `scheme ls` показала системный каталог `.sys` и 41 таблицу непосредственно в корне базы.
- `scheme permissions list .` показала владельца корня `aje1v506u80hu5hh7b0e@as`; собственный список `accounts` и `participants` пуст (`Permissions: none`), владельцем обеих таблиц является `ci-cd-github` (`aje4mdjrgljil3vqn3p0@as`). Права на таблицы наследуются от родительского объекта; список Effective permissions сам по себе не является списком прав конкретного runtime SID.
- При запросе `SELECT * FROM accounts LIMIT 0` под avatar SA YDB вернула только метаданные/названия столбцов, без строк. Этот запрос не считается доказательством чтения или запрета чтения данных.
- Настоящий тест чтения `SELECT COUNT(*) AS row_count FROM accounts` под avatar SA завершился `AccessDenied` (code 2028) / `Query invalidated` (code 2019). Это подтверждает, что в тот момент avatar SA не мог читать строки таблицы `accounts`.
- Важно: после переноса database binding на `gorizont-api-runtime` отдельный отрицательный тест `SELECT COUNT(*)` под новой API identity ещё не выполнен. Его необходимо повторить до назначения любых прав на строки.
- Предупреждение Windows CLI `Couldn't save config to file (Error 183)` не мешало выполнению команд и не изменяло YDB; это локальная проблема сохранения конфигурации CLI.

### Фактическая инвентаризация таблиц

В корне YDB CLI показал 41 таблицу:
`accounts`, `achievement_event_keys`, `achievement_events`, `achievement_progress`, `achievements`, `activity_log`, `auth_identity_keys`, `auth_rate_limits`, `auth_sessions`, `camp_sessions`, `daily_reward_claims`, `developer_request_replies`, `developer_requests`, `enrollments`, `friend_requests`, `game_daily_rewards`, `game_hint_sessions`, `game_hint_uses`, `game_results`, `game_weekly_rewards`, `games`, `hint_attempt_state`, `nickname_blocklist`, `nickname_moderation_log`, `notification_preferences`, `notifications`, `operation_idempotency`, `orders`, `participant_achievements`, `participant_friends`, `participants`, `password_reset_requests`, `point_transactions`, `products`, `push_delivery_attempts`, `push_delivery_outbox`, `push_subscriptions`, `site_access_settings`, `staff_profiles`, `stereogram_answers`, `weekly_reward_claims`.

### Текущий вывод

- `ydb.auditor` — это только соединение и метаданные; она не даёт запросы на чтение и запись строк. Официальное описание ролей: https://yandex.cloud/ru/docs/ydb/security/
- `gorizont-api-runtime` пока является только DB metadata identity; полномочия для работы приложения ещё не назначены.
- `gorizont-avatar-runtime` разделён от YDB и сохраняет только Object Storage binding.
- Нельзя назначать `ydb.viewer` или `ydb.editor` всему приложению без обоснования: это откроет чтение/запись шире минимально необходимого.
- До изменения ACL нужно проверить API SA отрицательным тестом данных и подготовить route-to-repository-to-table matrix.


## 23. Создание отдельного Auth service account и первичное разделение кода

Дата: 2026-12-20.

### Новый Auth service account

Создан Yandex Assistant:
- name: `gorizont-auth-runtime`;
- ID: `ajemq3g7s6634k97a231`;
- folder: `b1g8avehg39rlmpjh9gb`;
- status: ACTIVE;
- description: Runtime service account for Horizont authentication, password and session operations;
- create operation: `ajeoggkbo9nbfdeu9jo7`.

Проверено:
- дубликатов до создания не было;
- folder roles отсутствуют;
- прямой database binding на `gorizont-test` отсутствует;
- API keys: пустой список;
- S3 access keys: пустой список;
- при создании не генерировались static/API keys/secrets;
- `gorizont-api-runtime`, `gorizont-avatar-runtime`, `ci-cd-github`, YDB, Object Storage, Cloud Functions, API Gateway и Supabase не менялись.

### Кодовое разделение (первый этап)

На ветке `feat/yandex-serverless-migration` добавлены:
- `auth-prototype/index.js` — dedicated Auth Cloud Function entrypoint. Инициализирует только `createYdbAuthRepository`; бизнес repositories больше не создаются.
- `auth-prototype/api-index.js` — dedicated general App API Cloud Function entrypoint. Инициализирует `createYdbAppSessionRepository` и business repositories.
- `auth-prototype/ydb-app-session-repository.js` — ограниченный repository для проверки сессий, статуса participant/staff, собственного профиля, avatar config и API rate limit. В нём отсутствуют методы работы с `accounts`, password hash, `auth_identity_keys`, созданием/ротацией/отзывом сессий и временными паролями.
- `auth-prototype/http-handler.js` — добавлены фиксированные allowlists `AUTH_ROUTE_ALLOWLIST` и `APP_ROUTE_ALLOWLIST`; handler отклоняет неразрешённые пути до выполнения бизнес-логики.
- тесты: `index.test.js`, `api-index.test.js`, `ydb-app-session-repository.test.js`, а также allowlist-тест в `http-handler.test.js`.

### Маршруты

Auth Function allowlist:
- `/auth/register`;
- `/auth/login`;
- `/auth/refresh`;
- `/auth/logout`;
- `/auth/change-password`;
- `/auth/change-temporary-password`;
- `/auth/admin/reset-password`.

App API allowlist включает профиль (кроме загрузки аватара), economy, games, site access, admin, support, notifications и social routes, кроме nickname mutation.

Пока намеренно исключены из App API:
- `/profile/me/avatar` — прямую загрузку в Object Storage нужно заменить на внутренний IAM-authenticated вызов отдельной Avatar Storage Function, запускаемой под `gorizont-avatar-runtime`;
- `/social/nickname` — текущая реализация удаляет/добавляет `auth_identity_keys`; её надо перенести в Auth Function или оформить отдельный проверенный internal call, прежде чем давать API доступ к identity map.

### Оставшиеся архитектурные риски

- App API получает read-only доступ к `auth_sessions` для проверки cookie session и access/refresh token hashes, а также читает `participants`/`staff_profiles` для проверки активного статуса. Token hashes не возвращаются браузеру и не должны логироваться. Это ограничивает доступ к password hashes, но всё ещё оставляет App API доступ к session metadata; альтернативу в виде отдельного Auth introspection endpoint / подписанного краткоживущего утверждения надо оценить до финальной выдачи ACL.
- `auth_rate_limits` остаётся общей таблицей для двух функций; обе функции требуют её SELECT/UPSERT. Позже можно разделить buckets/tables, если будет полезно.
- Схема развёртывания ещё не выполнена: Cloud Functions и API Gateway не созданы.
- Этот код — изолированный prototype на миграционной ветке, не production deployment; маршруты не переключены во frontend и Supabase остаётся действующим production backend.

### Временная матрица минимальных прав (проект, не применена)

Auth Function:
- `accounts`: SELECT, INSERT, UPDATE;
- `auth_identity_keys`: SELECT, INSERT;
- `auth_sessions`: SELECT, INSERT, UPDATE;
- `auth_rate_limits`: SELECT, UPSERT;
- `participants`: SELECT, INSERT, UPDATE;
- `staff_profiles`: SELECT;
- `nickname_blocklist`: SELECT.

App API Function:
- `auth_sessions`: SELECT;
- `auth_rate_limits`: SELECT, UPSERT;
- `participants`: SELECT, UPDATE;
- `staff_profiles`: SELECT;
- плюс SQL-операции из economy, support, notifications и social repositories, перечисленные в `RUNTIME_BOUNDARIES_AND_ACCESS_MATRIX.md`.

Не добавлять пока `auth_identity_keys` в App API и не выдавать ему доступ к `accounts`.

### CI

После изменения allowlist и entrypoints:
- workflow `Test YDB auth prototype`, run #207, ID `50668613054`, commit `8fef54aa2535c56585a68d5b23c1bfaf50965789`: success.
- workflow run #208, ID `50668656315`, commit `00d657444c1384e25ec04f5a99ab2057c6dcab5b`: добавлен отдельный тест ограниченного App session repository; результат ожидается/будет записан после завершения run.

Ни IAM права новому Auth service account, ни table ACL, ни Cloud Functions пока не назначались/не создавались.
