import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const [html, legacyAdminHtml, apiClient, handler, authRepository, economyRepository] = await Promise.all([
  readFile(new URL("./admin-yandex.html", import.meta.url), "utf8"),
  readFile(new URL("./admin.html", import.meta.url), "utf8"),
  readFile(new URL("./api-client.js", import.meta.url), "utf8"),
  readFile(new URL("./auth-prototype/http-handler.js", import.meta.url), "utf8"),
  readFile(new URL("./auth-prototype/ydb-repository.js", import.meta.url), "utf8"),
  readFile(new URL("./economy-prototype/ydb-economy-repository.js", import.meta.url), "utf8"),
]);

test("legacy admin URL redirects only inside the explicit Yandex preview", () => {
  const opening = legacyAdminHtml.indexOf("<script>");
  const closing = legacyAdminHtml.indexOf("</script>", opening);
  assert.ok(opening >= 0 && closing > opening, "early preview routing script exists");
  const source = legacyAdminHtml.slice(opening + "<script>".length, closing);
  const run = (search, storedBackend) => {
    const navigations = [];
    const location = {
      search,
      href: "https://gorizont-camp.marp200383.workers.dev/admin.html" + search,
      replace(value) { navigations.push(value); },
    };
    const storage = { getItem() { return storedBackend; } };
    vm.runInNewContext(source, { URLSearchParams, URL, location, sessionStorage: storage });
    return navigations;
  };
  assert.match(source, /auth_backend/);
  assert.match(source, /gorizont-auth-backend-preview/);
  assert.deepEqual(run("?auth_backend=yandex", null), [
    "https://gorizont-camp.marp200383.workers.dev/admin-yandex.html?auth_backend=yandex",
  ]);
  assert.deepEqual(run("", "yandex"), [
    "https://gorizont-camp.marp200383.workers.dev/admin-yandex.html",
  ]);
  assert.deepEqual(run("", null), []);
  assert.ok(legacyAdminHtml.includes("createClient"), "legacy Supabase admin remains for production");
});
test("Yandex admin page module parses", () => {
  const match = html.match(/<script type="module">([\s\S]*?)<\/script>/i);
  assert.ok(match, "module script exists");
  const source = match[1].replace(/^\s*import\s+\{\s*api\s*\}\s+from\s+["']\.\/api-client\.js["'];?\s*/m, "");
  assert.match(source, /api\.adminParticipants\(/);
  assert.doesNotThrow(() => new vm.Script(source, { filename: "admin-yandex.inline.js" }));
});

test("admin page uses only the Yandex API adapter", () => {
  assert.match(html, /import \{ api \} from ["']\.\/api-client\.js["']/);
  const moduleSource = html.match(/<script type="module">([\s\S]*?)<\/script>/i)?.[1] ?? "";
  assert.doesNotMatch(moduleSource, /supabase|createClient/i);
  for (const method of [
    "login", "me", "logout", "adminParticipants", "adminSetParticipantRole",
    "adminSiteAccess", "adminSetSiteAccess", "adminAwardPoints",
    "adminDeductPoints", "adminPointTransactions", "adminPasswordResetRequests",
    "adminProcessPasswordResetRequest",
  ]) {
    assert.match(apiClient, new RegExp("\\b" + method + "\\s*\\("), "API method " + method + " exists");
  }
});

test("admin page routes and request fields match the server handler", () => {
  for (const route of [
    "/auth/login", "/auth/me", "/auth/logout", "/admin/participants",
    "/admin/participants/role", "/site/access/admin",
    "/economy/admin/award", "/economy/admin/penalty", "/economy/admin/transactions",
    "/auth/admin/password-reset-requests",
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
  for (const field of ["participants", "is_admin", "staff_role", "balance", "winter_test_balance"]) {
    assert.ok(economyRepository.includes(field), "economy repository provides " + field);
    assert.ok(html.includes(field), "admin page consumes " + field);
  }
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
