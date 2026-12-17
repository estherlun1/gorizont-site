import assert from "node:assert/strict";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { createYdbAuthRepository } from "./ydb-repository.js";

const connectionString = process.env.YDB_CONNECTION_STRING;
if (!connectionString) throw new Error("YDB_CONNECTION_STRING is required");
if (!process.env.YDB_ACCESS_TOKEN_CREDENTIALS) throw new Error("YDB_ACCESS_TOKEN_CREDENTIALS is required");

const credentialsProvider = new EnvironCredentialsProvider(connectionString);
const driver = new Driver(connectionString, {
  credentialsProvider,
  secureOptions: credentialsProvider.secureOptions,
});
try {
  await driver.ready();
  const sql = query(driver);
  const repository = createYdbAuthRepository(sql);
  const account = await repository.findAccountByUsername("__gorizont_auth_adapter_probe_no_account__");
  const session = await repository.findSessionByTokenHash("0".repeat(64));
  assert.equal(account, null);
  assert.equal(session, null);
  const [counts] = await sql`
    SELECT
      (SELECT COUNT(*) FROM auth_sessions) AS sessions_count,
      (SELECT COUNT(*) FROM accounts) AS accounts_count,
      (SELECT COUNT(*) FROM participants) AS participants_count,
      (SELECT COUNT(*) FROM staff_profiles) AS staff_count
  `;
  const row = counts?.[0];
  assert.ok(row, "YDB count query returned no result row");
  console.log(JSON.stringify({
    adapter: "connected", read_only_probes: "passed",
    sessions_count: String(row.sessions_count),
    accounts_count: String(row.accounts_count),
    participants_count: String(row.participants_count),
    staff_count: String(row.staff_count),
  }));
} finally {
  await driver.close();
}
