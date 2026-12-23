import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("./index.html", import.meta.url), "utf8");

test("hero uses a responsive picture so desktop and mobile do not both download", () => {
  const match = html.match(/<picture class="hero-art-picture">([\s\S]*?)<\/picture>/);
  assert.ok(match, "hero picture wrapper must exist");
  assert.match(match[1], /<source media="\(max-width: 600px\)" srcset="assets\/mobile-hero\.webp">/);
  assert.match(match[1], /<img class="layer bg" id="bg" src="assets\/hero-cover\.webp"/);
  assert.equal((match[1].match(/<img\b/g) || []).length, 1, "picture must have one fallback image");
  assert.doesNotMatch(html, /class="mobile-hero-art"/, "the duplicate eager mobile hero image must be removed");
});

test("hero keeps the primary visual high priority and non-critical camp scenes lazy", () => {
  const hero = html.match(/<picture class="hero-art-picture">([\s\S]*?)<\/picture>/)?.[1] ?? "";
  assert.match(hero, /fetchpriority="high"/);
  assert.match(html, /class="camp-layer camp-bg"[^>]*loading="lazy"/);
  assert.match(html, /class="map-bg"[^>]*loading="lazy"/);
});
