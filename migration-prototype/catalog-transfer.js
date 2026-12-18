import pg from "pg";
import dns from "node:dns";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import {
  Uuid, UuidType, Bool, Int32, Text, TextType,
  Date as YdbDate, DateType, Timestamp
} from "@ydbjs/value/primitive";
import { Optional } from "@ydbjs/value/optional";
import { Struct } from "@ydbjs/value/struct";
import { List, ListType } from "@ydbjs/value/list";

const projectRef = process.env.SUPABASE_PROJECT_REF;
const poolerHost = process.env.SUPABASE_POOLER_HOST;
const dbToken = process.env.SUPABASE_DB_TOKEN;
const ca = process.env.SUPABASE_CA_CERT;
const ydbConnectionString = process.env.YDB_CONNECTION_STRING;
const ydbToken = process.env.YDB_ACCESS_TOKEN_CREDENTIALS;
for (const [name, value] of Object.entries({
  SUPABASE_PROJECT_REF: projectRef, SUPABASE_POOLER_HOST: poolerHost,
  SUPABASE_DB_TOKEN: dbToken, SUPABASE_CA_CERT: ca,
  YDB_CONNECTION_STRING: ydbConnectionString, YDB_ACCESS_TOKEN_CREDENTIALS: ydbToken,
})) if (!value) throw new Error(name + " is required");

dns.setDefaultResultOrder("ipv4first");
const source = new pg.Client({
  host: poolerHost, port: 5432,
  user: "supabase_read_only_user." + projectRef,
  password: dbToken, database: "postgres", options: "-c jit=true",
  ssl: { rejectUnauthorized: true, servername: poolerHost, ca },
  connectionTimeoutMillis: 15000, statement_timeout: 20000,
});
const credentialsProvider = new EnvironCredentialsProvider(ydbConnectionString);
const driver = new Driver(ydbConnectionString, {
  credentialsProvider, secureOptions: credentialsProvider.secureOptions,
});
const catalog = [
  { name: "camp_sessions", sql: "SELECT id, name, start_date, end_date, status, created_at FROM public.camp_sessions ORDER BY id" },
  { name: "games", sql: "SELECT id, slug, name, description, reward_points, is_active, created_at FROM public.games ORDER BY id" },
  { name: "achievements", sql: "SELECT id, code, name, description, reward_points, is_active, category, icon_path, is_secret, hint, sort_order, criteria FROM public.achievements ORDER BY id" },
  { name: "products", sql: "SELECT id, name, description, price_points, stock_quantity, is_active, created_at FROM public.products ORDER BY id" },
  { name: "nickname_blocklist", sql: "SELECT id, term, created_at FROM public.nickname_blocklist ORDER BY id" },
  { name: "site_access_settings", sql: "SELECT id, mode, updated_at, updated_by FROM public.site_access_settings ORDER BY id" },
];

const asTimestamp = value => value == null ? null : new Timestamp(new Date(value));
const asDate = value => value == null ? null : new YdbDate(new Date(value));
const asOptionalText = value => value == null ? new Optional(null, new TextType()) : new Optional(new Text(value));
const asOptionalUuid = value => value == null ? new Optional(null, new UuidType()) : new Optional(new Uuid(String(value)));
const asOptionalDate = value => value == null ? new Optional(null, new DateType()) : new Optional(asDate(value));

async function readTargetCounts(sql) {
  const [rows] = await sql`
    SELECT "camp_sessions" AS table_name, COUNT(*) AS row_count FROM camp_sessions
    UNION ALL SELECT "games", COUNT(*) FROM games
    UNION ALL SELECT "achievements", COUNT(*) FROM achievements
    UNION ALL SELECT "products", COUNT(*) FROM products
    UNION ALL SELECT "nickname_blocklist", COUNT(*) FROM nickname_blocklist
    UNION ALL SELECT "site_access_settings", COUNT(*) FROM site_access_settings
  `;
  return Object.fromEntries(rows.map(row => [row.table_name, Number(row.row_count)]));
}

function makeTypedBatch(table, rows) {
  if (!rows.length) return null;
  let structs;
  switch (table) {
    case "camp_sessions":
      structs = rows.map(row => new Struct({
        id: new Uuid(row.id), name: new Text(row.name),
        start_date: asOptionalDate(row.start_date), end_date: asOptionalDate(row.end_date),
        status: new Text(row.status), created_at: asTimestamp(row.created_at),
      }));
      break;
    case "games":
      structs = rows.map(row => new Struct({
        id: new Uuid(row.id), slug: new Text(row.slug), name: new Text(row.name),
        description: asOptionalText(row.description), reward_points: new Int32(row.reward_points),
        is_active: new Bool(row.is_active), created_at: asTimestamp(row.created_at),
      }));
      break;
    case "achievements":
      structs = rows.map(row => new Struct({
        id: new Uuid(row.id), code: new Text(row.code), name: new Text(row.name),
        description: asOptionalText(row.description), reward_points: new Int32(row.reward_points),
        is_active: new Bool(row.is_active), category: new Text(row.category),
        icon_path: asOptionalText(row.icon_path), is_secret: new Bool(row.is_secret),
        hint: asOptionalText(row.hint), sort_order: new Int32(row.sort_order),
        criteria: new Text(JSON.stringify(row.criteria ?? {})),
      }));
      break;
    case "products":
      structs = rows.map(row => new Struct({
        id: new Uuid(row.id), name: new Text(row.name),
        description: asOptionalText(row.description), price_points: new Int32(row.price_points),
        stock_quantity: new Int32(row.stock_quantity), is_active: new Bool(row.is_active),
        created_at: asTimestamp(row.created_at),
      }));
      break;
    case "nickname_blocklist":
      structs = rows.map(row => new Struct({
        id: new Uuid(row.id), term: new Text(row.term), created_at: asTimestamp(row.created_at),
      }));
      break;
    case "site_access_settings":
      structs = rows.map(row => new Struct({
        id: new Bool(row.id), mode: new Text(row.mode),
        updated_at: asTimestamp(row.updated_at), updated_by: asOptionalUuid(row.updated_by),
      }));
      break;
    default: throw new Error("Unsupported catalog table");
  }
  return new List(structs, new ListType(structs[0].type));
}

async function probeBatch(sql, table, batch, expectedCount) {
  const encoded = batch.encode();
  if ((encoded.items?.length ?? -1) !== expectedCount) {
    throw new Error("Local batch encoding row-count mismatch for " + table);
  }
  const [sets] = await sql`SELECT COUNT(*) AS row_count FROM AS_TABLE(${batch})`;
  const actualCount = Number(sets?.[0]?.row_count ?? -1);
  if (actualCount !== expectedCount) throw new Error("AS_TABLE probe count mismatch for " + table);
}

async function insertCatalogBatch(tx, table, batch) {
  switch (table) {
    case "camp_sessions":
      return tx`INSERT INTO camp_sessions (id, name, start_date, end_date, status, created_at)
        SELECT id, name, start_date, end_date, status, created_at FROM AS_TABLE(${batch})`;
    case "games":
      return tx`INSERT INTO games (id, slug, name, description, reward_points, is_active, created_at)
        SELECT id, slug, name, description, reward_points, is_active, created_at FROM AS_TABLE(${batch})`;
    case "achievements":
      return tx`INSERT INTO achievements
        (id, code, name, description, reward_points, is_active, category, icon_path, is_secret, hint, sort_order, criteria)
        SELECT id, code, name, description, reward_points, is_active, category, icon_path, is_secret, hint, sort_order, criteria
        FROM AS_TABLE(${batch})`;
    case "products":
      return tx`INSERT INTO products (id, name, description, price_points, stock_quantity, is_active, created_at)
        SELECT id, name, description, price_points, stock_quantity, is_active, created_at FROM AS_TABLE(${batch})`;
    case "nickname_blocklist":
      return tx`INSERT INTO nickname_blocklist (id, term, created_at)
        SELECT id, term, created_at FROM AS_TABLE(${batch})`;
    case "site_access_settings":
      return tx`INSERT INTO site_access_settings (id, mode, updated_at, updated_by)
        SELECT id, mode, updated_at, updated_by FROM AS_TABLE(${batch})`;
    default: throw new Error("Unsupported catalog table");
  }
}

let sourceConnected = false;
let ydbConnected = false;
let stage = "initialize";
try {
  stage = "connect to Supabase";
  await source.connect();
  sourceConnected = true;
  stage = "connect to YDB";
  await driver.ready();
  ydbConnected = true;
  const sql = query(driver);

  const datasets = {};
  const sourceCounts = {};
  const batches = {};
  for (const item of catalog) {
    stage = "read source table " + item.name;
    const result = await source.query(item.sql);
    datasets[item.name] = result.rows;
    sourceCounts[item.name] = result.rowCount;
    stage = "build typed batch " + item.name;
    batches[item.name] = makeTypedBatch(item.name, result.rows);
  }

  stage = "check all YDB target tables are empty";
  const before = await readTargetCounts(sql);
  for (const item of catalog) {
    if ((before[item.name] ?? 0) !== 0) throw new Error("Target table is not empty: " + item.name);
  }

  stage = "read-only AS_TABLE parameter probes";
  for (const item of catalog) {
    if (!batches[item.name]) continue;
    stage = "probe AS_TABLE " + item.name;
    await probeBatch(sql, item.name, batches[item.name], sourceCounts[item.name]);
    console.log("AS_TABLE type probe passed:", item.name, "rows:", sourceCounts[item.name]);
  }

  stage = "insert catalog batches in one transaction";
  await sql.begin(async tx => {
    for (const item of catalog) {
      if (!batches[item.name]) continue;
      stage = "insert target table " + item.name;
      await insertCatalogBatch(tx, item.name, batches[item.name]);
      console.log("Inserted catalog batch:", item.name, "rows:", sourceCounts[item.name]);
    }
  });

  stage = "verify all YDB target counts";
  const after = await readTargetCounts(sql);
  const totalRows = Object.values(sourceCounts).reduce((sum, count) => sum + count, 0);
  for (const item of catalog) {
    if ((after[item.name] ?? 0) !== sourceCounts[item.name]) throw new Error("Row-count verification failed for " + item.name);
  }

  console.log(JSON.stringify({
    catalog_transfer: "passed", tables: catalog.length, rows: totalRows,
    row_counts: after, target: "isolated gorizont-test",
    source_mode: "Supabase JIT read-only",
    batch_queries: catalog.filter(item => sourceCounts[item.name] > 0).length,
    overwrite: false,
  }));
} catch (error) {
  const sanitize = value => String(value ?? "")
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "[uuid]")
    .replace(/'[^']*'/g, "'[value]'")
    .replace(/\b\d+\b/g, "[number]")
    .slice(0, 240);
  const nestedIssues = [];
  const visit = (issue, depth = 0) => {
    if (!issue || depth > 3) return;
    nestedIssues.push({ code: issue.issueCode ?? issue.code ?? null, severity: issue.severity ?? null, message: sanitize(issue.message) });
    for (const child of issue.issues ?? []) visit(child, depth + 1);
  };
  for (const issue of error?.issues ?? error?.cause?.issues ?? []) visit(issue);
  console.error("Catalog transfer failed at stage:", stage,
    "error:", error?.name ?? "Error", error?.code ?? error?.cause?.code ?? "no-code",
    "diagnostic:", sanitize(error?.cause?.message ?? error?.message),
    "stack:", String(error?.stack ?? "").split("\n").slice(0, 7).map(sanitize).join(" | "),
    "issues:", JSON.stringify(nestedIssues));
  process.exitCode = 1;
} finally {
  if (sourceConnected) await source.end().catch(() => {});
  if (ydbConnected) {
    try { await driver.close(); } catch { /* best-effort cleanup */ }
  }
}
