import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = name => readFile(new URL("./" + name, import.meta.url), "utf8");
const [html, albumPage, legendsPage, supportEntry, notifyEntry, supportUi, notificationsUi, adminUi, achievementTracker, achievementCatalog, soundPlayer] = await Promise.all([
  read("index.html"),
  read("album.html"),
  read("legends-new.html"),
  read("developer-requests-entry.js"),
  read("notifications-entry.js"),
  read("developer-requests-yandex.js"),
  read("notifications-yandex.js"),
  read("admin-yandex.html"),
  read("achievement-tracker-yandex.js"),
  read("achievement-catalog.js"),
  read("sound-player.js"),
]);

test("main page routes support and notifications to Yandex only in the full-site test branch", () => {
  assert.match(html, /developer-requests-entry\.js/);
  assert.match(html, /notifications-entry\.js/);
  assert.match(supportEntry, /yandex-test-mode\.js/);
  assert.match(supportEntry, /developer-requests-yandex\.js/);
  assert.doesNotMatch(supportEntry, /developer-requests\.js/);
  assert.match(notifyEntry, /yandex-test-mode\.js/);
  assert.match(notifyEntry, /notifications-yandex\.js/);
  assert.doesNotMatch(notifyEntry, /notifications\.js/);
  for (const [pageName, page] of [["album", albumPage], ["legends", legendsPage]]) {
    assert.ok(page.includes("notifications-entry.js"), pageName + " must use Yandex-only notification router");
    assert.ok(!page.includes('src="./notifications.js'), pageName + " must not bypass Yandex preview router");
  }
});

test("Yandex support UI uses the Yandex support API and has no Supabase dependency", () => {
  assert.match(supportUi, /import \{ api \} from "\.\/api-client\.js"/);
  assert.match(supportUi, /api\.supportRequests\(/);
  assert.match(supportUi, /api\.submitSupportRequest\(/);
  assert.match(supportUi, /gorizont:auth-changed/);
  assert.doesNotMatch(supportUi, /supabase|createClient|functions\/v1/i);
  assert.doesNotThrow(() => new vm.Script(supportUi.replace(/^import .*?;\s*/m, ""), { filename: "developer-requests-yandex.js" }));
});

test("Yandex notification UI uses Yandex API and listens for auth changes", () => {
  assert.match(notificationsUi, /import \{ api \} from "\.\/api-client\.js"/);
  assert.match(notificationsUi, /api\.notifications\(/);
  assert.match(notificationsUi, /api\.notificationPreferences\(/);
  assert.match(notificationsUi, /gorizont:auth-changed/);
  assert.doesNotMatch(notificationsUi, /supabase|createClient|functions\/v1/i);
});

test("site access guard uses Yandex policy only in the full-site test branch", async () => {
  const [router, legacy, yandex] = await Promise.all([
    read("site-access-guard.js"),
    read("site-access-guard-supabase.js"),
    read("site-access-guard-yandex.js"),
  ]);
  assert.match(router, /yandex-test-mode\.js/);
  assert.match(router, /site-access-guard-yandex\.js/);
  assert.doesNotMatch(router, /site-access-guard-supabase\.js/);
  assert.match(yandex, /api\.siteAccess\(/);
  assert.match(yandex, /api\.me\(/);
  assert.match(yandex, /closed_profile/);
  assert.doesNotMatch(yandex, /winter_test/);
  assert.match(yandex, /open_all/);
  assert.match(yandex, /\["admin", "creator"\]/);
  assert.doesNotMatch(yandex, /supabase|functions\/v1|createClient/i);
  assert.match(legacy, /site-access-status/);
});

test("seasonal appearance is managed independently from site access", async () => {
  const [admin, api, theme] = await Promise.all([read("admin-yandex.html"), read("api-client.js"), read("site-seasonal-theme.js")]);
  assert.match(admin, /data-season="winter"/);
  assert.match(admin, /data-season="summer"/);
  assert.match(api, /adminSetSiteAppearance/);
  assert.match(theme, /api\.siteAppearance/);
});

test("Yandex admin supports request status changes and replies", () => {
  assert.match(adminUi, /id="supportPanel"/);
  assert.match(adminUi, /api\.adminSupportRequests\(/);
  assert.match(adminUi, /api\.adminUpdateSupportRequest\(/);
  assert.match(adminUi, /api\.adminReplyToSupportRequest\(/);
});


test("campfire button explicitly records its achievement despite stopping click propagation", () => {
  const fireHandler = html.match(/fireHotspot\.addEventListener\('click',[\s\S]*?\n    \}\);/);
  assert.ok(fireHandler, "campfire click handler must exist");
  assert.match(fireHandler[0], /e\.stopPropagation\(\)/);
  assert.match(fireHandler[0], /GorizontAchievements\?\.track\(["']fires_button_clicked["']\)/);
  assert.match(achievementCatalog, /makeAchievement\("curiosity_fires"[\s\S]*?"fires_button_clicked"/);
});


test("achievement events survive a temporary /auth/me failure for an already known account", () => {
  assert.match(achievementTracker, /currentParticipantId\(api\.getCurrentUser\?\.\(\)\) \|\| storedParticipantId\(\)/);
  assert.match(achievementTracker, /Действие сохранено\. Достижение проверится автоматически/);
  assert.match(achievementTracker, /gorizont:auth-changed/);
});


test("support dialog accepts the wrapped auth-change payload and stays open during transient /auth/me errors", async () => {
  assert.match(supportUi, /event\.detail\?\.user \?\? event\.detail/);
  assert.match(supportUi, /catch \(error\) \{[\s\S]*?Keep the dialog state untouched/);
  assert.doesNotMatch(supportUi, /catch \{\s*identity = null;\s*setVisible\(false\);/);
});


test("sound player declares expanded state as executable code and binds its controls", () => {
  assert.match(soundPlayer, /let expanded = true;/);
  assert.doesNotMatch(soundPlayer, /manually\\\\n\s*let expanded/);
  assert.match(soundPlayer, /expandButton\.addEventListener\('click'/);
  assert.match(soundPlayer, /playButton\.addEventListener\('click'/);
  assert.match(soundPlayer, /root\.querySelector\('#hspBar'\)\.addEventListener\('click'/);
});
