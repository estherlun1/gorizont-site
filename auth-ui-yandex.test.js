import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const [html, entry, ui, apiClient, soundPlayer] = await Promise.all([
  readFile(new URL("./index.html", import.meta.url), "utf8"),
  readFile(new URL("./auth-entry.js", import.meta.url), "utf8"),
  readFile(new URL("./auth-ui-yandex.js", import.meta.url), "utf8"),
  readFile(new URL("./api-client.js", import.meta.url), "utf8"),
  readFile(new URL("./sound-player.js", import.meta.url), "utf8"),
]);

test("Yandex-only test branch loads Yandex auth and never falls back to the legacy auth UI", () => {
  assert.match(html, /src="auth-entry\.js\?v=/);
  assert.match(entry, /yandex-test-mode\.js/);
  assert.match(entry, /import\("\.\/auth-ui-yandex\.js\?v=/);
  assert.doesNotMatch(entry, /auth-ui\.js/);
  assert.doesNotMatch(entry, /createClient|SUPABASE_URL/);
});

test("Yandex auth UI module parses and does not import Supabase", () => {
  const source = ui.replace(/^import\s+.*?;\s*/gm, "");
  assert.doesNotMatch(ui, /supabase|createClient|functions\/v1/i);
  assert.doesNotThrow(() => new vm.Script(source, { filename: "auth-ui-yandex.js" }));
});

test("Yandex auth UI synchronizes the account controls and staff/participant profile", () => {
  assert.match(ui, /function renderAccountChrome/);
  assert.match(ui, /menuAccountGreeting/);
  assert.match(ui, /Мой профиль/);
  assert.match(ui, /Привет, /);
  assert.match(ui, /renderAccountChrome\(currentUser\)/);
  assert.match(ui, /renderAccountChrome\(null\)/);
  assert.match(apiClient, /participant: payload\.participant \?\? null/);
  assert.match(apiClient, /staff: payload\.staff \?\? null/);
});
test("Yandex profile retains nickname editing and supports normal password change", () => {
  assert.match(ui, /gorizont-nickname-form/);
  assert.match(ui, /api\.updateNickname/);
  assert.doesNotMatch(ui, /profileNicknameDetails\)\s*nicknameDetails\.hidden\s*=\s*true/);
  assert.match(ui, /ensurePasswordChangePanel/);
  assert.match(ui, /\["current_password", "Текущий пароль", "current-password"\]/);
  assert.match(ui, /api\.changePassword\(\{ current_password: current, new_password: next \}\)/);
  assert.match(apiClient, /changePassword\(details\)/);
});
test("Yandex auth UI uses Yandex endpoints for registration, login and password recovery", () => {
  for (const method of [
    "register", "login", "me", "logout", "changeTemporaryPassword",
  ]) {
    assert.match(apiClient, new RegExp("\\b" + method + "\\s*\\("));
  }
  assert.match(ui, /api\.register\(/);
  assert.match(ui, /api\.login\(/);
  assert.match(ui, /api\.changeTemporaryPassword\(/);
  assert.match(ui, /Запрос сразу появится в административной панели лагеря/);
  assert.match(ui, /gorizont:auth-changed/);
});

test("Yandex profile reads its wallet balance and transaction history from YDB API", () => {
  assert.match(ui, /api\.myTransactions\(/);
  assert.match(ui, /\.auth-points-preview small/);
  assert.match(ui, /authPointsHistory/);
  assert.match(ui, /gorizont:points-updated/);
  assert.match(apiClient, /myTransactions\(/);
});


test("Yandex auth UI does not report login success when the API session cannot be restored", () => {
  assert.match(ui, /const sessionUser = await api\.me\(\)/);
  assert.doesNotMatch(ui, /use safe login payload/);
  assert.match(ui, /Вход выполнен, но сессию не удалось восстановить/);
});

test("Yandex auth restoration clears a session only after confirmed 401", () => {
  assert.match(ui, /if \(error\?\.status === 401\)\s*\{\s*api\.clearLocalAuthState\(\)/);
  assert.match(ui, /Данные входа сохранены/);
  const restore = ui.slice(ui.lastIndexOf("async function restoreSession()"));
  assert.doesNotMatch(restore, /catch\s*\{\s*api\.clearLocalAuthState/);
});


test("Yandex profile temporarily hides achievements and friends without background social API reads", () => {
  assert.match(html, /profile-section-tabs[^>]*hidden/);
  assert.match(html, /data-profile-panel="achievements"[^>]*hidden inert/);
  assert.match(html, /data-profile-panel="friends"[^>]*hidden inert/);
  assert.doesNotMatch(html, /src="social-entry\.js/);
  assert.match(ui, /const allowed = \["balance"\]/);
  assert.doesNotMatch(ui, /void loadOwnAchievements\(\)/);
  assert.doesNotMatch(ui, /gorizont:achievement-unlocked/);
  assert.match(ui, /async function loadOwnAchievements/);
  assert.match(apiClient, /myAchievements\(\)/);
});

test("Yandex wallet translates technical game keys even when transaction rows include dates", () => {
  assert.match(ui, /const match = raw\.match\(\/\^Награда за игру:/);
  assert.match(ui, /character_builder: "Собери персонажа"/);
  assert.match(ui, /gameNames\[match\[1\]\]/);
});
test("registration requires a parent or participant email and submits it to Yandex", () => {
  assert.match(html, /name="email" type="email"[^>]*required/);
  assert.match(ui, /email: String/);
  assert.match(apiClient, /register\(details\)/);
});

test("password reset page asks for the new password twice and consumes the reset token", async () => {
  const page = await (await import("node:fs/promises")).readFile(new URL("./reset-password.html", import.meta.url), "utf8");
  assert.match(page, /name="password"/);
  assert.match(page, /name="confirm"/);
  assert.match(page, /api\.completePasswordReset/);
  assert.match(page, /history\.replaceState/);
});


test("password recovery form submits identity details directly to the Yandex admin reset queue", () => {
  assert.match(ui, /function showPasswordResetForm/);
  assert.match(ui, /\["username", "Логин аккаунта"/);
  assert.match(ui, /\["full_name", "Имя и фамилия"/);
  assert.match(ui, /\["nickname", "Игровой ник"/);
  assert.match(ui, /api\.requestPasswordReset\(details\)/);
  assert.match(apiClient, /rawRequest\("\/auth\/password-reset-requests"/);
  assert.doesNotMatch(ui, /обратись к администрации лагеря и сообщи свой логин/);
});

test("music player shows volume percentage while dragging and opens expanded on page load", () => {
  assert.match(soundPlayer, /let expanded = true/);
  assert.match(soundPlayer, /addEventListener\('input',[\s\S]*?hspVolumeValue'\)\.textContent=Math\.round\(volume\*100\)\+'%'/);
});
