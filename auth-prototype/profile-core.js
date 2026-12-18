const ALLOWED_TOP_KINDS = new Set(["tshirts", "hoodies", "dresses"]);
const ALLOWED_BOTTOM_KINDS = new Set(["pants", "skirts", "dress"]);
const MAX_CONFIG_BYTES = 4096;

function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

export function validateAvatarConfig(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw badRequest("Некорректные настройки персонажа.");
  }
  const encoded = JSON.stringify(input);
  if (Buffer.byteLength(encoded, "utf8") > MAX_CONFIG_BYTES) {
    throw badRequest("Настройки персонажа слишком большие.");
  }
  if (input.version !== 2) throw badRequest("Неподдерживаемая версия персонажа.");
  if (typeof input.character !== "string" || !/^[a-z0-9_-]{1,40}$/i.test(input.character)) {
    throw badRequest("Некорректный персонаж.");
  }
  if ((input.topKind !== null && !ALLOWED_TOP_KINDS.has(input.topKind)) ||
      (input.bottomKind !== null && !ALLOWED_BOTTOM_KINDS.has(input.bottomKind))) {
    throw badRequest("Некорректный комплект одежды.");
  }
  const integerIn = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
  if ((input.top === null) !== (input.topKind === null) ||
      (input.top !== null && !integerIn(input.top, 0, input.topKind === "dresses" ? 3 : input.topKind === "tshirts" ? 52 : 29))) {
    throw badRequest("Некорректный верх одежды.");
  }
  if ((input.bottom === null && input.bottomKind !== null && input.bottomKind !== "dress") ||
      (input.bottom !== null && (input.bottomKind === null || !integerIn(input.bottom, 0, input.bottomKind === "skirts" ? 19 : 29)))) {
    throw badRequest("Некорректный низ одежды.");
  }
  if (input.shoes !== null && !integerIn(input.shoes, 0, 23)) {
    throw badRequest("Некорректная обувь.");
  }
  if (input.topKind === "dresses" && (input.bottom !== null || input.bottomKind !== "dress")) {
    throw badRequest("Для платья нельзя выбрать отдельный низ.");
  }
  if (input.bottomKind === "dress" && input.topKind !== "dresses") {
    throw badRequest("Некорректный комплект одежды.");
  }
  if (input.personality !== undefined) {
    const p = input.personality;
    if (!p || typeof p !== "object" || Array.isArray(p) ||
        typeof p.primary !== "string" || typeof p.secondary !== "string" ||
        p.primary === p.secondary ||
        !/^[a-z_]{2,32}$/.test(p.primary) || !/^[a-z_]{2,32}$/.test(p.secondary)) {
      throw badRequest("Некорректные черты характера.");
    }
  }
  if (input.personality_changed_at !== undefined &&
      input.personality_changed_at !== null &&
      (typeof input.personality_changed_at !== "string" ||
       !Number.isFinite(Date.parse(input.personality_changed_at)))) {
    throw badRequest("Некорректная дата изменения характера.");
  }
  // Persist only fields used by the existing character builder.
  return {
    version: 2,
    character: input.character,
    top: input.top,
    topKind: input.topKind,
    bottom: input.bottom,
    bottomKind: input.bottomKind,
    shoes: input.shoes,
    ...(input.personality ? { personality: {
      primary: input.personality.primary,
      secondary: input.personality.secondary,
    } } : {}),
    ...(input.personality_changed_at !== undefined
      ? { personality_changed_at: input.personality_changed_at } : {}),
  };
}

export function buildOwnProfilePatch(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).length !== 1 || !Object.hasOwn(body, "avatar_config")) {
    throw badRequest("Можно изменить только настройки персонажа.");
  }
  return { avatar_config: validateAvatarConfig(body.avatar_config) };
}
