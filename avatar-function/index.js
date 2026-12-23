import { uploadAvatarToObjectStorage } from "../auth-prototype/avatar-storage.js";

const MAX_INTERNAL_JSON_BYTES = 3.5 * 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(statusCode, payload) {
  return {
    statusCode,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      "strict-transport-security": "max-age=31536000",
    },
    body: JSON.stringify(payload),
  };
}

function requestPayload(event) {
  if (String(event?.httpMethod ?? event?.requestContext?.http?.method ?? "POST").toUpperCase() !== "POST") {
    throw Object.assign(new Error("Метод не поддерживается."), { statusCode: 405 });
  }
  if (typeof event?.body !== "string" ||
      Buffer.byteLength(event.body, "utf8") > MAX_INTERNAL_JSON_BYTES) {
    throw Object.assign(new Error("Некорректный внутренний запрос."), { statusCode: 413 });
  }
  let body;
  try { body = JSON.parse(event.body); }
  catch { throw Object.assign(new Error("Некорректный внутренний JSON."), { statusCode: 400 }); }
  if (!body || !UUID_RE.test(String(body.user_id ?? "")) ||
      typeof body.body !== "string" || typeof body.is_base64_encoded !== "boolean" ||
      body.content_type !== "image/webp") {
    throw Object.assign(new Error("Некорректные данные аватара."), { statusCode: 400 });
  }
  return body;
}

export function createAvatarStorageHandler({
  upload = uploadAvatarToObjectStorage,
  env = process.env,
} = {}) {
  return async function avatarStorageHandler(event, context) {
    try {
      const body = requestPayload(event);
      const uploaded = await upload({
        event: {
          body: body.body,
          isBase64Encoded: body.is_base64_encoded,
          headers: { "content-type": body.content_type },
        },
        context,
        userId: body.user_id,
        bucket: env.AVATAR_STORAGE_BUCKET,
        publicBaseUrl: env.AVATAR_PUBLIC_BASE_URL,
        objectPrefix: env.AVATAR_OBJECT_PREFIX ?? "",
      });
      return json(200, {
        success: true,
        avatar_url: uploaded.avatar_url,
        size_bytes: uploaded.size_bytes,
      });
    } catch (error) {
      const status = Number(error?.statusCode);
      const safeStatus = status >= 400 && status < 500 ? status : 500;
      return json(safeStatus, {
        success: false,
        message: safeStatus === 500
          ? "Не удалось сохранить аватар."
          : error.message,
      });
    }
  };
}

export const handler = createAvatarStorageHandler();
