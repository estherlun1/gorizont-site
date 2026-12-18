import pg from "pg";
import dns from "node:dns";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { Uuid, Date as YdbDate, Timestamp, Text, TextType } from "@ydbjs/value/primitive";
import { Optional } from "@ydbjs/value/optional";

const projectRef = process.env.SUPABASE_PROJECT_REF;
const poolerHost = process.env.SUPABASE_POOLER_HOST;
const dbToken = process.env.SUPABASE_DB_TOKEN;
const ca = process.env.SUPABASE_CA_CERT;
const ydbConnectionString = process.env.YDB_CONNECTION_STRING;
const ydbToken = process.env.YDB_ACCESS_TOKEN_CREDENTIALS;

for (const [name, value] of Object.entries({
  SUPABASE_PROJECT_REF: projectRef,
  SUPABASE_POOLER_HOST: poolerHost,
  SUPABASE_DB_TOKEN: dbToken,
  SUPABASE_CA_CERT: ca,
  YDB_CONNECTION_STRING: ydbConnectionString,
  YDB_ACCESS_TOKEN_CREDENTIALS: ydbToken,
})) {
  if (!value) throw new Error(name + " is required");
}

dns.setDefaultResultOrder("ipv4first");

const source = new pg.Client({
  host: poolerHost,
  port: 5432,
  user: "supabase_read_only_user." + projectRef,
  password: dbToken,
  database: "postgres",
  options: "-c jit=true",
  ssl: { rejectUnauthorized: true, servername: poolerHost, ca },
  connectionTimeoutMillis: 15000,
  statement_timeout: 20000,
});

const credentialsProvider = new EnvironCredentialsProvider(ydbConnectionString);
const driver = new Driver(ydbConnectionString, {
  credentialsProvider,
  secureOptions: credentialsProvider.secureOptions,
});

const catalog = [
  {
    name: "camp_sessions",
    sql: "SELECT id, name, start_date, end_date, status, created_at FROM public.camp_sessions ORDER BY id",
  },
  {
    name: "games",
    sql: "SELECT id, slug, name, description, reward_points, is_active, created_at FROM public.games ORDER BY id",
  },
  {
    name: "achievements",
    sql: "SELECT id, code, name, description, reward_points, is_active, category, icon_path, is_secret, hint, sort_order, criteria FROM public.achievements ORDER BY id",
  },
  {
    name: "products",
    sql: "SELECT id, name, description, price_points, stock_quantity, is_active, created_at FROM public.products ORDER BY id",
  },
  {
    name: "nickname_blocklist",
    sql: "SELECT id, term, created_at FROM public.nickname_blocklist ORDER BY id",
  },
  {
    name: "site_access_settings",
    sql: "SELECT id, mode, updated_at, updated_by FROM public.site_access_settings ORDER BY id",
  },
];

const asUuid = value => value == null ? null : new Uuid(String(value));
const asTimestamp = value => value == null ? null : new Timestamp(new Date(value));
const asDate = value => value == null ? null : new YdbDate(new Date(value));
const asOptionalText = value => value == null
  ? new Optional(null, new TextType())
  : new Optional(new Text(value));
const firstRow = result => result?.[0]?.[0] ?? null;

async function countTarget(sql, table) {
  switch (table) {
    case "camp_sessions": return Number(firstRow(await sql`SELECT COUNT(*) AS row_count FROM camp_sessions`)?.row_count ?? 0);
    case "games": return Number(firstRow(await sql`SELECT COUNT(*) AS row_count FROM games`)?.row_count ?? 0);
    case "achievements": return Number(firstRow(await sql`SELECT COUNT(*) AS row_count FROM achievements`)?.row_count ?? 0);
    case "products": return Number(firstRow(await sql`SELECT COUNT(*) AS row_count FROM products`)?.row_count ?? 0);
    case "nickname_blocklist": return Number(firstRow(await sql`SELECT COUNT(*) AS row_count FROM nickname_blocklist`)?.row_count ?? 0);
    case "site_access_settings": return Number(firstRow(await sql`SELECT COUNT(*) AS row_count FROM site_access_settings`)?.row_count ?? 0);
    default: throw new Error("Unsupported catalog table");
  }
}

async function insertCatalogRow(tx, table, row) {
  switch (table) {
    case "camp_sessions":
      return tx`INSERT INTO camp_sessions (id, name, start_date, end_date, status, created_at)
        VALUES (${new Uuid(row.id)}, ${row.name}, ${asDate(row.start_date)},
                ${asDate(row.end_date)}, ${row.status}, ${asTimestamp(row.created_at)})`;
    case "games":
      return tx`INSERT INTO games (id, slug, name, description, reward_points, is_active, created_at)
        VALUES (${new Uuid(row.id)}, ${row.slug}, ${row.name}, ${asOptionalText(row.description)},
                ${row.reward_points}, ${row.is_active}, ${asTimestamp(row.created_at)})`;
    case "achievements":
      return tx`INSERT INTO achievements
        (id, code, name, description, reward_points, is_active, category, icon_path, is_secret, hint, sort_order, criteria)
        VALUES (${new Uuid(row.id)}, ${row.code}, ${row.name}, ${asOptionalText(row.description)},
                ${row.reward_points}, ${row.is_active}, ${row.category},
                ${row.icon_path}, ${row.is_secret}, ${asOptionalText(row.hint)},
                ${row.sort_order}, ${JSON.stringify(row.criteria ?? {})})`;
    case "products":
      return tx`INSERT INTO products (id, name, description, price_points, stock_quantity, is_active, created_at)
        VALUES (${new Uuid(row.id)}, ${row.name}, ${asOptionalText(row.description)},
                ${row.price_points}, ${row.stock_quantity}, ${row.is_active},
                ${asTimestamp(row.created_at)})`;
    case "nickname_blocklist":
      return tx`INSERT INTO nickname_blocklist (id, term, created_at)
        VALUES (${new Uuid(row.id)}, ${row.term}, ${asTimestamp(row.created_at)})`;
    case "site_access_settings":
      return tx`INSERT INTO site_access_settings (id, mode, updated_at, updated_by)
        VALUES (${row.id}, ${row.mode}, ${asTimestamp(row.updated_at)}, ${asUuid(row.updated_by)})`;
    default:
      throw new Error("Unsupported catalog table");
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
  for (const item of catalog) {
    stage = "read source table " + item.name;
    const result = await source.query(item.sql);
    datasets[item.name] = result.rows;
    sourceCounts[item.name] = result.rowCount;
  }

  // Never overwrite test data. This first proof-of-transfer only loads empty catalog tables.
  for (const item of catalog) {
    stage = "check empty YDB target " + item.name;
    const existing = await countTarget(sql, item.name);
    if (existing !== 0) {
      throw new Error("Target table is not empty: " + item.name);
    }
  }

  stage = "insert catalog transaction";
  await sql.begin(async tx => {
    for (const item of catalog) {
      stage = "insert target table " + item.name;
      for (const row of datasets[item.name]) {
        try {
          await insertCatalogRow(tx, item.name, row);
        } catch (insertError) {
          const sanitize = value => String(value ?? "")
            .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "[uuid]")
            .replace(/'[^']*'/g, "'[value]'")
            .replace(/\b\d+\b/g, "[number]")
            .slice(0, 180);
          const nestedIssues = [];
          const visit = (issue, depth = 0) => {
            if (!issue || depth > 3) return;
            nestedIssues.push({
              code: issue.issueCode ?? issue.code ?? null,
              severity: issue.severity ?? null,
              message: sanitize(issue.message),
            });
            for (const child of issue.issues ?? []) visit(child, depth + 1);
          };
          for (const issue of insertError?.issues ?? insertError?.cause?.issues ?? []) visit(issue);
          console.error("YDB row insert diagnostic:", JSON.stringify({
            table: item.name,
            errorName: insertError?.name ?? "Error",
            errorCode: insertError?.code ?? null,
            errorMessage: sanitize(insertError?.message),
            issues: nestedIssues,
          }));
          throw insertError;
        }
      }
    }
  });

  const verifiedCounts = {};
  for (const item of catalog) {
    stage = "verify target row count " + item.name;
    verifiedCounts[item.name] = await countTarget(sql, item.name);
    if (verifiedCounts[item.name] !== sourceCounts[item.name]) {
      throw new Error("Row-count verification failed for " + item.name);
    }
  }

  const totalRows = Object.values(verifiedCounts).reduce((sum, count) => sum + count, 0);
  console.log(JSON.stringify({
    catalog_transfer: "passed",
    tables: catalog.length,
    rows: totalRows,
    row_counts: verifiedCounts,
    target: "isolated gorizont-test",
    source_mode: "Supabase JIT read-only",
    overwrite: false,
  }));
} catch (error) {
  const diagnostic = String(error?.message ?? error?.cause?.message ?? "")
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "[uuid]")
    .replace(/'[^']*'/g, "'[value]'")
    .replace(/\b\d+\b/g, "[number]")
    .slice(0, 240);
  console.error("Catalog transfer failed at stage:", stage, "error:", error?.name ?? "Error", error?.code ?? error?.cause?.code ?? "no-code", "diagnostic:", diagnostic);
  process.exitCode = 1;
} finally {
  if (sourceConnected) await source.end().catch(() => {});
  if (ydbConnected) {
    try { await driver.close(); } catch { /* best-effort connection cleanup */ }
  }
}
