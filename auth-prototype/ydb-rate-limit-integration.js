import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { createYdbAuthRepository } from "./ydb-repository.js";

const connectionString = process.env.YDB_CONNECTION_STRING;
if (!connectionString || !process.env.YDB_ACCESS_TOKEN_CREDENTIALS) {
  throw new Error("YDB integration credentials are required");
}

const credentialsProvider = new EnvironCredentialsProvider(connectionString);
const driver = new Driver(connectionString, {
  credentialsProvider,
  secureOptions: credentialsProvider.secureOptions,
});
const sql = query(driver);
const bucketHash = randomBytes(32).toString("hex");
const windowStart = new Date();
const repository = createYdbAuthRepository(sql);

try {
  await driver.ready();
  const results = await Promise.all(
    Array.from({ length: 24 }, () => repository.consumeRateLimit({
      bucket_hash: bucketHash,
      window_start: windowStart,
    })),
  );
  assert.deepEqual([...results].sort((a, b) => a - b), Array.from({ length: 24 }, (_, i) => i + 1));
  const rows = await sql`
    SELECT request_count FROM auth_rate_limits
    WHERE bucket_hash = ${bucketHash} AND window_start = ${windowStart}
    LIMIT 1
  `;
  assert.equal(Number(rows?.[0]?.[0]?.request_count), 24);
  console.log(JSON.stringify({
    integration: "passed",
    concurrent_requests: 24,
    unique_atomic_counts: 24,
    final_counter: 24,
    synthetic_bucket_only: true,
  }));
} finally {
  try {
    await sql`DELETE FROM auth_rate_limits
      WHERE bucket_hash = ${bucketHash} AND window_start = ${windowStart}`;
  } finally {
    await driver.close();
  }
}
