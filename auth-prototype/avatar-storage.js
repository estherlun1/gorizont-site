import { randomUUID } from "node:crypto";

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

function httpError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

export function parseWebpUpload(event) {
  const headers = event?.headers ?? {};
  const contentType = String(
    headers["content-type"] ?? headers["Content-Type"] ?? ""
  ).split(";")[0].trim().toLowerCase();
  if (contentType !== "image/webp") {
    throw httpError("Аватар должен быть в формате WebP.");
  }
  if (typeof event?.body !== "string" || !event.body) {
    throw httpError("Файл аватара не передан.");
  }
  let bytes;
  try {
    bytes = event.isBase64Encoded
      ? Buffer.from(event.body, "base64")
      : Buffer.from(event.body, "binary");
  } catch {
    throw httpError("Не удалось прочитать файл аватара.");
  }
  if (!bytes.length || bytes.length > MAX_AVATAR_BYTES) {
    throw httpError("Размер аватара должен быть не больше 2 МБ.");
  }
  if (
    bytes.length < 12 ||
    bytes.toString("ascii", 0, 4) !== "RIFF" ||
    bytes.toString("ascii", 8, 12) !== "WEBP"
  ) {
    throw httpError("Файл не является корректным WebP.");
  }
  return bytes;
}

export function createAvatarObjectKey(userId) {
  if (typeof userId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    throw httpError("Некорректный идентификатор профиля.", 500);
  }
  return `participant-avatars/${userId}/${randomUUID()}.webp`;
}

export async function uploadAvatarToObjectStorage({
  event, context, userId, bucket, publicBaseUrl, fetchImpl = fetch,
}) {
  const bytes = parseWebpUpload(event);
  if (typeof bucket !== "string" || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw httpError("Хранилище аватаров не настроено.", 503);
  }
  if (typeof publicBaseUrl !== "string" || !/^https:\/\//.test(publicBaseUrl)) {
    throw httpError("Публичный адрес хранилища не настроен.", 503);
  }
  const tokenValue = context?.token ?? context?.access_token;
  const token = typeof tokenValue === "string" ? tokenValue : tokenValue?.access_token;
  if (!token) throw httpError("Не настроена авторизация Object Storage.", 503);

  const key = createAvatarObjectKey(userId);
  const objectUrl = `https://storage.yandexcloud.net/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const result = await fetchImpl(objectUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "image/webp",
      "Content-Length": String(bytes.length),
    },
    body: bytes,
  });
  if (!result.ok) {
    throw httpError("Не удалось сохранить аватар в облачном хранилище.", 502);
  }
  const base = publicBaseUrl.replace(/\/+$/, "");
  return {
    avatar_url: `${base}/${key.split("/").map(encodeURIComponent).join("/")}`,
    object_key: key,
    size_bytes: bytes.length,
  };
}

export async function deleteOwnAvatarFromObjectStorage({
  avatarUrl, userId, context, bucket, publicBaseUrl, fetchImpl = fetch,
}) {
  if (!avatarUrl || typeof avatarUrl !== "string") return false;
  const tokenValue = context?.token ?? context?.access_token;
  const token = typeof tokenValue === "string" ? tokenValue : tokenValue?.access_token;
  if (!token || !bucket || !publicBaseUrl) return false;
  const prefix = publicBaseUrl.replace(/\/+$/, "") + "/participant-avatars/";
  if (!avatarUrl.startsWith(prefix)) return false;
  let key;
  try {
    key = decodeURIComponent(new URL(avatarUrl).pathname.split("/").slice(-3).join("/"));
  } catch { return false; }
  if (!key.startsWith(`participant-avatars/${userId}/`) ||
      !/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/i.test(key.slice("participant-avatars/".length + userId.length + 1))) {
    return false;
  }
  const url = `https://storage.yandexcloud.net/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const result = await fetchImpl(url, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  return result.ok || result.status === 404;
}
