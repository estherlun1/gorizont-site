import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

async function htmlFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await htmlFiles(path));
    else if (entry.isFile() && entry.name.endsWith(".html")) files.push(path);
  }
  return files;
}

test("HTML markup contains no literal escaped newline text", async () => {
  const files = await htmlFiles(fileURLToPath(new URL(".", import.meta.url)));
  const failures = [];
  for (const file of files) {
    const source = await readFile(file, "utf8");
    const markup = source
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "");
    if (/\\n/.test(markup)) failures.push(file);
  }
  assert.deepEqual(failures, [], "Replace literal \\n text in HTML markup with actual line breaks");
});
