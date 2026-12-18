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
