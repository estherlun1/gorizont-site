import test from "node:test";
import assert from "node:assert/strict";
import { Optional } from "@ydbjs/value/optional";
import { createYdbSupportRepository } from "./ydb-support-repository.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";

function createMockSql() {
  const calls = [];
  const execute = async (strings, values) => {
    const queryText = strings.join(" $ ");
    calls.push({ queryText, values });
    if (queryText.includes("SELECT status FROM participants")) {
      return [[{ status: "active" }]];
    }
    if (queryText.includes("SELECT id FROM developer_requests")) return [[]];
    if (queryText.includes("INSERT INTO developer_requests")) return [[]];
    throw new Error("Unexpected query: " + queryText);
  };
  const sql = (strings, ...values) => execute(strings, values);
  sql.begin = async (_options, callback) => callback(sql);
  return { sql, calls };
}

const input = {
  category: "question",
  topic: "Question from the participant",
  description: "This is a test request with enough details.",
};

test("a support request without an attachment uses an explicit optional YDB text value", async () => {
  const mock = createMockSql();
  const repository = createYdbSupportRepository(mock.sql);
  const result = await repository.submitRequest(input, { userId: USER_ID });

  assert.equal(result.request.attachment_url, null);
  const insert = mock.calls.find(call => call.queryText.includes("INSERT INTO developer_requests"));
  assert.ok(insert);
  assert.ok(insert.values.some(value => value instanceof Optional),
    "nullable attachment_url must use an explicit YDB Optional value");
});

test("a support request with an attachment also binds it as optional text", async () => {
  const mock = createMockSql();
  const repository = createYdbSupportRepository(mock.sql);
  const attachmentUrl = "https://disk.yandex.ru/d/ci-fixture";
  const result = await repository.submitRequest({
    ...input,
    attachment_url: attachmentUrl,
  }, { userId: USER_ID });

  assert.equal(result.request.attachment_url, attachmentUrl);
  const insert = mock.calls.find(call => call.queryText.includes("INSERT INTO developer_requests"));
  assert.ok(insert);
  assert.ok(insert.values.some(value => value instanceof Optional),
    "nullable attachment_url must use an explicit YDB Optional value");
});
