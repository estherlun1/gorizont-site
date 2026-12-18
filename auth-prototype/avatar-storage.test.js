import test from "node:test";
import assert from "node:assert/strict";
import { createAvatarObjectKey, parseWebpUpload, uploadAvatarToObjectStorage, MAX_AVATAR_BYTES } from "./avatar-storage.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
function webp(size = 16) {
  const bytes = Buffer.alloc(size);
  bytes.write("RIFF", 0, "ascii");
  bytes.write("WEBP", 8, "ascii");
  return bytes;
}
function event(bytes, type = "image/webp") {
  return {
    headers: { "content-type": type },
    isBase64Encoded: true,
    body: bytes.toString("base64"),
  };
}

test("accepts only WebP uploads up to 2 MiB", () => {
  assert.equal(parseWebpUpload(event(webp())).length, 16);
  assert.throws(() => parseWebpUpload(event(webp(), "image/png")), { statusCode: 400 });
  assert.throws(() => parseWebpUpload(event(Buffer.from("not webp"))), { statusCode: 400 });
  assert.throws(() => parseWebpUpload(event(webp(MAX_AVATAR_BYTES + 1))), { statusCode: 400 });
});

test("creates object keys scoped to the authenticated participant UUID", () => {
  assert.match(createAvatarObjectKey(USER_ID), new RegExp("^participant-avatars/" + USER_ID + "/"));
  assert.throws(() => createAvatarObjectKey("../other-user"), { statusCode: 500 });
});

test("uploads bytes using the Cloud Function IAM token, never a browser-provided URL", async () => {
  let request;
  const result = await uploadAvatarToObjectStorage({
    event: event(webp()),
    context: { token: "test-iam-token" },
    userId: USER_ID,
    bucket: "gorizont-avatars",
    publicBaseUrl: "https://storage.yandexcloud.net/gorizont-avatars",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200 };
    },
  });
  assert.equal(request.options.method, "PUT");
  assert.equal(request.options.headers.Authorization, "Bearer test-iam-token");
  assert.equal(request.options.headers["Content-Type"], "image/webp");
  assert.match(result.object_key, new RegExp("^participant-avatars/" + USER_ID + "/"));
  assert.equal(result.size_bytes, 16);
});

test("fails closed when the storage identity or public URL is missing", async () => {
  await assert.rejects(uploadAvatarToObjectStorage({
    event: event(webp()), context: {}, userId: USER_ID,
    bucket: "gorizont-avatars", publicBaseUrl: "https://storage.yandexcloud.net/gorizont-avatars",
  }), { statusCode: 503 });
});

test("does not delete another participant's avatar", async () => {
  let called = false;
  const result = await (await import("./avatar-storage.js")).deleteOwnAvatarFromObjectStorage({
    avatarUrl: "https://storage.yandexcloud.net/gorizont-avatars/participant-avatars/00000000-0000-4000-8000-000000000099/00000000-0000-4000-8000-000000000002.webp",
    userId: USER_ID,
    context: { token: "iam-token" },
    bucket: "gorizont-avatars",
    publicBaseUrl: "https://storage.yandexcloud.net/gorizont-avatars",
    fetchImpl: async () => { called = true; return { ok: true, status: 204 }; },
  });
  assert.equal(result, false);
  assert.equal(called, false);
});
