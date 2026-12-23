export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
export const AVATAR_OBJECT_FILENAME = "avatar.webp";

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

/**
 * Every participant owns one stable avatar object key.
 * Uploading a new avatar overwrites the same object, so the runtime identity
 * does not need permission to delete old objects.
 */
export function createAvatarObjectKey(userId, objectPrefix = "") {
  if (
    typeof userId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)
  ) {
    throw httpError("Некорректный идентификатор профиля.", 500);
  }
  const rawPrefix = typeof objectPrefix === "string" ? objectPrefix.trim() : "";
  const prefix = rawPrefix.split("/").filter(Boolean).join("/");
  const segments = prefix ? prefix.split("/") : [];
  if (segments.some(segment =>
    segment === "." || segment === ".." || !/^[A-Za-z0-9._-]+$/.test(segment)
  )) {
    throw httpError("Некорректный префикс хранилища аватаров.", 500);
  }
  return [...segments, "participant-avatars", userId, AVATAR_OBJECT_FILENAME].join("/");
}

export async function uploadAvatarToObjectStorage({
  event, context, userId, bucket, publicBaseUrl, objectPrefix = "", fetchImpl = fetch,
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

  const key = createAvatarObjectKey(userId, objectPrefix);
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  const objectUrl = `https://storage.yandexcloud.net/${bucket}/${encodedKey}`;
  const result = await fetchImpl(objectUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "image/webp",
      "Content-Length": String(bytes.length),
      // Stable URLs are overwritten in place; force caches to revalidate the avatar.
      "Cache-Control": "no-cache, max-age=0, must-revalidate",
    },
    body: bytes,
  });
  if (!result.ok) {
    throw httpError("Не удалось сохранить аватар в облачном хранилище.", 502);
  }
  const base = publicBaseUrl.replace(/\/+$/, "");
  return {
    avatar_url: `${base}/${encodedKey}`,
    object_key: key,
    size_bytes: bytes.length,
  };
}
