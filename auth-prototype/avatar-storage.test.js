import test from "node:test";
import assert from "node:assert/strict";
import {
  AVATAR_OBJECT_FILENAME,
  createAvatarObjectKey,
  parseWebpUpload,
  uploadAvatarToObjectStorage,
  MAX_AVATAR_BYTES,
} from "./avatar-storage.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";

function webp(size = 16, marker = 0) {
  const bytes = Buffer.alloc(size);
  bytes.write("RIFF", 0, "ascii");
  bytes.write("WEBP", 8, "ascii");
  if (size > 12) bytes[12] = marker;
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

test("creates one stable object key scoped to the authenticated participant UUID", () => {
  const expected = `participant-avatars/${USER_ID}/${AVATAR_OBJECT_FILENAME}`;
  assert.equal(createAvatarObjectKey(USER_ID), expected);
  assert.equal(createAvatarObjectKey(USER_ID), expected);
  assert.throws(() => createAvatarObjectKey("../other-user"), { statusCode: 500 });
});

test("isolates test avatar objects under a validated storage prefix", () => {
  const expected = `gorizont-test/participant-avatars/${USER_ID}/${AVATAR_OBJECT_FILENAME}`;
  assert.equal(createAvatarObjectKey(USER_ID, "gorizont-test"), expected);
  assert.equal(createAvatarObjectKey(USER_ID, "/gorizont-test/"), expected);
  assert.throws(() => createAvatarObjectKey(USER_ID, "../production"), { statusCode: 400 });
  assert.throws(() => createAvatarObjectKey(USER_ID, "gorizont-test/../../production"), { statusCode: 400 });
});

test("replacing an avatar overwrites the same object with PUT and never requires DELETE", async () => {
  const requests = [];
  const common = {
    context: { token: "test-iam-token" },
    userId: USER_ID,
    bucket: "gorizont-avatars",
    publicBaseUrl: "https://storage.yandexcloud.net/gorizont-avatars",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 200 };
    },
  };

  const first = await uploadAvatarToObjectStorage({
    ...common,
    objectPrefix: "gorizont-test",
    event: event(webp(16, 1)),
  });
  const second = await uploadAvatarToObjectStorage({
    ...common,
    objectPrefix: "gorizont-test",
    event: event(webp(16, 2)),
  });

  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(request => request.options.method), ["PUT", "PUT"]);
  assert.equal(requests[0].url, requests[1].url);
  assert.equal(first.object_key, second.object_key);
  assert.equal(first.avatar_url, second.avatar_url);
  assert.equal(
    first.object_key,
    `gorizont-test/participant-avatars/${USER_ID}/${AVATAR_OBJECT_FILENAME}`,
  );
  for (const request of requests) {
    assert.equal(request.options.headers.Authorization, "Bearer test-iam-token");
    assert.equal(request.options.headers["Content-Type"], "image/webp");
    assert.equal(
      request.options.headers["Cache-Control"],
      "no-cache, max-age=0, must-revalidate",
    );
  }
  assert.equal(first.size_bytes, 16);
  assert.equal(second.size_bytes, 16);
});

test("fails closed when the storage identity or public URL is missing", async () => {
  await assert.rejects(uploadAvatarToObjectStorage({
    event: event(webp()),
    context: {},
    userId: USER_ID,
    bucket: "gorizont-avatars",
    publicBaseUrl: "https://storage.yandexcloud.net/gorizont-avatars",
  }), { statusCode: 503 });
});
