import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { Uuid } from "@ydbjs/value/primitive";
import { loginWithLegacyBcrypt, registerParticipant, changeParticipantPassword, changeTemporaryPassword, adminResetParticipantPassword } from "./auth-core.js";
import { logoutWithAccessToken, refreshSession, validateAccessToken } from "./session-core.js";
import { createYdbAuthRepository } from "./ydb-repository.js";
import {
  listParticipantPasswordResetRequests,
  processParticipantPasswordResetRequest,
  requestParticipantPasswordReset,
} from "./password-reset-core.js";

const connectionString = process.env.YDB_CONNECTION_STRING;
if (!connectionString) throw new Error("YDB_CONNECTION_STRING is required");
if (!process.env.YDB_ACCESS_TOKEN_CREDENTIALS) throw new Error("YDB_ACCESS_TOKEN_CREDENTIALS is required");

const credentialsProvider = new EnvironCredentialsProvider(connectionString);
const driver = new Driver(connectionString, {
  credentialsProvider,
  secureOptions: credentialsProvider.secureOptions,
});

const userId = randomUUID();
const userUuid = new Uuid(userId);
const username = "ci_" + randomBytes(8).toString("hex");
const syntheticNickname = "CI" + randomBytes(8).toString("hex");
const normalizedNickname = syntheticNickname.toLowerCase();
const testPassword = randomBytes(24).toString("base64url");
const now = new Date();
const sessionIds = new Set();
let registeredUserId = null;
let staffOnlyId = null;
const passwordResetRequestIds = [];
const passwordResetNotificationIds = [];

function textValue(value) {
  return value == null ? "" : value instanceof Uint8Array
    ? new TextDecoder().decode(value) : String(value);
}

async function cleanupSyntheticAccount(sql, accountId) {
  const id = new Uuid(accountId);
  const resetRows = await sql`SELECT id FROM password_reset_requests WHERE participant_id = ${id}`;
  for (const row of resetRows?.[0] ?? []) {
    await sql`DELETE FROM password_reset_requests WHERE id = ${new Uuid(String(row.id))}`;
  }
  const supportRows = await sql`SELECT id FROM developer_requests WHERE participant_id = ${id}`;
  for (const row of supportRows?.[0] ?? []) {
    const requestId = new Uuid(String(row.id));
    await sql`DELETE FROM developer_request_replies WHERE request_id = ${requestId}`;
    await sql`DELETE FROM developer_requests WHERE id = ${requestId}`;
  }
  const notices = await sql`SELECT id FROM notifications WHERE user_id = ${id} OR actor_id = ${id}`;
  for (const row of notices?.[0] ?? []) {
    const notificationId = new Uuid(String(row.id));
    await sql`DELETE FROM push_delivery_outbox WHERE notification_id = ${notificationId}`;
    await sql`DELETE FROM notifications WHERE id = ${notificationId}`;
  }
  await sql`DELETE FROM friend_requests WHERE sender_id = ${id} OR recipient_id = ${id}`;
  await sql`DELETE FROM participant_friends WHERE user_low = ${id} OR user_high = ${id}`;
  await sql`DELETE FROM nickname_moderation_log WHERE participant_id = ${id} OR actor_id = ${id}`;
  await sql`DELETE FROM push_subscriptions WHERE user_id = ${id}`;
  await sql`DELETE FROM notification_preferences WHERE user_id = ${id}`;
  await sql`DELETE FROM auth_sessions WHERE user_id = ${id}`;
  await sql`DELETE FROM auth_identity_keys WHERE user_id = ${id}`;
  await sql`DELETE FROM staff_profiles WHERE user_id = ${id}`;
  await sql`DELETE FROM participants WHERE id = ${id}`;
  await sql`DELETE FROM accounts WHERE user_id = ${id}`;
}

async function cleanupStaleSyntheticFixtures(sql) {
  const accounts = await sql`SELECT user_id, username FROM accounts`;
  let removed = 0;
  for (const account of accounts?.[0] ?? []) {
    const usernameValue = textValue(account.username);
    const accountId = textValue(account.user_id);
    if (!accountId) continue;
    const id = new Uuid(accountId);
    const person = (await sql`SELECT full_name FROM participants WHERE id = ${id} LIMIT 1`)?.[0]?.[0];
    const staff = (await sql`SELECT display_name FROM staff_profiles WHERE user_id = ${id} LIMIT 1`)?.[0]?.[0];
    const name = textValue(person?.full_name);
    const staffName = textValue(staff?.display_name);
    const rootFixture = /^ci_[a-f0-9]{16}$/i.test(usernameValue) && name === "CI Test Participant";
    const staffFixture = /^ci_staff_[a-f0-9]{12}$/i.test(usernameValue) && staffName === "CI Staff-Only";
    const registrationFixture = /^ci_reg_[a-f0-9]{10}$/i.test(usernameValue) && name === "CI Registration Participant";
    const duplicateFixture = /^ci_dup_[a-f0-9]{10}$/i.test(usernameValue) && /^CI Duplicate [12]$/.test(name);
    if (rootFixture || staffFixture || registrationFixture || duplicateFixture) {
      await cleanupSyntheticAccount(sql, accountId);
      removed += 1;
    }
  }
  if (removed) console.log("progress: cleaned " + removed + " stale synthetic auth fixtures from interrupted CI runs");
}
try {
  console.log("progress: connected to isolated YDB");
  await driver.ready();
  const sql = query(driver);
  await cleanupStaleSyntheticFixtures(sql);
  const repository = createYdbAuthRepository(sql);
  const passwordHash = await bcrypt.hash(testPassword, 10);
  console.log("progress: auth fixture prepared");

  await sql`
    INSERT INTO accounts
      (user_id, username, password_hash, password_hash_scheme, auth_state,
       must_reset_password, created_at, password_changed_at)
    VALUES
      (${userUuid}, ${username}, ${Buffer.from(passwordHash, "utf8")}, ${"bcrypt"},
       ${"active"}, ${false}, ${now}, ${now})
  `;
  await sql`
    INSERT INTO participants
      (id, full_name, nickname, username, status, created_at,
       must_change_password, temporary_password_expires_at,
       temporary_password_claimed_at, avatar_url, avatar_config, access_role)
    VALUES
      (${userUuid}, ${"CI Test Participant"}, ${syntheticNickname},
       ${username}, ${"active"}, ${now}, ${false}, NULL,
       NULL, NULL, ${"{}"}, ${"participant"})
  `;

  // The repository resolves usernames and nicknames through the indexed identity-key table.
  await sql`
    INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
    VALUES (${"username"}, ${username}, ${userUuid}, ${now})
  `;
  await sql`
    INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
    VALUES (${"nickname"}, ${normalizedNickname}, ${userUuid}, ${now})
  `;
  const nicknameLookup = await repository.findParticipantByNormalizedNickname(normalizedNickname);
  assert.equal(nicknameLookup.id, userId);

  console.log("progress: auth fixture inserted");
  const login = await loginWithLegacyBcrypt(
    { username, password: testPassword }, repository, now,
  );
  assert.equal(login.success, true);
  assert.equal(login.participant.id, userId);
  const profile = await repository.getAuthenticatedProfile(userId);
  assert.equal(profile.participant.id, userId);
  assert.equal(profile.participant.nickname, syntheticNickname);
  assert.equal(profile.participant.status, "active");
  assert.equal(profile.staff, null);
  assert.ok(login.session?.access_token);
  assert.ok(login.session?.refresh_token);

  const firstIdentity = await validateAccessToken(login.session.access_token, repository, now);
  assert.equal(firstIdentity.user_id, userId);
  sessionIds.add(firstIdentity.session_id);

  const rotated = await refreshSession(login.session.refresh_token, repository, now);
  assert.ok(rotated.access_token);
  assert.ok(rotated.refresh_token);
  const secondIdentity = await validateAccessToken(rotated.access_token, repository, now);
  assert.equal(secondIdentity.user_id, userId);

  // Logout is tested before replay detection because replaying a revoked
  // refresh token intentionally revokes the whole session family.
  await logoutWithAccessToken(rotated.access_token, repository, now);
  await assert.rejects(
    validateAccessToken(rotated.access_token, repository, now),
    { statusCode: 401 },
  );

  await assert.rejects(
    refreshSession(login.session.refresh_token, repository, now),
    { statusCode: 401 },
  );

  console.log("progress: session lifecycle checks passed");

  // A real source account exists with a staff profile but no participant row.
  // Exercise that identity shape using a fully synthetic bcrypt $2a$ credential.
  staffOnlyId = randomUUID();
  const staffOnlyUuid = new Uuid(staffOnlyId);
  const staffOnlyUsername = "ci_staff_" + randomBytes(6).toString("hex");
  const staffOnlyPassword = randomBytes(24).toString("base64url");
  const generatedStaffHash = await bcrypt.hash(staffOnlyPassword, 10);
  // bcryptjs defaults to $2b$; the algorithm is compatible, and replacing only
  // the synthetic prefix exercises the exact legacy $2a$ format from Supabase.
  const staffOnlyHash = generatedStaffHash.slice(0, 2) + "a" + generatedStaffHash.slice(3);
  assert.ok(staffOnlyHash.startsWith("$2a$"), "synthetic fixture must use the legacy $2a$ prefix");
  await sql`
    INSERT INTO accounts
      (user_id, username, password_hash, password_hash_scheme, auth_state,
       must_reset_password, created_at, password_changed_at)
    VALUES
      (${staffOnlyUuid}, ${staffOnlyUsername}, ${Buffer.from(staffOnlyHash, "utf8")}, ${"bcrypt"},
       ${"active"}, ${false}, ${now}, ${now})
  `;
  await sql`
    INSERT INTO staff_profiles (user_id, display_name, role, is_active, created_at)
    VALUES (${staffOnlyUuid}, ${"CI Staff-Only"}, ${"admin"}, ${true}, ${now})
  `;
  await sql`
    INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
    VALUES (${"username"}, ${staffOnlyUsername}, ${staffOnlyUuid}, ${now})
  `;
  const staffLogin = await loginWithLegacyBcrypt(
    { username: staffOnlyUsername, password: staffOnlyPassword }, repository, now,
  );
  assert.equal(staffLogin.success, true);
  assert.equal(staffLogin.participant, null);
  assert.equal(staffLogin.staff?.role, "admin");
  assert.equal(staffLogin.staff?.display_name, "CI Staff-Only");
  const staffProfile = await repository.getAuthenticatedProfile(staffOnlyId);
  assert.equal(staffProfile.participant, null);
  assert.equal(staffProfile.staff?.role, "admin");
  const staffIdentity = await validateAccessToken(staffLogin.session.access_token, repository, now);
  assert.equal(staffIdentity.user_id, staffOnlyId);
  sessionIds.add(staffIdentity.session_id);
  await logoutWithAccessToken(staffLogin.session.access_token, repository, now);

  console.log("progress: staff-only login checks passed");

  // Exercise registration, password change, admin reset and one-time temporary password
  // with synthetic identities only. No existing participant rows are modified.
  const registrationPassword = randomBytes(24).toString("base64url");
  const registration = await registerParticipant({
    full_name: "CI Registration Participant",
    nickname: "CI " + randomBytes(4).toString("hex"),
    username: "ci_reg_" + randomBytes(5).toString("hex"),
    password: registrationPassword,
  }, repository, now);
  registeredUserId = registration.participant.id;
  const initialPassword = (await sql`SELECT password_hash FROM accounts WHERE user_id = ${new Uuid(registeredUserId)}`)[0][0].password_hash;
  assert.ok(initialPassword);

  // A normal participant must never be able to invoke the admin reset path.
  await assert.rejects(
    adminResetParticipantPassword({ username: registration.participant.username }, repository, registeredUserId, now),
    { statusCode: 403 },
  );

  // Concurrent duplicate login registration: exactly one transaction may reserve the key.
  const duplicateUsername = "ci_dup_" + randomBytes(5).toString("hex");
  const duplicateAttempts = await Promise.allSettled([1, 2].map(index => registerParticipant({
    full_name: "CI Duplicate " + index,
    nickname: "CI Duplicate " + randomBytes(4).toString("hex"),
    username: duplicateUsername,
    password: randomBytes(24).toString("base64url"),
  }, repository, now)));
  const duplicateWinners = duplicateAttempts.filter(item => item.status === "fulfilled");
  assert.equal(duplicateWinners.length, 1, "concurrent duplicate username registration must have exactly one winner");
  const duplicateUserId = duplicateWinners[0].value.participant.id;
  await sql`DELETE FROM auth_identity_keys WHERE user_id = ${new Uuid(duplicateUserId)}`;
  await sql`DELETE FROM participants WHERE id = ${new Uuid(duplicateUserId)}`;
  await sql`DELETE FROM accounts WHERE user_id = ${new Uuid(duplicateUserId)}`;

  const changedPassword = randomBytes(24).toString("base64url");
  // The registration password is generated explicitly to verify a real password transition.
  const changeResult = await changeParticipantPassword({
    current_password: registrationPassword,
    new_password: changedPassword,
  }, repository, registeredUserId, now);
  assert.equal(changeResult.success, true);

  const afterChangeLogin = await loginWithLegacyBcrypt({
    username: registration.participant.username, password: changedPassword,
  }, repository, now);
  assert.equal(afterChangeLogin.success, true);

  const reset = await adminResetParticipantPassword({
    username: registration.participant.username,
  }, repository, staffOnlyId, now);
  const temporaryLogin = await loginWithLegacyBcrypt({
    username: registration.participant.username, password: reset.temporary_password,
  }, repository, now);
  assert.equal(temporaryLogin.must_change_password, true);
  assert.equal("session" in temporaryLogin, false);

  const finalPassword = randomBytes(24).toString("base64url");
  const temporaryChange = await changeTemporaryPassword({
    username: registration.participant.username,
    temporary_password: reset.temporary_password,
    new_password: finalPassword,
  }, repository, now);
  assert.equal(temporaryChange.success, true);
  await assert.rejects(changeTemporaryPassword({
    username: registration.participant.username,
    temporary_password: reset.temporary_password,
    new_password: randomBytes(24).toString("base64url"),
  }, repository, now), { statusCode: 401 });
  const finalLogin = await loginWithLegacyBcrypt({
    username: registration.participant.username, password: finalPassword,
  }, repository, now);
  assert.equal(finalLogin.success, true);

  await sql`
    INSERT INTO notification_preferences
      (user_id, friend_requests, friend_accepted, messages, developer_replies,
       admin_bug_reports, push_enabled, updated_at)
    VALUES
      (${new Uuid(staffOnlyId)}, ${true}, ${true}, ${true}, ${true}, ${true}, ${true}, ${now})
  `;
  // Password-reset requests use an exact synthetic identity match and expose
  // the same public response for matching and non-matching data.
  const resetInput = {
    username: registration.participant.username,
    full_name: registration.participant.full_name,
    nickname: registration.participant.nickname,
  };
  const resetMiss = await requestParticipantPasswordReset({
    ...resetInput, username: "missing_" + randomBytes(5).toString("hex"),
  }, repository, now);
  const resetCreated = await requestParticipantPasswordReset(resetInput, repository, now);
  assert.equal(resetCreated.success, true);
  assert.equal(resetCreated.message, resetMiss.message);
  const resetDuplicate = await requestParticipantPasswordReset(resetInput, repository, now);
  assert.equal(resetDuplicate.message, resetCreated.message);
  const resetRows = await sql`
    SELECT id, status FROM password_reset_requests
    WHERE username = ${registration.participant.username}
  `;
  assert.equal(resetRows[0].length, 1, "15-minute active reset request duplicate is suppressed");
  const passwordResetRequestId = String(resetRows[0][0].id);
  passwordResetRequestIds.push(passwordResetRequestId);

  const resetAdminNotice = await sql`
    SELECT id FROM notifications
    WHERE user_id = ${new Uuid(staffOnlyId)}
      AND actor_id = ${new Uuid(registeredUserId)}
      AND type = ${"password_reset_request"}
  `;
  assert.equal(resetAdminNotice[0].length, 1, "new password reset request notifies the active administrator");
  const resetNotificationId = String(resetAdminNotice[0][0].id);
  passwordResetNotificationIds.push(resetNotificationId);  const resetOutbox = await sql`
    SELECT notification_id, status FROM push_delivery_outbox
    WHERE notification_id = ${new Uuid(resetNotificationId)}
  `;
  assert.equal(resetOutbox[0].length, 1, "push-enabled administrator receives a durable push outbox event");

  const resetQueue = await listParticipantPasswordResetRequests(repository, staffOnlyId);
  assert.ok(resetQueue.requests.some(item => item.id === passwordResetRequestId));
  await assert.rejects(
    listParticipantPasswordResetRequests(repository, registeredUserId),
    error => error?.statusCode === 403 || error?.cause?.statusCode === 403,
  );

  const markedReset = await processParticipantPasswordResetRequest({
    request_id: passwordResetRequestId,
    action: "mark_in_progress",
    admin_note: "CI проверяет запрос.",
  }, repository, staffOnlyId, now);
  assert.equal(markedReset.status, "in_progress");

  const issuedReset = await processParticipantPasswordResetRequest({
    request_id: passwordResetRequestId,
    action: "issue_temporary_password",
  }, repository, staffOnlyId, now);
  assert.equal(issuedReset.status, "completed");
  const issuedLogin = await loginWithLegacyBcrypt({
    username: registration.participant.username,
    password: issuedReset.temporary_password,
  }, repository, now);
  assert.equal(issuedLogin.must_change_password, true);
  assert.equal("session" in issuedLogin, false);

  const afterResetPassword = randomBytes(24).toString("base64url");
  const consumedResetPassword = await changeTemporaryPassword({
    username: registration.participant.username,
    temporary_password: issuedReset.temporary_password,
    new_password: afterResetPassword,
  }, repository, registeredUserId, now);
  assert.equal(consumedResetPassword.success, true);
  await assert.rejects(changeTemporaryPassword({
    username: registration.participant.username,
    temporary_password: issuedReset.temporary_password,
    new_password: randomBytes(24).toString("base64url"),
  }, repository, now), { statusCode: 401 });

  // A separate synthetic request verifies the reject branch.
  const rejectInput = {
    username: registration.participant.username,
    full_name: registration.participant.full_name,
    nickname: registration.participant.nickname,
  };
  const rejectedRequestAt = new Date(now.getTime() + 16 * 60 * 1000);
  await requestParticipantPasswordReset(rejectInput, repository, rejectedRequestAt);
  const rejectRows = await sql`
    SELECT id FROM password_reset_requests
    WHERE username = ${registration.participant.username}
      AND created_at >= ${rejectedRequestAt}
    ORDER BY created_at DESC LIMIT 1
  `;
  assert.equal(rejectRows[0].length, 1);
  const rejectedRequestId = String(rejectRows[0][0].id);
  passwordResetRequestIds.push(rejectedRequestId);
  const rejectedReset = await processParticipantPasswordResetRequest({
    request_id: rejectedRequestId, action: "reject", admin_note: "CI отклоняет синтетический запрос.",
  }, repository, staffOnlyId, rejectedRequestAt);
  assert.equal(rejectedReset.status, "rejected");

  console.log("progress: password reset request, admin notification, issue/reject and one-time temporary password checks passed");

  console.log("progress: password and registration checks passed");

  // Support requests: exercise the new YDB repository using only the synthetic participant/admin.
  const supportRepository = createYdbSupportRepository(sql);
  const notificationsRepository = createYdbNotificationsRepository(sql);
  const socialRepository = createYdbSocialRepository(sql);
  await sql`
    UPSERT INTO notification_preferences
      (user_id, friend_requests, friend_accepted, messages, developer_replies,
       admin_bug_reports, push_enabled, updated_at)
    VALUES
      (${new Uuid(staffOnlyId)}, ${true}, ${true}, ${true}, ${true}, ${true}, ${false}, ${now})
  `;
  const supportInput = {
    category: "bug",
    topic: "CI test support issue",
    description: "Synthetic support request created by the YDB integration test.",
    attachment_url: "https://disk.yandex.ru/d/ci-fixture",
  };
  console.log("progress: support fixture and notification preferences prepared");
  const submittedSupport = await supportRepository.submitRequest(
    supportInput, { userId: registeredUserId },
  );
  const supportId = submittedSupport.request.id;
  supportRequestIds.push(supportId);
  assert.equal(submittedSupport.request.status, "new");
  const ownSupport = await supportRepository.listOwnRequests({}, { userId: registeredUserId });
  assert.equal(ownSupport.requests.length, 1);
  assert.equal(ownSupport.requests[0].id, supportId);

  const adminSupport = await supportRepository.listAdminRequests({}, { userId: staffOnlyId });
  assert.ok(adminSupport.requests.some(item => item.id === supportId));
  assert.ok(adminSupport.participants.some(item => item.id === registeredUserId));
  assert.ok((await sql`
    SELECT id FROM notifications
    WHERE user_id = ${new Uuid(staffOnlyId)} AND type = ${"admin_bug_report"}
  `)[0].length >= 1, "bug report should create an admin notification when enabled");

  await assert.rejects(
    supportRepository.listAdminRequests({}, { userId: registeredUserId }),
    { code: "FORBIDDEN" },
  );
  await assert.rejects(
    supportRepository.submitRequest({
      ...supportInput, attachment_url: "https://example.com/not-allowed",
    }, { userId: registeredUserId }),
    { code: "INVALID_ATTACHMENT" },
  );

  console.log("progress: support submit/list/role guard checks passed");
  const updatedSupport = await supportRepository.updateRequest({
    request_id: supportId, status: "in_progress", admin_note: "CI проверяет обработку.",
  }, { userId: staffOnlyId });
  assert.equal(updatedSupport.request.status, "in_progress");
  const supportReply = await supportRepository.replyToRequest({
    request_id: supportId, message: "Тестовый ответ администрации.",
  }, { userId: staffOnlyId });
  assert.equal(supportReply.reply.author_role, "admin");
  const afterReply = await supportRepository.listOwnRequests({}, { userId: registeredUserId });
  assert.equal(afterReply.replies.length, 1);
  assert.equal(afterReply.replies[0].message, "Тестовый ответ администрации.");
  assert.ok((await sql`
    SELECT id FROM notifications
    WHERE user_id = ${new Uuid(registeredUserId)} AND type = ${"developer_reply"}
  `)[0].length >= 1, "admin reply should create a participant notification when enabled");

  for (let index = 0; index < 4; index += 1) {
    const extra = await supportRepository.submitRequest({
      category: "question", topic: "CI quota " + index,
      description: "Synthetic request for testing the daily request limit.",
    }, { userId: registeredUserId });
    supportRequestIds.push(extra.request.id);
  }
  await assert.rejects(
    supportRepository.submitRequest({
      category: "question", topic: "CI quota exceeded",
      description: "This sixth request should be rejected by the daily quota.",
    }, { userId: registeredUserId }),
    { code: "SUPPORT_RATE_LIMIT" },
  );

  console.log("progress: support reply and daily limit checks passed");

  // Notification center: defaults, ownership, unread tracking, preferences and browser push subscriptions.
  const defaultPreferences = await notificationsRepository.getPreferences({}, { userId: registeredUserId });
  assert.equal(defaultPreferences.preferences.friend_requests, true);
  assert.equal(defaultPreferences.preferences.friend_accepted, true);
  assert.equal(defaultPreferences.preferences.messages, true);
  assert.equal(defaultPreferences.preferences.developer_replies, true);
  assert.equal(defaultPreferences.preferences.admin_bug_reports, false);
  assert.equal(defaultPreferences.preferences.push_enabled, false);

  const changedPreferences = await notificationsRepository.updatePreference(
    { key: "friend_requests", value: false }, { userId: registeredUserId },
  );
  assert.equal(changedPreferences.preferences.friend_requests, false);
  await assert.rejects(
    notificationsRepository.updatePreference(
      { key: "admin_bug_reports", value: true }, { userId: registeredUserId },
    ),
    { statusCode: 403 },
  );
  const adminPreferences = await notificationsRepository.updatePreference(
    { key: "admin_bug_reports", value: true }, { userId: staffOnlyId },
  );
  assert.equal(adminPreferences.preferences.admin_bug_reports, true);

  const participantNotifications = await notificationsRepository.listOwnNotifications(
    {}, { userId: registeredUserId },
  );
  assert.ok(participantNotifications.notifications.some(item => item.type === "developer_reply"));
  assert.ok(participantNotifications.unread_count >= 1);
  const ownNotice = participantNotifications.notifications.find(item => item.type === "developer_reply");
  const readByWrongUser = await notificationsRepository.markNotificationRead(
    { notification_id: ownNotice.id }, { userId: staffOnlyId },
  );
  assert.equal(readByWrongUser.updated, false, "users cannot mark another account's notification as read");
  const markedRead = await notificationsRepository.markNotificationRead(
    { notification_id: ownNotice.id }, { userId: registeredUserId },
  );
  assert.equal(markedRead.updated, true);
  const markedAll = await notificationsRepository.markAllNotificationsRead(
    {}, { userId: registeredUserId },
  );
  assert.ok(markedAll.updated_count >= 0);
  const afterRead = await notificationsRepository.listOwnNotifications(
    {}, { userId: registeredUserId },
  );
  assert.equal(afterRead.unread_count, 0);

  const pushEndpoint = "https://fcm.googleapis.com/fcm/send/ci-" + randomBytes(12).toString("hex");
  const pushKeys = {
    p256dh: "p256dh-example-key-1234567890",
    auth: "auth-example-key-1234567890",
  };
  const savedPush = await notificationsRepository.savePushSubscription({
    endpoint: pushEndpoint, keys: pushKeys, user_agent: "YDB integration test",
  }, { userId: registeredUserId });
  assert.equal(savedPush.push_enabled, true);
  await assert.rejects(
    notificationsRepository.savePushSubscription({
      endpoint: pushEndpoint, keys: pushKeys,
    }, { userId: staffOnlyId }),
    { statusCode: 409 },
  );
  const subscriptionRows = await sql`
    SELECT id FROM push_subscriptions
    WHERE user_id = ${new Uuid(registeredUserId)} AND endpoint = ${pushEndpoint}
  `;
  assert.equal(subscriptionRows[0].length, 1);
  const removedPush = await notificationsRepository.removePushSubscription(
    { endpoint: pushEndpoint }, { userId: registeredUserId },
  );
  assert.equal(removedPush.push_enabled, false);
  const afterPushRemoval = await notificationsRepository.getPreferences(
    {}, { userId: registeredUserId },
  );
  assert.equal(afterPushRemoval.preferences.push_enabled, false);
  const remainingSubscription = await sql`
    SELECT id FROM push_subscriptions WHERE endpoint = ${pushEndpoint}
  `;
  assert.equal(remainingSubscription[0].length, 0);


  // Social graph: two synthetic participants exercise the real YDB friend flows.
  const friendRegistration = await registerParticipant({
    full_name: "CI Friend Participant",
    nickname: "CI Friend " + randomBytes(5).toString("hex"),
    username: "ci_friend_" + randomBytes(5).toString("hex"),
    password: randomBytes(24).toString("base64url"),
  }, repository, now);
  friendUserId = friendRegistration.participant.id;

  const renamedNickname = "CI-Renamed-" + randomBytes(6).toString("hex");
  const nicknameResult = await socialRepository.updateNickname(
    { nickname: renamedNickname }, { userId: registeredUserId },
  );
  assert.equal(nicknameResult.nickname, renamedNickname);

  await assert.rejects(
    socialRepository.updateNickname({ nickname: "x" }, { userId: registeredUserId }),
    { statusCode: 400 },
  );

  const nicknameSearch = await socialRepository.searchFriends(
    { query: renamedNickname.slice(0, 9) }, { userId: friendUserId },
  );
  assert.ok(nicknameSearch.results.some(item => item.id === registeredUserId));

  const concurrentRequests = await Promise.allSettled([1, 2].map(() =>
    socialRepository.sendFriendRequest(
      { participant_id: friendUserId }, { userId: registeredUserId },
    )
  ));
  const winningRequests = concurrentRequests.filter(item => item.status === "fulfilled");
  assert.equal(winningRequests.length, 1, "only one pending request may exist for a participant pair");
  const socialRequestId = winningRequests[0].value.request_id;

  const incomingRequests = await socialRepository.listFriendRequests(
    { direction: "incoming" }, { userId: friendUserId },
  );
  assert.equal(incomingRequests.results.length, 1);
  assert.equal(incomingRequests.results[0].id, socialRequestId);
  assert.equal(incomingRequests.results[0].person.id, registeredUserId);

  const outgoingRequests = await socialRepository.listFriendRequests(
    { direction: "outgoing" }, { userId: registeredUserId },
  );
  assert.ok(outgoingRequests.results.some(item => item.id === socialRequestId));

  await assert.rejects(
    socialRepository.sendFriendRequest(
      { participant_id: registeredUserId }, { userId: friendUserId },
    ),
    { statusCode: 409 },
  );
  await assert.rejects(
    socialRepository.respondFriendRequest(
      { request_id: socialRequestId, accept: true }, { userId: registeredUserId },
    ),
    { statusCode: 404 },
  );

  const accepted = await socialRepository.respondFriendRequest(
    { request_id: socialRequestId, accept: true }, { userId: friendUserId },
  );
  assert.equal(accepted.status, "accepted");

  const firstFriendList = await socialRepository.listFriends({}, { userId: registeredUserId });
  const secondFriendList = await socialRepository.listFriends({}, { userId: friendUserId });
  assert.ok(firstFriendList.results.some(item => item.id === friendUserId));
  assert.ok(secondFriendList.results.some(item => item.id === registeredUserId));

  const friendProfile = await socialRepository.getFriendProgress(
    { participant_id: friendUserId }, { userId: registeredUserId },
  );
  assert.equal(friendProfile.person.id, friendUserId);
  assert.equal(friendProfile.person.nickname, friendRegistration.participant.nickname);
  assert.ok(Array.isArray(friendProfile.achievements));
  await assert.rejects(
    socialRepository.getFriendProgress(
      { participant_id: friendUserId }, { userId: staffOnlyId },
    ),
    { statusCode: 403 },
  );

  const friendNotifications = await notificationsRepository.listOwnNotifications(
    {}, { userId: friendUserId },
  );
  assert.ok(friendNotifications.notifications.some(item => item.type === "friend_request"));
  const senderNotifications = await notificationsRepository.listOwnNotifications(
    {}, { userId: registeredUserId },
  );
  assert.ok(senderNotifications.notifications.some(item => item.type === "friend_accepted"));

  const ownAchievements = await socialRepository.getOwnAchievements({}, { userId: registeredUserId });
  assert.ok(Array.isArray(ownAchievements.achievements));

  console.log("progress: friend requests, friendship, protected profile and social notifications passed");

  console.log("progress: notification center and push subscription checks passed");
  console.log(JSON.stringify({
    integration: "passed",
    fixture: "temporary synthetic accounts only",
    registration: "passed",
    password_change: "passed",
    admin_reset: "passed",
    temporary_password_one_time_change: "passed",
    password_reset_request_privacy_rate_duplicate_and_admin_queue: "passed",
    password_reset_request_admin_notification_and_push_outbox: "passed",
    password_reset_request_mark_reject_and_issue: "passed",
    participant_cannot_admin_reset: "passed",
    concurrent_duplicate_username: "passed",
    legacy_bcrypt_2a: "passed",
    staff_only_login_without_participant_profile: "passed",
    staff_admin_reset: "passed",
    support_request_submit_and_list: "passed",
    support_admin_status_and_reply: "passed",
    support_notification_events: "passed",
    support_attachment_allowlist: "passed",
    support_daily_limit: "passed",
    support_admin_role_guard: "passed",
    notification_list_read_and_ownership: "passed",
    notification_preferences_and_admin_guard: "passed",
    push_subscription_save_remove: "passed",
    friend_search_and_nickname_change: "passed",
    concurrent_friend_request_uniqueness: "passed",
    friend_acceptance_and_protected_profile: "passed",
    social_notification_events: "passed",
    login: "passed",
    access_validation: "passed",
    refresh_rotation: "passed",
    old_refresh_reuse_rejected: "passed",
    logout_revocation: "passed",
    production_data_touched: false,
  }));
} finally {
  console.log("progress: cleaning synthetic fixture");
  // Best-effort cleanup of this run's random synthetic fixture only.
  try {
    const sql = query(driver);
    const sessions = await sql`
      SELECT DISTINCT session_id FROM auth_sessions WHERE user_id = ${userUuid}
    `;
    for (const set of sessions ?? []) {
      for (const row of set ?? []) sessionIds.add(String(row.session_id));
    }
    for (const sessionId of sessionIds) {
      await sql`DELETE FROM auth_sessions WHERE session_id = ${sessionId}`;
    }
    for (const notificationId of passwordResetNotificationIds) {
      await sql`DELETE FROM push_delivery_outbox WHERE notification_id = ${new Uuid(notificationId)}`;
      await sql`DELETE FROM notifications WHERE id = ${new Uuid(notificationId)}`;
    }
    for (const requestId of passwordResetRequestIds) {
      await sql`DELETE FROM password_reset_requests WHERE id = ${new Uuid(requestId)}`;
    }
    for (const requestId of supportRequestIds) {
      const requestUuid = new Uuid(requestId);
      await sql`DELETE FROM developer_request_replies WHERE request_id = ${requestUuid}`;
      await sql`DELETE FROM developer_requests WHERE id = ${requestUuid}`;
    }
    if (registeredUserId && friendUserId) {
      const registeredUuid = new Uuid(registeredUserId);
      const friendUuid = new Uuid(friendUserId);
      await sql`DELETE FROM friend_requests
        WHERE sender_id = ${registeredUuid} OR recipient_id = ${registeredUuid}
           OR sender_id = ${friendUuid} OR recipient_id = ${friendUuid}`;
      await sql`DELETE FROM participant_friends
        WHERE user_low = ${registeredUuid} OR user_high = ${registeredUuid}
           OR user_low = ${friendUuid} OR user_high = ${friendUuid}`;
      await sql`DELETE FROM nickname_moderation_log
        WHERE participant_id = ${registeredUuid} OR participant_id = ${friendUuid}`;
      await sql`DELETE FROM notifications
        WHERE user_id = ${registeredUuid} OR actor_id = ${registeredUuid}
           OR user_id = ${friendUuid} OR actor_id = ${friendUuid}`;
      await sql`DELETE FROM notification_preferences WHERE user_id = ${friendUuid}`;
      await sql`DELETE FROM push_subscriptions WHERE user_id = ${friendUuid}`;
      await sql`DELETE FROM auth_sessions WHERE user_id = ${friendUuid}`;
      await sql`DELETE FROM auth_identity_keys WHERE user_id = ${friendUuid}`;
      await sql`DELETE FROM participants WHERE id = ${friendUuid}`;
      await sql`DELETE FROM accounts WHERE user_id = ${friendUuid}`;
    }
    if (registeredUserId) {
      const registeredUuid = new Uuid(registeredUserId);
      await sql`DELETE FROM notifications WHERE user_id = ${registeredUuid} OR actor_id = ${registeredUuid}`;
      await sql`DELETE FROM push_subscriptions WHERE user_id = ${registeredUuid}`;
      await sql`DELETE FROM notification_preferences WHERE user_id = ${registeredUuid}`;
      await sql`DELETE FROM auth_sessions WHERE user_id = ${registeredUuid}`;
      await sql`DELETE FROM auth_identity_keys WHERE user_id = ${new Uuid(registeredUserId)}`;
      await sql`DELETE FROM participants WHERE id = ${new Uuid(registeredUserId)}`;
      await sql`DELETE FROM accounts WHERE user_id = ${new Uuid(registeredUserId)}`;
    }
    if (staffOnlyId) {
      const staffUuid = new Uuid(staffOnlyId);
      await sql`DELETE FROM notifications WHERE user_id = ${staffUuid} OR actor_id = ${staffUuid}`;
      await sql`DELETE FROM push_subscriptions WHERE user_id = ${staffUuid}`;
      await sql`DELETE FROM notification_preferences WHERE user_id = ${staffUuid}`;
      await sql`DELETE FROM auth_sessions WHERE user_id = ${staffUuid}`;
      await sql`DELETE FROM auth_identity_keys WHERE user_id = ${staffUuid}`;
      await sql`DELETE FROM staff_profiles WHERE user_id = ${staffUuid}`;
      await sql`DELETE FROM accounts WHERE user_id = ${staffUuid}`;
    }
    await sql`DELETE FROM auth_identity_keys WHERE user_id = ${userUuid}`;
    await sql`DELETE FROM participants WHERE id = ${userUuid}`;
    await sql`DELETE FROM accounts WHERE user_id = ${userUuid}`;
  } finally {
    await driver.close();
  }
}
