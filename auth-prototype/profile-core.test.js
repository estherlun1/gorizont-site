import test from "node:test";
import assert from "node:assert/strict";
import { buildOwnProfilePatch, validateAvatarConfig } from "./profile-core.js";

const valid = {
  version: 2, character: "bear", top: 2, topKind: "tshirts",
  bottom: 3, bottomKind: "pants", shoes: 1,
  personality: { primary: "curious", secondary: "dreamy" },
  personality_changed_at: "2026-12-18T12:00:00.000Z",
};

test("accepts and allowlists the existing character builder v2 payload", () => {
  const result = validateAvatarConfig({ ...valid, admin: true, balance: 999 });
  assert.deepEqual(result, valid);
  assert.equal(result.admin, undefined);
});

test("rejects unsupported version, invalid item indices and invalid personality", () => {
  assert.throws(() => validateAvatarConfig({ ...valid, version: 1 }), { statusCode: 400 });
  assert.throws(() => validateAvatarConfig({ ...valid, shoes: 24 }), { statusCode: 400 });
  assert.throws(() => validateAvatarConfig({ ...valid, personality: { primary: "curious", secondary: "curious" } }), { statusCode: 400 });
});

test("enforces dress consistency and payload size", () => {
  assert.throws(() => validateAvatarConfig({ ...valid, topKind: "dresses", bottom: 2 }), { statusCode: 400 });
  assert.throws(() => validateAvatarConfig({ ...valid, extra: "x".repeat(5000) }), { statusCode: 400 });
});

test("profile patch cannot change identity, role, balance or avatar URL", () => {
  assert.deepEqual(buildOwnProfilePatch({ avatar_config: valid }), { avatar_config: valid });
  for (const body of [
    { nickname: "new-name" }, { access_role: "admin" }, { balance: 100 },
    { avatar_url: "https://attacker.example/avatar.webp" },
    { avatar_config: valid, access_role: "admin" },
  ]) assert.throws(() => buildOwnProfilePatch(body), { statusCode: 400 });
});

test("accepts a saved character with no clothing selected", () => {
  const result = validateAvatarConfig({
    version: 2, character: "bear", top: null, topKind: null,
    bottom: null, bottomKind: null, shoes: null,
    personality: { primary: "curious", secondary: "dreamy" },
  });
  assert.equal(result.top, null);
  assert.equal(result.topKind, null);
});
