const DAILY_REWARD_RULES = Object.freeze({
  backpack: { validate: score => score === 16, points: 20 },
  map_hunt: { validate: score => score === 8, points: 20 },
  character_builder: { validate: score => score === 1, points: 10 },
  find_difference_1: { validate: score => score === 7, points: 25 },
  find_difference_2: { validate: score => score === 7, points: 25 },
  find_difference_3: { validate: score => score === 7, points: 25 },
  find_difference_4: { validate: score => score === 7, points: 25 },
  memory_easy: { validate: score => score >= 0 && score <= 5, points: 65 },
  memory_medium: { validate: score => score >= 0 && score <= 8, points: 75 },
  memory_hard: { validate: score => score >= 0 && score <= 10, points: 85 },
  maze: { validate: score => score >= 0 && score <= 10, points: score => 85 + score * 6 },
});

export function getDailyReward(gameSlug, score) {
  if (!Number.isInteger(score)) {
    throw new TypeError("score must be an integer");
  }
  const rule = DAILY_REWARD_RULES[gameSlug];
  if (!rule || !rule.validate(score)) {
    const error = new Error("Invalid game result");
    error.code = "INVALID_GAME_RESULT";
    throw error;
  }
  return typeof rule.points === "function" ? rule.points(score) : rule.points;
}

export function getMoscowCalendarDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError("Invalid date");
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

export function getHintCost(hintNumber) {
  if (!Number.isInteger(hintNumber) || hintNumber < 1) {
    throw new TypeError("hintNumber must be a positive integer");
  }
  if (hintNumber <= 2) return 0;
  if (hintNumber <= 5) return 5;
  return 10;
}

export function calculateWalletBalance(transactions, walletType) {
  if (!Array.isArray(transactions)) throw new TypeError("transactions must be an array");
  return transactions.reduce((balance, transaction) => {
    if (transaction.wallet_type !== walletType) return balance;
    const amount = Number(transaction.amount);
    if (!Number.isSafeInteger(amount)) throw new TypeError("transaction amount must be a safe integer");
    return balance + amount;
  }, 0);
}

export function validatePenalty(amount, availableBalance) {
  if (!Number.isInteger(amount) || amount < 1 || amount > 1000) {
    return { valid: false, reason: "INVALID_AMOUNT" };
  }
  if (!Number.isSafeInteger(availableBalance) || availableBalance < amount) {
    return { valid: false, reason: "INSUFFICIENT_FUNDS" };
  }
  return { valid: true, balanceAfter: availableBalance - amount };
}

export function getAchievementLevel(progress, thresholds) {
  if (!Number.isInteger(progress) || progress < 0 || !Array.isArray(thresholds) ||
      thresholds.some((n, i) => !Number.isInteger(n) || n < 1 || (i > 0 && n <= thresholds[i - 1]))) {
    throw new TypeError("Invalid achievement progress or thresholds");
  }
  let level = 0;
  for (const threshold of thresholds) {
    if (progress < threshold) break;
    level += 1;
  }
  return level;
}

export function validateIdempotencyKey(key) {
  return typeof key === "string" && key.trim().length >= 8 && key.length <= 128;
}


export function resolveWalletType(accessMode) {
  return accessMode === "winter_test" ? "winter_test" : "regular";
}

export function assertParticipantGameAccess(accessMode, accessRole, isPrivilegedStaff) {
  if (isPrivilegedStaff) return;
  if (accessMode === "closed_profile") {
    const error = new Error("Games are unavailable while the site is closed");
    error.code = "SITE_CLOSED";
    throw error;
  }
  if (accessMode === "winter_test" && accessRole !== "winter_test") {
    const error = new Error("Winter test access is required");
    error.code = "WINTER_TEST_ACCESS_REQUIRED";
    throw error;
  }
}


const GAME_ITEM_SETS = Object.freeze({
  backpack: Object.freeze(Array.from({ length: 16 }, (_, index) => `good_${String(index + 1).padStart(2, "0")}`)),
  map_hunt: Object.freeze(Array.from({ length: 8 }, (_, index) => `map_${String(index + 1).padStart(2, "0")}`)),
});

export function validateGameCompletionItems(gameSlug, itemIds) {
  const expected = GAME_ITEM_SETS[gameSlug];
  if (!expected) return true;
  if (!Array.isArray(itemIds) || itemIds.length !== expected.length ||
      itemIds.some(item => typeof item !== "string")) {
    const error = new Error("Invalid game completion items");
    error.code = "INVALID_GAME_ITEMS";
    throw error;
  }
  const received = [...new Set(itemIds)].sort();
  if (received.length !== expected.length ||
      received.some((item, index) => item !== [...expected].sort()[index])) {
    const error = new Error("Invalid game completion items");
    error.code = "INVALID_GAME_ITEMS";
    throw error;
  }
  return true;
}
