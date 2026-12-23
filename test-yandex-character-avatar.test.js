import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const html = await readFile(new URL("./character/index.html", import.meta.url), "utf8");
const api = await readFile(new URL("./api-client.js", import.meta.url), "utf8");
const match = html.match(/<script type="module">([\\s\\S]*?)<\\/script>/);
assert.ok(match, "character builder module must exist");
const script = match[1];

test("character builder is Yandex-only and does not initialize a legacy backend", () => {
  assert.match(script, /import \\{ api \\} from "\\.\\.\\/api-client\\.js"/);
  assert.match(script, /import \\{ getYandexGameRewards \\}/);
  assert.doesNotMatch(script, /supabase|createClient|esm\\.sh\\/@supabase|USE_YANDEX/i);
  assert.doesNotMatch(html, /SUPABASE_URL|SUPABASE_ANON_KEY/i);
});

test("Yandex avatar save authenticates by session and stores WebP through Avatar Function API", () => {
  assert.match(script, /const current = await api\\.me\\(\\)/);
  assert.match(script, /const uploaded = await api\\.uploadAvatar\\(blob\\)/);
  assert.match(script, /await api\\.updateAvatarConfig\\(avatarConfig\\)/);
  assert.match(script, /current\\?\\.participant\\?\\.avatar_config/);
  assert.match(api, /async uploadAvatar\\(blob\\)/);
  assert.match(api, /async updateAvatarConfig\\(avatarConfig\\)/);
  assert.match(script, /blob\\.type!=='image\\/webp'/);
});

test("saved avatar and personality are restored from the Yandex participant profile", () => {
  assert.match(script, /async function restoreSavedAvatar\\(\\)/);
  assert.match(script, /const current = await api\\.me\\(\\)/);
  assert.match(script, /const config = current\\.participant\\.avatar_config/);
  assert.match(script, /config\\.personality/);
  assert.match(script, /config\\.character/);
});

test("character completion reward and avatar achievement use the Yandex reward adapter", () => {
  assert.match(script, /getYandexGameRewards\\(\\)/);
  assert.match(script, /rewards\\.complete\\('character_builder'/);
  assert.match(script, /GorizontAchievements\\?\\.track\\('avatar_saved'\\)/);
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
