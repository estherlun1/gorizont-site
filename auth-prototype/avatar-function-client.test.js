import test from "node:test";
import assert from "node:assert/strict";
import { createAvatarFunctionClient } from "./avatar-function-client.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const FUNCTION_ID = "d4e6avatarfunction123";
const event = {
  body: Buffer.from("RIFF0000WEBPVP8 ").toString("base64"),
  isBase64Encoded: true,
  headers: { "content-type": "image/webp" },
};

function response(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(payload); },
  };
}

test("App avatar client invokes only configured private Avatar Function with App runtime IAM token", async () => {
  const calls = [];
  const upload = createAvatarFunctionClient({
    functionId: FUNCTION_ID,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return response(200, {
        success: true,
        avatar_url: "https://storage.yandexcloud.net/gorizont-avatars/participant-avatars/" + USER_ID + "/avatar.webp",
        size_bytes: 16,
      });
    },
  });
  const result = await upload({
    event,
    context: { token: { access_token: "app-runtime-iam-token" } },
    userId: USER_ID,
  });
  assert.equal(result.size_bytes, 16);
  assert.match(calls[0].url, new RegExp(FUNCTION_ID + "$"));
  assert.equal(calls[0].options.headers.Authorization, "Bearer app-runtime-iam-token");
  assert.equal(calls[0].options.cache, "no-store");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    user_id: USER_ID, body: event.body, is_base64_encoded: true, content_type: "image/webp",
  });
});

test("App avatar client requires an explicit function ID and verified user UUID", async () => {
  const noFunction = createAvatarFunctionClient({ functionId: "" });
  await assert.rejects(noFunction({ event, context: {}, userId: USER_ID }), error => error.statusCode === 503);

  const upload = createAvatarFunctionClient({ functionId: FUNCTION_ID, fetchImpl: async () => response(200, {}) });
  await assert.rejects(upload({ event, context: {}, userId: "not-a-uuid" }), error => error.statusCode === 401);
  await assert.rejects(upload({ event: { ...event, headers: { "content-type": "image/png" } }, context: {}, userId: USER_ID }),
    error => error.statusCode === 415);
});

test("App avatar client fails closed on invocation errors or malformed function responses", async () => {
  const unavailable = createAvatarFunctionClient({
    functionId: FUNCTION_ID,
    fetchImpl: async () => { throw new Error("private function details"); },
  });
  await assert.rejects(unavailable({ event, context: { token: { access_token: "t" } }, userId: USER_ID }),
    error => error.statusCode === 502 && !error.message.includes("private function details"));

  const invalid = createAvatarFunctionClient({
    functionId: FUNCTION_ID, fetchImpl: async () => response(200, { success: true }),
  });
  await assert.rejects(invalid({ event, context: { token: { access_token: "t" } }, userId: USER_ID }),
    error => error.statusCode === 502);
});
