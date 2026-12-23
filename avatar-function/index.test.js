import test from "node:test";
import assert from "node:assert/strict";
import { createAvatarStorageHandler } from "./index.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const bytes = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([4, 0, 0, 0]),
  Buffer.from("WEBP"),
  Buffer.from("VP8 "),
]);
const encoded = bytes.toString("base64");

function invoke(body, options = {}) {
  const calls = [];
  const handler = createAvatarStorageHandler({
    env: {
      AVATAR_STORAGE_BUCKET: "gorizont-avatars",
      AVATAR_PUBLIC_BASE_URL: "https://storage.yandexcloud.net/gorizont-avatars",
      AVATAR_OBJECT_PREFIX: "gorizont-test",
    },
    upload: async input => {
      calls.push(input);
      if (options.fail) throw new Error("secret storage detail must not leak");
      return {
        avatar_url: "https://storage.yandexcloud.net/gorizont-avatars/gorizont-test/participant-avatars/" +
          USER_ID + "/avatar.webp",
        size_bytes: bytes.length,
      };
    },
  });
  return { handler, calls, body };
}

test("Avatar Function accepts internal upload payload and uses its own runtime context", async () => {
  const fixture = invoke({
    user_id: USER_ID,
    body: encoded,
    is_base64_encoded: true,
    content_type: "image/webp",
  });
  const result = await fixture.handler({
    httpMethod: "POST",
    body: JSON.stringify(fixture.body),
  }, { token: { access_token: "avatar-runtime-iam-token" } });

  assert.equal(result.statusCode, 200);
  assert.equal(JSON.parse(result.body).success, true);
  assert.match(JSON.parse(result.body).avatar_url, /\/gorizont-test\/participant-avatars\//);
  assert.equal(result.headers["cache-control"], "no-store");
  assert.equal(result.headers["x-content-type-options"], "nosniff");
  assert.equal(result.headers["x-frame-options"], "DENY");
  assert.equal(result.headers["referrer-policy"], "no-referrer");
  assert.match(result.headers["strict-transport-security"], /^max-age=31536000$/);
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0].userId, USER_ID);
  assert.equal(fixture.calls[0].bucket, "gorizont-avatars");
  assert.equal(fixture.calls[0].objectPrefix, "gorizont-test");
  assert.equal(fixture.calls[0].event.isBase64Encoded, true);
  assert.equal(fixture.calls[0].context.token.access_token, "avatar-runtime-iam-token");
});

test("Avatar Function rejects invalid identity, content type and body before storage", async () => {
  const fixture = invoke({});
  const invalid = [
    { user_id: "not-a-uuid", body: encoded, is_base64_encoded: true, content_type: "image/webp" },
    { user_id: USER_ID, body: encoded, is_base64_encoded: true, content_type: "image/png" },
    { user_id: USER_ID, body: 4, is_base64_encoded: true, content_type: "image/webp" },
  ];
  for (const body of invalid) {
    const result = await fixture.handler({ httpMethod: "POST", body: JSON.stringify(body) }, {});
    assert.ok(result.statusCode >= 400 && result.statusCode < 500);
  }
  assert.equal(fixture.calls.length, 0);
});

test("Avatar Function rejects oversized internal requests and non-POST methods", async () => {
  const fixture = invoke({});
  const oversized = await fixture.handler({
    httpMethod: "POST",
    body: "x".repeat(3.5 * 1024 * 1024 + 1),
  }, {});
  const wrongMethod = await fixture.handler({
    httpMethod: "GET", body: JSON.stringify(fixture.body),
  }, {});
  assert.equal(oversized.statusCode, 413);
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(fixture.calls.length, 0);
});

test("Avatar Function returns a safe 500 without leaking storage implementation details", async () => {
  const fixture = invoke({
    user_id: USER_ID, body: encoded, is_base64_encoded: true, content_type: "image/webp",
  }, { fail: true });
  const result = await fixture.handler({ httpMethod: "POST", body: JSON.stringify(fixture.body) }, {});
  assert.equal(result.statusCode, 500);
  assert.equal(result.body.includes("secret storage detail"), false);
});
