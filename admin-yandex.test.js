import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const [html, legacyAdminHtml, apiClient, handler, authRepository, economyRepository, seasonalSchema] = await Promise.all([
  readFile(new URL("./admin-yandex.html", import.meta.url), "utf8"),
  readFile(new URL("./admin.html", import.meta.url), "utf8"),
  readFile(new URL("./api-client.js", import.meta.url), "utf8"),
  readFile(new URL("./auth-prototype/http-handler.js", import.meta.url), "utf8"),
  readFile(new URL("./auth-prototype/ydb-repository.js", import.meta.url), "utf8"),
  readFile(new URL("./economy-prototype/ydb-economy-repository.js", import.meta.url), "utf8"),
  readFile(new URL("./database/ydb/schema/017_site_appearance_settings.yql", import.meta.url), "utf8"),
]);

test("legacy admin URL redirects to the Yandex-only test admin", () => {
  assert.ok(legacyAdminHtml.includes('http-equiv="refresh" content="0;url=./admin-yandex.html"'));
  assert.ok(legacyAdminHtml.includes('location.replace(new URL("./admin-yandex.html", location.href).toString());'));
  assert.doesNotMatch(legacyAdminHtml, /createClient|SUPABASE_URL|supabase/i);
});

test("Yandex admin page module parses", () => {
  const match = html.match(/<script type="module">([\s\S]*?)<\/script>/i);
  assert.ok(match, "module script exists");
  const source = match[1].replace(/^\s*import\s+.*?;\s*/gm, "");
  assert.match(source, /api\.adminParticipants\(/);
  assert.doesNotThrow(() => new vm.Script(source, { filename: "admin-yandex.inline.js" }));
});

test("admin page uses only the Yandex API adapter", () => {
  assert.match(html, /import \{ api \} from ["\']\.\/api-client\.js\?v=/);
  const moduleSource = html.match(/<script type="module">([\s\S]*?)<\/script>/i)?.[1] ?? "";
  assert.doesNotMatch(moduleSource, /supabase|createClient/i);
  for (const method of [
    "login", "me", "logout", "adminParticipants", "adminSetParticipantRole",
    "adminSiteAccess", "adminSetSiteAccess", "adminAwardPoints",
    "adminDeductPoints", "adminPointTransactions", "adminUpdateParticipantNickname", "adminPasswordResetRequests",
    "adminProcessPasswordResetRequest", "adminCreatePasswordResetLink", "adminUpdateParticipantEmail",
  ]) {
    assert.match(apiClient, new RegExp("\\b" + method + "\\s*\\("), "API method " + method + " exists");
  }
});

test("admin page routes and request fields match the server handler", () => {
  for (const route of [
    "/auth/login", "/auth/me", "/auth/logout", "/admin/participants",
    "/admin/participants/role", "/site/access/admin",
    "/economy/admin/award", "/economy/admin/penalty", "/economy/admin/transactions",
    "/auth/admin/password-reset-requests", "/auth/admin/password-reset-link", "/auth/admin/update-participant-email", "/auth/admin/update-participant-nickname",
  ]) {
    assert.ok(handler.includes(route), "handler contains " + route);
  }
  assert.match(apiClient, /description:\s*details\.description \?\? details\.reason/);
  assert.match(handler, /body\.description/);
  assert.match(handler, /body\.reason/);
});

test("admin session restoration uses the YDB staff profile shape", () => {
  assert.match(authRepository, /return \{ participant: activeParticipant, staff: activeStaff \}/);
  assert.match(html, /const staff=user\.staff\|\|user/);
  assert.match(html, /currentStaff\?\.role===["']admin["']/);
});

test("admin participant and history response fields match repository output", () => {
  for (const field of ["participants", "is_admin", "staff_role", "balance"]) {
    assert.ok(economyRepository.includes(field), "economy repository provides " + field);
    assert.ok(html.includes(field), "admin page consumes " + field);
  }
  assert.match(html, /Нажми «История» для просмотра баланса/);
  assert.match(html, /\["admin","creator"\]\.includes\(currentStaff\?\.role\)/);
  assert.match(economyRepository, /balance: null/);
  assert.doesNotMatch(html, /Зимний тест|Зимний:/);
  assert.doesNotMatch(economyRepository, /winter_test_balance/);
  for (const field of ["transactions", "created_at", "transaction_type", "description", "wallet_type"]) {
    assert.ok(economyRepository.includes(field), "economy repository provides history field " + field);
    assert.ok(html.includes(field), "admin page consumes history field " + field);
  }
});


test("Yandex admin page renders and processes the Auth password reset queue", () => {
  assert.match(html, /id="passwordResetPanel"/);
  assert.match(html, /id="passwordResetRequests"/);
  assert.match(html, /api\.adminPasswordResetRequests\(/);
  assert.match(html, /api\.adminProcessPasswordResetRequest\(/);
  assert.match(html, /issue_temporary_password/);
  assert.match(html, /mark_in_progress/);
  assert.match(html, /navigator\.clipboard\.writeText/);
  assert.match(handler, /password-reset-requests/);
  assert.match(authRepository, /issuePasswordResetRequest/);
});

test("admin session restoration reports transient errors without clearing saved authentication", () => {
  const scriptStart = html.indexOf('<script type="module">');
  const scriptEnd = html.indexOf("</script>", scriptStart);
  const moduleSource = html.slice(scriptStart, scriptEnd);
  assert.match(moduleSource, /async function restoreSession\(\)/);
  assert.match(moduleSource, /Данные входа сохранены/);
  assert.match(moduleSource, /if\(err\?\.status===401\)/);
  assert.doesNotMatch(moduleSource, /catch\{api\.clearLocalAuthState/);
});

test("admin dashboard loads participants and site mode independently", () => {
  const scriptStart = html.indexOf('<script type="module">');
  const scriptEnd = html.indexOf("</script>", scriptStart);
  const moduleSource = html.slice(scriptStart, scriptEnd);
  assert.match(moduleSource, /Promise\.allSettled\(\[/);
  assert.match(moduleSource, /peopleResult\.status==="fulfilled"/);
  assert.match(moduleSource, /modeResult\.status==="fulfilled"/);
});

test("admin actions can adjust staff accounts and manually correct participant nicknames", () => {
  const scriptStart = html.indexOf('<script type="module">');
  const scriptEnd = html.indexOf("</script>", scriptStart);
  const source = html.slice(scriptStart, scriptEnd);
  // Staff rows keep their role selector protected, but still receive the economy actions.
  assert.match(source, /if\(!p\.is_admin\)\{const sel=/);
  assert.match(source, /actions\.append\(actionForm\(p,"award","Начислить"\),actionForm\(p,"penalty","Списать"\),nicknameEditor\(p\)\)/);
  assert.match(source, /amount\.max="1000"/);
  assert.match(source, /function nicknameEditor\(p\)/);
  assert.match(source, /api\.adminUpdateParticipantNickname\(/);
  assert.match(source, /Исправление некорректного ника/);
});

test("admin point adjustments retry transient failures using the same request payload", () => {
  const scriptStart = html.indexOf('<script type="module">');
  const scriptEnd = html.indexOf("</script>", scriptStart);
  const moduleSource = html.slice(scriptStart, scriptEnd);
  assert.match(moduleSource, /async function retryIdempotentAdminMutation\(action\)/);
  assert.match(moduleSource, /retryIdempotentAdminMutation\(\(\)=>type==="award"\?api\.adminAwardPoints\(payload\):api\.adminDeductPoints\(payload\)\)/);
});


test("admin displays the full participant email and creates a one-time reset link", () => {
  assert.match(html, /passwordResetLinkAction\(p\)/);
  assert.match(html, /api\.adminUpdateParticipantEmail/);
  assert.match(html, /api\.adminCreatePasswordResetLink\(p\.id\)/);
  assert.match(html, /reset-password\.html/);
  assert.match(authRepository, /participant_password_reset_tokens/);
  assert.match(economyRepository, /email: asText\(row\.email\)/);
});


test("seasonal appearance controls use the Yandex-backed admin API", () => {
  assert.match(html, /data-season="normal"/);
  assert.match(html, /data-season="winter"/);
  assert.match(html, /data-season="summer"/);
  assert.match(html, /api\.adminSiteAppearance\(/);
  assert.match(html, /api\.adminSetSiteAppearance\(/);
  assert.match(apiClient, /siteAppearance\(\)\s*\{\s*return rawRequest\("\/site\/appearance"\)/);
  assert.match(apiClient, /adminSetSiteAppearance\(season\)\s*\{\s*return rawRequest\("\/site\/appearance\/admin"/);
  assert.match(handler, /\["\/site\/appearance", \["GET"\]\]/);
  assert.match(handler, /\["\/site\/appearance\/admin", \["GET", "POST"\]\]/);
  assert.match(economyRepository, /CREATE TABLE IF NOT EXISTS site_appearance_settings|site_appearance_settings/);
});


test("seasonal appearance table is included in the isolated YDB schema", () => {
  assert.match(seasonalSchema, /CREATE TABLE IF NOT EXISTS site_appearance_settings/);
  assert.match(seasonalSchema, /id Utf8 NOT NULL/);
  assert.match(seasonalSchema, /season Utf8 NOT NULL/);
  assert.match(seasonalSchema, /updated_at Timestamp NOT NULL/);
  assert.match(seasonalSchema, /updated_by Uuid\?/);
  assert.match(seasonalSchema, /PRIMARY KEY \(id\)/);
});
