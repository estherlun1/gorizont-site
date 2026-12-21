import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const html = await readFile(new URL("./character/index.html", import.meta.url), "utf8");
const api = await readFile(new URL("./api-client.js", import.meta.url), "utf8");
const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
assert.ok(match, "character builder module must exist");
const script = match[1];

test("character builder selects the Yandex API only in the same-tab Yandex preview", () => {
  assert.match(script, /import \{ api \} from "\.\.\/api-client\.js"/);
  assert.match(script, /sessionStorage\.getItem\("gorizont-auth-backend-preview"\) === "yandex"/);
  assert.match(script, /USE_YANDEX \? Promise\.resolve\(null\) : import\("https:\/\/esm\.sh\/\@supabase/);
});

test("Yandex avatar save authenticates by session and stores WebP through Avatar Function API", () => {
  assert.match(script, /const current = await api\.me\(\)/);
  assert.match(script, /const uploaded = await api\.uploadAvatar\(blob\)/);
  assert.match(script, /await api\.updateAvatarConfig\(avatarConfig\)/);
  assert.match(script, /current\.participant\.avatar_config/);
  assert.match(script, /window\.location\.href = '\.\.\/index\.html\?auth_backend=yandex&auth=login'/);
});

test("Yandex avatar restore reads the saved participant avatar_config from App API", () => {
  assert.match(script, /if \(USE_YANDEX\) \{\s*const current = await api\.me\(\);\s*if \(!current\?\.participant\?\.id\) return;\s*config = current\.participant\.avatar_config;/);
});

test("legacy Supabase avatar flow remains lazy and is not initialized in Yandex preview", () => {
  assert.match(script, /supabaseReady = USE_YANDEX \? Promise\.resolve\(null\) : import/);
  assert.match(script, /supabase\.storage\.from\('participant-avatars'\)\.upload/);
  assert.match(script, /if \(USE_YANDEX\) \{[\s\S]*?api\.uploadAvatar/);
  assert.match(api, /async uploadAvatar\(blob\)/);
  assert.match(api, /async updateAvatarConfig\(avatarConfig\)/);
});

test("character builder inline module has valid JavaScript syntax", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gorizont-character-"));
  const file = join(dir, "character.mjs");
  try {
    await writeFile(file, script, "utf8");
    const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
