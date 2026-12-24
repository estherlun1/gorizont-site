import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import {
  listParticipantPasswordResetRequests,
  processParticipantPasswordResetRequest,
  requestParticipantPasswordReset,
  createParticipantPasswordResetLink,
  completeParticipantPasswordReset,
  adminUpdateParticipantEmail,
} from "./password-reset-core.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const REQUEST_ID = "00000000-0000-4000-8000-000000000002";
const ADMIN_ID = "00000000-0000-4000-8000-000000000003";
const now = new Date("2026-12-21T12:00:00.000Z");

test("password reset request validates fields but does not reveal whether an account matched", async () => {
  const calls = [];
  const repository = {
    async createPasswordResetRequest(input) {
      calls.push(input);
      return { created: false };
    },
  };
  const result = await requestParticipantPasswordReset({
    username: "Child_01",
    full_name: "  Иван   Иванов ",
    nickname: "Ромашка",
  }, repository, now);

  assert.equal(result.success, true);
  assert.match(result.message, /Если данные совпадают/);
  assert.equal(JSON.stringify(result).includes("created"), false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].username, "child_01");
  assert.equal(calls[0].full_name, "Иван Иванов");
  assert.equal(calls[0].normalized_full_name, "иван иванов");
  assert.equal(calls[0].normalized_nickname, "ромашка");
  assert.equal(calls[0].requested_at.toISOString(), now.toISOString());
});

test("password reset request rejects malformed identity input before touching the repository", async () => {
  let called = false;
  await assert.rejects(
    requestParticipantPasswordReset({
      username: "no spaces",
      full_name: "Иван",
      nickname: "Ник",
    }, { async createPasswordResetRequest() { called = true; } }, now),
    error => error.statusCode === 400,
  );
  assert.equal(called, false);
});

test("admin queue is delegated to the repository and requires an authenticated actor", async () => {
  let actor = null;
  const result = await listParticipantPasswordResetRequests({
    async listPasswordResetRequests(id) {
      actor = id;
      return { success: true, requests: [{ id: REQUEST_ID, status: "new" }] };
    },
  }, ADMIN_ID);
  assert.equal(actor, ADMIN_ID);
  assert.equal(result.requests[0].status, "new");

  await assert.rejects(
    listParticipantPasswordResetRequests({ async listPasswordResetRequests() {} }, ""),
    error => error.statusCode === 401,
  );
});

test("admin can mark a password reset request in progress or reject it", async () => {
  const calls = [];
  const repository = {
    async markPasswordResetRequestInProgress(input) { calls.push(["progress", input]); },
    async rejectPasswordResetRequest(input) { calls.push(["reject", input]); },
  };
  const progress = await processParticipantPasswordResetRequest({
    request_id: REQUEST_ID, action: "mark_in_progress", admin_note: "Проверяем данные",
  }, repository, ADMIN_ID, now);
  const rejected = await processParticipantPasswordResetRequest({
    request_id: REQUEST_ID, action: "reject", admin_note: "Данные не совпали",
  }, repository, ADMIN_ID, now);

  assert.deepEqual(progress, { success: true, status: "in_progress" });
  assert.deepEqual(rejected, { success: true, status: "rejected" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1].admin_id, ADMIN_ID);
  assert.equal(calls[0][1].admin_note, "Проверяем данные");
  assert.equal(calls[1][1].admin_note, "Данные не совпали");
});

test("issuing a temporary password stores only a bcrypt hash and returns the password once", async () => {
  let stored = null;
  const repository = {
    async issuePasswordResetRequest(input) {
      stored = input;
      return { username: "child_01" };
    },
  };
  const result = await processParticipantPasswordResetRequest({
    request_id: REQUEST_ID,
    action: "issue_temporary_password",
  }, repository, ADMIN_ID, now);

  assert.equal(result.success, true);
  assert.equal(result.status, "completed");
  assert.equal(result.username, "child_01");
  assert.ok(result.temporary_password.length >= 20);
  assert.equal(await bcrypt.compare(result.temporary_password, stored.password_hash), true);
  assert.equal(stored.admin_id, ADMIN_ID);
  assert.equal(stored.request_id, REQUEST_ID);
  assert.equal(new Date(stored.expires_at).getTime() - now.getTime(), 24 * 60 * 60 * 1000);
  assert.equal(JSON.stringify(stored).includes(result.temporary_password), false);
});

test("unknown actions, malformed request IDs and oversized admin notes are rejected", async () => {
  const repository = {
    async rejectPasswordResetRequest() {},
    async issuePasswordResetRequest() {},
    async markPasswordResetRequestInProgress() {},
  };
  await assert.rejects(
    processParticipantPasswordResetRequest({ request_id: "bad", action: "reject" }, repository, ADMIN_ID, now),
    error => error.statusCode === 400,
  );
  await assert.rejects(
    processParticipantPasswordResetRequest({ request_id: REQUEST_ID, action: "later" }, repository, ADMIN_ID, now),
    error => error.statusCode === 400,
  );
  await assert.rejects(
    processParticipantPasswordResetRequest({
      request_id: REQUEST_ID, action: "reject", admin_note: "x".repeat(2001),
    }, repository, ADMIN_ID, now),
    error => error.statusCode === 400,
  );
});


test("admin reset link stores only a token hash and returns a one-time raw link token", async () => {
  let stored = null;
  const result = await createParticipantPasswordResetLink({ participant_id: USER_ID }, {
    async createParticipantPasswordResetToken(input) {
      stored = input;
      return { username: "test_kid", email: "parent@example.com" };
    },
  }, ADMIN_ID, now);
  assert.equal(result.success, true);
  assert.equal(result.email, "parent@example.com");
  assert.match(result.reset_token, /^[A-Za-z0-9_-]{40,100}$/);
  assert.equal(stored.token_hash.length, 64);
  assert.notEqual(stored.token_hash, result.reset_token);
  assert.equal(stored.admin_id, ADMIN_ID);
  assert.equal(stored.participant_id, USER_ID);
});

test("password reset link has no time expiry and is consumed only after successful password change", async () => {
  let storedHash = null;
  let updatedHash = null;
  let consumed = false;
  const repository = {
    async createParticipantPasswordResetToken(input) {
      storedHash = input.token_hash;
      return { username: "test_kid", email: "parent@example.com" };
    },
    async consumeParticipantPasswordResetToken(input) {
      if (consumed || input.token_hash !== storedHash) return false;
      consumed = true;
      updatedHash = input.password_hash;
      return true;
    },
  };
  const issued = await createParticipantPasswordResetLink({ participant_id: USER_ID }, repository, ADMIN_ID, now);
  const result = await completeParticipantPasswordReset({
    token: issued.reset_token, new_password: "new-secure-pass-43",
  }, repository, new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000));
  assert.equal(result.success, true);
  assert.equal(await bcrypt.compare("new-secure-pass-43", updatedHash), true);
  await assert.rejects(completeParticipantPasswordReset({
    token: issued.reset_token, new_password: "another-secure-pass-44",
  }, repository, now), error => error.statusCode === 401);
});

test("reset token is not consumed when password validation fails", async () => {
  let called = false;
  await assert.rejects(completeParticipantPasswordReset({
    token: "A".repeat(43), new_password: "short",
  }, { async consumeParticipantPasswordResetToken() { called = true; } }, now),
  error => error.statusCode === 400);
  assert.equal(called, false);
});

test("reset link rejects malformed participant ids and unauthenticated admins", async () => {
  await assert.rejects(createParticipantPasswordResetLink({ participant_id: "bad" }, {}, ADMIN_ID, now),
    error => error.statusCode === 400);
  await assert.rejects(createParticipantPasswordResetLink({ participant_id: USER_ID }, {}, "", now),
    error => error.statusCode === 401);
});


test("administrator can update a participant recovery email without exposing the password", async () => {
  let received = null;
  const result = await adminUpdateParticipantEmail({ participant_id: USER_ID, email: " Parent@Example.com " }, {
    async updateParticipantEmail(input) { received = input; return { success: true, email: input.email }; },
  }, ADMIN_ID);
  assert.equal(result.email, "parent@example.com");
  assert.equal(received.participant_id, USER_ID);
  assert.equal(received.admin_id, ADMIN_ID);
  assert.equal(received.email, "parent@example.com");
});

test("administrator email update rejects malformed email and missing admin identity", async () => {
  await assert.rejects(adminUpdateParticipantEmail({ participant_id: USER_ID, email: "not-an-email" }, {}, ADMIN_ID),
    error => error.statusCode === 400);
  await assert.rejects(adminUpdateParticipantEmail({ participant_id: USER_ID, email: "parent@example.com" }, {}, ""),
    error => error.statusCode === 401);
});
