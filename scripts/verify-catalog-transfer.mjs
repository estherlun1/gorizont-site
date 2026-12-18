import { createHash } from "node:crypto";
import pg from "pg";
import dns from "node:dns";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";

const env = {
  projectRef: process.env.SUPABASE_PROJECT_REF,
  poolerHost: process.env.SUPABASE_POOLER_HOST,
  dbToken: process.env.SUPABASE_DB_TOKEN,
  ca: process.env.SUPABASE_CA_CERT,
  ydbConnectionString: process.env.YDB_CONNECTION_STRING,
  ydbToken: process.env.YDB_ACCESS_TOKEN_CREDENTIALS,
};
for (const [name, value] of Object.entries(env)) {
  if (!value) throw new Error(name + " is required");
}
dns.setDefaultResultOrder("ipv4first");

const source = new pg.Client({
  host: env.poolerHost,
  port: 5432,
  user: "supabase_read_only_user." + env.projectRef,
  password: env.dbToken,
  database: "postgres",
  options: "-c jit=true",
  ssl: { rejectUnauthorized: true, servername: env.poolerHost, ca: env.ca },
  connectionTimeoutMillis: 15000,
  statement_timeout: 30000,
});
const credentialsProvider = new EnvironCredentialsProvider(env.ydbConnectionString);
const driver = new Driver(env.ydbConnectionString, {
  credentialsProvider,
  secureOptions: credentialsProvider.secureOptions,
});

const tables = [
  {
    name: "camp_sessions",
    key: "id",
    columns: ["id", "name", "start_date", "end_date", "status", "created_at"],
    sourceSql: "SELECT id, name, start_date, end_date, status, created_at FROM public.camp_sessions ORDER BY id",
    targetQuery: sql => sql`SELECT id, name, start_date, end_date, status, created_at FROM camp_sessions ORDER BY id`,
  },
  {
    name: "games",
    key: "id",
    columns: ["id", "slug", "name", "description", "reward_points", "is_active", "created_at"],
    sourceSql: "SELECT id, slug, name, description, reward_points, is_active, created_at FROM public.games ORDER BY id",
    targetQuery: sql => sql`SELECT id, slug, name, description, reward_points, is_active, created_at FROM games ORDER BY id`,
  },
  {
    name: "achievements",
    key: "id",
    columns: ["id", "code", "name", "description", "reward_points", "is_active", "category", "icon_path", "is_secret", "hint", "sort_order", "criteria"],
    sourceSql: "SELECT id, code, name, description, reward_points, is_active, category, icon_path, is_secret, hint, sort_order, criteria FROM public.achievements ORDER BY id",
    targetQuery: sql => sql`SELECT id, code, name, description, reward_points, is_active, category, icon_path, is_secret, hint, sort_order, criteria FROM achievements ORDER BY id`,
  },
  {
    name: "products",
    key: "id",
    columns: ["id", "name", "description", "price_points", "stock_quantity", "is_active", "created_at"],
    sourceSql: "SELECT id, name, description, price_points, stock_quantity, is_active, created_at FROM public.products ORDER BY id",
    targetQuery: sql => sql`SELECT id, name, description, price_points, stock_quantity, is_active, created_at FROM products ORDER BY id`,
  },
  {
    name: "nickname_blocklist",
    key: "id",
    columns: ["id", "term", "created_at"],
    sourceSql: "SELECT id, term, created_at FROM public.nickname_blocklist ORDER BY id",
    targetQuery: sql => sql`SELECT id, term, created_at FROM nickname_blocklist ORDER BY id`,
  },
  {
    name: "site_access_settings",
    key: "id",
    columns: ["id", "mode", "updated_at", "updated_by"],
    sourceSql: "SELECT id, mode, updated_at, updated_by FROM public.site_access_settings ORDER BY id",
    targetQuery: sql => sql`SELECT id, mode, updated_at, updated_by FROM site_access_settings ORDER BY id`,
  },
];

function stableJson(value) {
  if (Array.isArray(value)) return value.map(stableJson);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.keys(value).sort().map(key => [key, stableJson(value[key])])
    );
  }
  return value;
}

function normalizeValue(column, value) {
  if (value === null || value === undefined) return null;
  if (column === "criteria") {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return stableJson(parsed);
  }
  if (column === "start_date" || column === "end_date") {
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    const text = String(value);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : new Date(text).toISOString().slice(0, 10);
  }
  if (column.endsWith("_at")) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error("Unparseable timestamp in " + column);
    return date.toISOString();
  }
  if (column === "id" || column.endsWith("_id") || column === "updated_by") {
    return String(value).toLowerCase();
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}

function canonicalRows(table, rows) {
  return rows.map(row => Object.fromEntries(
    table.columns.map(column => [column, normalizeValue(column, row[column])])
  )).sort((left, right) => String(left[table.key]).localeCompare(String(right[table.key])));
}

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

let sourceConnected = false;
let ydbConnected = false;
let stage = "initialize";
try {
  stage = "connect to Supabase read-only JIT session";
  await source.connect();
  sourceConnected = true;

  stage = "connect to isolated YDB test target";
  await driver.ready();
  ydbConnected = true;
  const sql = query(driver);

  const results = [];
  for (const table of tables) {
    stage = "read source table " + table.name;
    const sourceRows = (await source.query(table.sourceSql)).rows;
    stage = "read YDB table " + table.name;
    const [targetRows] = await table.targetQuery(sql);

    const sourceCanonical = canonicalRows(table, sourceRows);
    const targetCanonical = canonicalRows(table, targetRows);
    const sourceHash = digest(sourceCanonical);
    const targetHash = digest(targetCanonical);
    const match = sourceRows.length === targetRows.length && sourceHash === targetHash;
    const mismatchedColumns = table.columns.filter(column =>
      digest(sourceCanonical.map(row => row[column])) !== digest(targetCanonical.map(row => row[column]))
    );

    results.push({
      table: table.name,
      source_rows: sourceRows.length,
      ydb_rows: targetRows.length,
      content_sha256_match: match,
      source_sha256: sourceHash,
      ydb_sha256: targetHash,
    });
    console.log("Catalog content verification:", table.name,
      "source_rows:", sourceRows.length,
      "ydb_rows:", targetRows.length,
      "sha256_match:", match,
      "mismatched_columns:", mismatchedColumns.length ? mismatchedColumns.join(",") : "none");
  }

  const mismatches = results.filter(result => !result.content_sha256_match);
  if (mismatches.length) {
    console.error("Catalog verification summary: FAILED; mismatched tables:",
      mismatches.map(result => result.table).join(", "));
    process.exitCode = 1;
  } else {
    const total = results.reduce((sum, result) => sum + result.source_rows, 0);
    console.log(JSON.stringify({
      catalog_content_verification: "passed",
      tables_verified: results.length,
      rows_verified: total,
      all_counts_and_sha256_match: true,
      target: "isolated gorizont-test",
      source_access: "Supabase JIT read-only",
      personal_or_auth_data_included: false,
    }));
  }
} catch (error) {
  const clean = value => String(value ?? "")
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "[uuid]")
    .replace(/'[^']*'/g, "'[value]'")
    .replace(/\b\d+\b/g, "[number]")
    .slice(0, 240);
  console.error("Catalog content verification failed at stage:", stage,
    "error:", error?.name ?? "Error",
    "code:", error?.code ?? error?.cause?.code ?? "no-code",
    "diagnostic:", clean(error?.cause?.message ?? error?.message));
  process.exitCode = 1;
} finally {
  if (sourceConnected) await source.end().catch(() => {});
  if (ydbConnected) {
    try { await driver.close(); } catch { /* best-effort cleanup */ }
  }
}
