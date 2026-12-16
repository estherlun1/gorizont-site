# Инвентаризация Supabase для переноса в Yandex Cloud

Дата обследования: 16 декабря 2026 года. Выполнялось чтение метаданных действующего проекта `jrvukdqqrmfjbtskrayy`; схема и данные не изменялись.

## Текущее состояние

- PostgreSQL: 30 таблиц в схеме `public`.
- История миграций: 23 migration-записи.
- Развёрнутые Edge Functions: 20.
- Действующие записи на момент обследования: 5 строк в `participants`, 3 в `staff_profiles`, 65 в `point_transactions`, 38 в `game_results`. Эти числа являются снимком и могут изменяться.
- Основной сайт и Supabase остаются рабочей версией. Никакая миграция данных не выполнялась.

## Таблицы

| Область | Таблицы |
|---|---|
| Аккаунты и состав лагеря | `participants`, `staff_profiles`, `camp_sessions`, `enrollments` |
| Игры и результаты | `games`, `game_results`, `game_daily_rewards`, `game_weekly_rewards`, `game_hint_sessions`, `game_hint_uses`, `stereogram_answers` |
| Достижения | `achievements`, `participant_achievements`, `achievement_progress`, `achievement_events` |
| Валюта и магазин | `point_transactions`, `products`, `orders` |
| Социальные функции и модерация | `friend_requests`, `participant_friends`, `nickname_blocklist`, `nickname_moderation_log` |
| Обращения и уведомления | `developer_requests`, `developer_request_replies`, `notification_preferences`, `notifications`, `push_subscriptions`, `password_reset_requests` |
| Системные данные | `activity_log`, `site_access_settings` |

Всего: 30 таблиц.

## Развёрнутые Edge Functions

| Назначение | Функции |
|---|---|
| Регистрация и вход | `register-user`, `login-user`, `change-participant-password`, `request-participant-password-reset`, `admin-reset-participant-password` |
| Игры и награды | `complete-game`, `complete-daily-game`, `complete-map-hunt`, `use-game-hint` |
| Достижения и социальные функции | `gorizont-social-achievements` |
| Администрирование участников и валюты | `admin-list-participants`, `admin-award-points`, `admin-deduct-points`, `admin-list-point-transactions`, `admin-update-participant-role`, `admin-moderate-nickname`, `admin-manage-site-access` |
| Системные функции | `site-access-status`, `developer-requests`, `send-web-push` |

Всего: 20 функций.

## Критические зависимости, которые нельзя потерять

1. **Supabase Auth и внешние ключи.** `participants.id` связан с `auth.users.id`; `staff_profiles.user_id` также ссылается на `auth.users.id`. После ухода от Supabase потребуется собственная модель учётных записей, безопасное хеширование секретов и серверные сессии. Это не просто перенос таблиц.
2. **Идентификаторы участников.** 18 таблиц/связей ссылаются на `participants.id`. При миграции надо сохранить стабильные идентификаторы либо выполнить полное согласованное отображение всех ссылок.
3. **Баланс — журнал операций.** Баланс следует рассчитывать из серверного журнала `point_transactions` либо хранить как проверяемую проекцию, обновляемую атомарно вместе с записью транзакции. Клиент не должен задавать сумму баланса.
4. **Защита от повторной награды.** `game_results.idempotency_key` и таблицы daily/weekly rewards участвуют в ограничении повторных начислений. Их поведение необходимо сохранить в YDB.
5. **Атомарность.** Проверка завершения игры, лимитов, режима доступа и записи транзакции должна выполняться в согласованной транзакции YDB или через надёжный идемпотентный протокол.
6. **Права сотрудников.** Административные полномочия хранятся отдельно в `staff_profiles`; нельзя доверять роли, присланной браузером.
7. **Push и realtime.** Push subscriptions и in-app notifications потребуют отдельной реализации доставки/опроса или serverless trigger. Realtime Supabase нельзя считать автоматически перенесённым.

## Предлагаемая последовательность переноса

1. [Выполнено] Создать тестовую Serverless YDB `gorizont-test` в каталоге `default`, без production-данных. База создана через GitHub Actions; ограничение хранения — 1 ГБ, ограничение потребления — 1 RU/s; выделенная оплачиваемая пропускная способность не задавалась.
2. [Подготовлено] Зафиксировать YQL-схемы и индексы. Первый изолированный слой аккаунтов/профилей подготовлен в `database/ydb/schema/001_core_accounts.yql`; применить его через workflow `Apply YDB core schema` и проверить до добавления следующих таблиц.
3. Реализовать backend-модули: аккаунты/сессии → транзакции горизонтиков → игровые награды → достижения → административные операции.
4. Создать тестовые Cloud Functions и API Gateway.
5. Пройти автоматические тесты на сценариях входа, повторного завершения игры, награды, штрафа, достижения и запрета доступа.
6. Только после этого обсуждать экспорт данных и переключение фронтенда.

## Граница текущего этапа

Тестовая Serverless YDB создана. Первый YQL-файл и ручной workflow для создания трёх core-таблиц подготовлены, но применение ещё не подтверждено. Функции не развёртывались; production-данные не экспортировались и не копировались. Production Supabase и рабочий сайт не изменялись.
