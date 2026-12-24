import test from "node:test";
import assert from "node:assert/strict";
import { createYdbAppSessionRepository } from "./ydb-app-session-repository.js";

test("App session repository has no password, account, identity-key or session-write methods", () => {
  const sql = async () => { throw new Error("SQL should not run in this surface test"); };
  sql.begin = async () => { throw new Error("transaction should not run in this surface test"); };

  const repository = createYdbAppSessionRepository(sql);

  assert.equal(typeof repository.findSessionByTokenHash, "function");
  assert.equal(typeof repository.findParticipantById, "function");
  assert.equal(typeof repository.findStaffProfileById, "function");
  assert.equal(typeof repository.consumeRateLimit, "function");
  assert.equal(typeof repository.getAuthenticatedProfile, "function");
  assert.equal(typeof repository.getOwnProfile, "function");
  assert.equal(typeof repository.updateOwnAvatarConfig, "function");
  assert.equal(typeof repository.updateOwnAvatarUrl, "function");

  for (const forbiddenMethod of [
    "findAccountByUsername",
    "findAccountById",
    "createParticipantAccount",
    "updatePassword",
    "setTemporaryPassword",
    "consumeTemporaryPasswordAndUpdatePassword",
    "createSessionPair",
    "rotateRefreshSession",
    "revokeSessionFamily",
    "findParticipantByUsername",
    "findParticipantByNormalizedNickname",
  ]) {
    assert.equal(repository[forbiddenMethod], undefined, forbiddenMethod);
  }
});


test("avatar URL validation accepts the configured gorizont-test object prefix", async () => {
  const seen = [];
  const sql = async (strings, ...values) => {
    seen.push({ query: strings.join(" "), values });
    return [[]];
  };
  sql.begin = async (_options, callback) => callback(sql);
  const repository = createYdbAppSessionRepository(sql);
  const avatarUrl = "https://storage.yandexcloud.net/gorizont-avatars/gorizont-test/participant-avatars/" +
    "00000000-0000-4000-8000-000000000001/avatar.webp";
  await repository.updateOwnAvatarUrl("00000000-0000-4000-8000-000000000001", avatarUrl);
  assert.ok(seen.some(item => item.values.includes(avatarUrl)));
  await assert.rejects(
    repository.updateOwnAvatarUrl("00000000-0000-4000-8000-000000000001",
      "https://evil.example/gorizont-avatars/gorizont-test/participant-avatars/00000000-0000-4000-8000-000000000001/avatar.webp"),
    /Некорректный адрес аватара/,
  );
});
