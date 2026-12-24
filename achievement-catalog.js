const makeAchievement = (code, name, description, reward_points, category, icon_path, event, thresholds = [1], rewards = [], hint = null) => ({
  code, name, description, reward_points, category, icon_path, event,
  thresholds, rewards, secret: Boolean(hint), hint,
});

export const ACHIEVEMENT_CATALOG = Object.freeze([
  makeAchievement("backpack_first", "Первый поход", "Собери рюкзак без пропусков впервые.", 5, "Игры", "assets/achievements/first-expedition.png", "backpack_completed"),
  makeAchievement("backpack_repeat", "Собираемся снова", "Заверши игру «Собери рюкзак» 1, 10, 25 и 50 раз.", 15, "Игры", "assets/achievements/pack-again.png", "backpack_completed", [10, 25, 50], [5, 10, 15]),
  makeAchievement("backpack_wrong_item", "А это точно нужно?", "Попробуй положить в рюкзак запрещённый предмет.", 5, "Тайны", "assets/achievements/is-that-needed.png", "backpack_forbidden_attempt", [1], [], "Не всё, что хочется взять, пригодится в лагере."),
  makeAchievement("map_first_item", "Первый след", "Найди первый предмет на карте.", 5, "Исследование", "assets/achievements/first-trace.png", "map_item_found"),
  makeAchievement("map_items", "Кладоискатель", "Найди 50, 150, 300 и 500 предметов на карте.", 15, "Исследование", "assets/achievements/treasure-hunter.png", "map_item_found", [50, 150, 300, 500], [5, 5, 10, 15]),
  makeAchievement("map_complete", "Карта изучена", "Найди все 8 предметов за один заход.", 10, "Исследование", "assets/achievements/map-studied.png", "map_run_completed"),
  makeAchievement("map_tracker", "Следопыт", "Заверши поиск предметов 10, 25 и 50 раз.", 15, "Исследование", "assets/achievements/tracker.png", "map_run_completed", [10, 25, 50], [5, 10, 15]),
  makeAchievement("differences_first", "Внимательный глаз", "Пройди первый уровень «Найди отличия».", 5, "Игры", "assets/achievements/attentive-eye.png", "difference_level_completed"),
  makeAchievement("differences_all", "Ничего не ускользнёт", "Пройди все четыре уровня «Найди отличия».", 10, "Игры", "assets/achievements/nothing-escapes.png", "difference_all_completed", [1, 10, 25, 50], [5, 5, 10, 15]),
  makeAchievement("difference_repeat", "Орлиный взгляд", "Пройди все четыре уровня 10, 25 и 50 раз.", 15, "Игры", "assets/achievements/eagle-eye.png", "difference_all_completed", [10, 25, 50], [5, 10, 15]),
  makeAchievement("memory_first", "Память просыпается", "Заверши первую игру в «Запомни картинку».", 5, "Игры", "assets/achievements/memory-awakens.png", "memory_completed", [1, 10, 25, 50], [5, 5, 10, 15]),
  makeAchievement("memory_perfect", "Память чемпиона", "Ответь правильно на все вопросы за один заход.", 10, "Игры", "assets/achievements/memory-champion.png", "memory_perfect"),
  makeAchievement("memory_training", "Тренировка памяти", "Заверши «Запомни картинку» 10, 25 и 50 раз.", 15, "Игры", "assets/achievements/memory-training.png", "memory_completed", [10, 25, 50], [5, 10, 15]),
  makeAchievement("character_first", "Первый образ", "Заверши создание своего персонажа.", 5, "Творчество", "assets/achievements/first-look.png", "character_completed"),
  makeAchievement("avatar_saved", "На память", "Сохрани своего персонажа в профиле.", 5, "Творчество", "assets/achievements/on-the-record.png", "avatar_saved"),
  makeAchievement("character_random", "На удачу", "Создай образ с помощью случайного подбора.", 5, "Творчество", "assets/achievements/first-look.png", "character_randomized"),
  makeAchievement("letter_from_nowhere", "Письмо из ниоткуда", "Открой письмо, которое появится после знакомства со всеми вожатыми.", 10, "Тайны", "assets/achievements/letter-from-nowhere.png", "letter_opened", [1], [], "Кажется, кто-то оставил тебе послание…"),
  makeAchievement("curiosity_fires", "Любопытство не порок", "Впервые нажми кнопку «Костры» во втором блоке сайта.", 10, "Тайны", "assets/achievements/squirrel-compass-clover.png", "fires_button_clicked", [1], [], "Не всё интересное находится в центре внимания."),
  makeAchievement("maze_first", "Выход найден!", "Найди выход из лабиринта впервые.", 5, "Игры", "assets/achievements/portal-found.png", "maze_won"),
  makeAchievement("maze_portal", "Выход найден!", "Впервые доберись до портала.", 5, "Игры", "assets/achievements/portal-found.png", "maze_won"),
  makeAchievement("maze_stars", "Звёздный час", "Собери все 10 звёзд за одно прохождение.", 10, "Игры", "assets/achievements/star-hour.png", "maze_all_stars"),
  makeAchievement("maze_conqueror", "Покоритель лабиринтов", "Пройди лабиринт 1, 10, 25 и 50 раз.", 15, "Игры", "assets/achievements/maze-conqueror.png", "maze_won", [10, 25, 50], [5, 10, 15]),
  makeAchievement("maze_alchemist", "Зельевар", "Используй все четыре вида зелий за одно прохождение.", 10, "Игры", "assets/achievements/alchemist.png", "maze_all_potions"),
  makeAchievement("maze_teleport", "Прыжок в неизвестность", "Впервые воспользуйся телепортом.", 5, "Игры", "assets/achievements/leap-into-unknown.png", "maze_potion_teleport"),
  makeAchievement("maze_speed", "Быстрее ветра", "Используй зелье скорости 5, 10, 25 и 50 раз.", 15, "Игры", "assets/achievements/speed-of-wind.png", "maze_potion_speed", [5, 10, 25, 50], [5, 5, 10, 15]),
  makeAchievement("maze_no_traps", "Ни царапинки", "Дойди до портала, ни разу не попав в ловушку.", 15, "Игры", "assets/achievements/no-scratch.png", "maze_no_traps"),
  makeAchievement("maze_traps", "Ловушки повсюду", "Попади в ловушки 5, 10, 25 и 50 раз.", 15, "Игры", "assets/achievements/traps-everywhere.png", "maze_trap_triggered", [5, 10, 25, 50], [5, 5, 10, 15]),
  makeAchievement("maze_one_life", "На последнем сердечке", "Заверши лабиринт, сохранив ровно одну жизнь.", 10, "Игры", "assets/achievements/last-heart.png", "maze_one_life"),
  makeAchievement("maze_recovery", "Второе дыхание", "После настоящего поражения пройди следующий лабиринт до конца.", 10, "Тайны", "assets/achievements/second-wind.png", "maze_recovery", [1], [], "Иногда самое важное приключение начинается после неудачи."),
  makeAchievement("maze_stars_total", "Звёздный собиратель", "Собери 50, 150, 300 и 500 звёзд в лабиринте.", 15, "Игры", "assets/achievements/one-star-left.png", "maze_star_collected", [50, 150, 300, 500], [5, 5, 10, 15]),
  makeAchievement("stereograms_master", "Тайна глубины", "Отгадай все четыре стереокартинки. За каждую правильно угаданную картинку начисляется 10 горизонтиков один раз. За все четыре дополнительно открывается достижение.", 10, "Игры", "assets/achievements/stereograms-master.png", "stereograms_all_completed"),
]);

const byCode = new Map(ACHIEVEMENT_CATALOG.map(item => [item.code, item]));

export function normalizeAchievement(raw = {}) {
  const definition = byCode.get(String(raw.code || raw.achievement_code || raw.achievementCode || ""));
  if (!definition) return raw;
  const unlocked = raw.unlocked === true;
  const secret = raw.secret === true || (definition.secret && !unlocked);
  return {
    ...definition,
    ...raw,
    name: secret ? "Секретное достижение" : definition.name,
    description: secret ? (definition.hint || "Здесь скрыта маленькая тайна.") : definition.description,
    icon_path: definition.icon_path,
    reward_points: Number.isFinite(Number(raw.reward_points)) ? Number(raw.reward_points) : definition.reward_points,
    thresholds: Array.isArray(raw.thresholds) && raw.thresholds.length ? raw.thresholds : definition.thresholds,
    rewards: definition.rewards,
    secret,
  };
}

export function normalizeAchievementList(records = []) {
  if (!Array.isArray(records)) return [];
  const codeOf = raw => String(raw?.code || raw?.achievement_code || raw?.achievementCode || "");
  // Older deployed API versions returned the full ordered progress list without
  // the achievement code. Recover by catalog order only for a complete response.
  if (records.length === ACHIEVEMENT_CATALOG.length) {
    // Some older API responses returned a complete ordered list but omitted
    // the code on individual rows. Fill only missing codes by catalog order;
    // never overwrite a real or unexpected code returned by the server.
    return records.map((raw, index) => normalizeAchievement(
      codeOf(raw) ? raw : { ...raw, code: ACHIEVEMENT_CATALOG[index].code }
    ));
  }
  return records.map(normalizeAchievement);
}
