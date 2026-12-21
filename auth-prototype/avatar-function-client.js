const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_AVATAR_BODY_BYTES = Math.ceil((2 * 1024 * 1024) * 4 / 3) + 4096;

function serviceError(message, statusCode = 503) {
  return Object.assign(new Error(message), { statusCode });
}

/**
 * Calls the private Avatar Function using the App runtime identity.
 * The App API has already authenticated the browser session and verified CSRF;
 * the only user ID forwarded is the one resolved by that session.
 */
export function createAvatarFunctionClient({
  functionId,
  fetchImpl = globalThis.fetch,
} = {}) {
  return async function uploadOwnAvatar({ event, context, userId }) {
    if (!/^[a-z0-9-]{8,128}$/.test(String(functionId ?? ""))) {
      throw serviceError("Сервис аватаров ещё не настроен.");
    }
    if (!UUID_RE.test(String(userId ?? ""))) {
      throw serviceError("Не удалось определить профиль участника.", 401);
    }
    if (typeof fetchImpl !== "function") {
      throw serviceError("Внутренний сервис аватаров недоступен.");
    }

    const contentType = String(
      event?.headers?.["content-type"] ??
      event?.headers?.["Content-Type"] ?? "",
    ).split(";")[0].trim().toLowerCase();
    if (contentType !== "image/webp") {
      throw serviceError("Аватар должен быть в формате WebP.", 415);
    }
    if (typeof event?.body !== "string" || !event.body ||
        Buffer.byteLength(event.body, "utf8") > MAX_AVATAR_BODY_BYTES) {
      throw serviceError("Размер аватара должен быть не больше 2 МБ.", 413);
    }

    const tokenValue = context?.token ?? context?.access_token;
    const token = typeof tokenValue === "string" ? tokenValue : tokenValue?.access_token;
    if (!token) throw serviceError("Не удалось авторизовать внутренний вызов аватаров.");

    let response;
    try {
      response = await fetchImpl(`https://functions.yandexcloud.net/${functionId}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          user_id: userId,
          body: event.body,
          is_base64_encoded: event.isBase64Encoded === true,
          content_type: contentType,
        }),
        cache: "no-store",
      });
    } catch {
      throw serviceError("Не удалось связаться с хранилищем аватаров.", 502);
    }

    let payload = {};
    try {
      const raw = await response.text();
      payload = raw ? JSON.parse(raw) : {};
      if (typeof payload.body === "string") {
        try { payload = JSON.parse(payload.body); } catch { /* preserve outer payload */ }
      }
    } catch {
      throw serviceError("Хранилище аватаров вернуло некорректный ответ.", 502);
    }

    if (!response.ok || typeof payload.avatar_url !== "string") {
      const status = response.status >= 400 && response.status < 500 ? response.status : 502;
      throw serviceError(payload.message || "Не удалось сохранить аватар.", status);
    }
    return {
      avatar_url: payload.avatar_url,
      size_bytes: Number(payload.size_bytes || 0),
    };
  };
}
