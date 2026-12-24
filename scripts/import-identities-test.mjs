import { createHash } from "node:crypto";
import pg from "pg";
import dns from "node:dns";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { List } from "@ydbjs/value/list";
import { Struct } from "@ydbjs/value/struct";
import { Optional } from "@ydbjs/value/optional";
import {
  Uuid, Text, TextType, Bool, Timestamp, TimestampType, Bytes,
} from "@ydbjs/value/primitive";

const ALLOWED_USER_IDS = new Set([
  "172e0488-6291-4bfc-b7b6-1da21bc9e594",
  "7de66a2e-43aa-4c99-8649-cd0ddeab4356",
  "0f3f4274-5840-4708-bfbd-49b869a67748",
]);
const IMPORT_APPLY = process.env.IMPORT_APPLY === "true";
const EXPECTED_USERNAMES = new Map([
  ["172e0488-6291-4bfc-b7b6-1da21bc9e594", "test1"],
  ["7de66a2e-43aa-4c99-8649-cd0ddeab4356", "sonya123456789"],
  ["0f3f4274-5840-4708-bfbd-49b869a67748", "lunni"],
]);
const EXPECTED_ADMIN_IDS = new Set([
  "7de66a2e-43aa-4c99-8649-cd0ddeab4356",
  "0f3f4274-5840-4708-bfbd-49b869a67748",
]);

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

const targetTables = [
  "accounts",
  "participants",
  "staff_profiles",
  "auth_sessions",
  "auth_identity_keys",
];

function uuidString(value) {
  return String(value).toLowerCase();
}

function normalizedUsername(value) {
  return String(value ?? "").trim().toLowerCase();
}

function normalizedNickname(value) {
  return String(value ?? "").toLocaleLowerCase("ru-RU").replace(/[^a-zа-яё0-9]/g, "");
}

function dateValue(value, label) {
  if (!value) throw new Error("Missing required timestamp: " + label);
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("Invalid required timestamp: " + label);
  return date;
}

function optionalText(value) {
  return new Optional(value == null ? null : new Text(String(value)), new TextType());
}

function optionalTimestamp(value) {
  return new Optional(value == null ? null : new Timestamp(dateValue(value, "optional timestamp")), new TimestampType());
}

function stableJson(value) {
  if (Array.isArray(value)) return value.map(stableJson);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.keys(value).sort().map(key => [key, stableJson(value[key])])
    );
  }
  return value;
}

function jsonText(value) {
  return JSON.stringify(stableJson(value ?? {}));
}

function stableRows(rows, key, mapper) {
  const keyOf = typeof key === "function" ? key : row => row[key];
  return rows.map(mapper).sort((a, b) => String(keyOf(a)).localeCompare(String(keyOf(b))));
}

function isoOrNull(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("Invalid timestamp during verification");
  return date.toISOString();
}

function hashCanonical(rows) {
  return createHash("sha256").update(JSON.stringify(rows), "utf8").digest("hex");
}

function canonicalAccount(row, fromTarget = false) {
  const hashBytes = fromTarget
    ? Buffer.from(row.password_hash)
    : Buffer.from(String(row.password_hash), "utf8");
  return {
    user_id: uuidString(row.user_id),
    username: normalizedUsername(row.username),
    password_hash_b64: hashBytes.toString("base64"),
    password_hash_scheme: row.password_hash_scheme,
    auth_state: row.auth_state,
    must_reset_password: Boolean(row.must_reset_password),
    created_at: isoOrNull(row.created_at),
    password_changed_at: isoOrNull(row.password_changed_at),
  };
}

function parseAvatarConfig(value) {
  let parsed = value ?? {};
  if (parsed instanceof Uint8Array) parsed = new TextDecoder().decode(parsed);
  if (typeof parsed === "string") parsed = JSON.parse(parsed);
  return JSON.parse(JSON.stringify(parsed));
}

function canonicalParticipant(row) {
  const config = parseAvatarConfig(row.avatar_config);
  return {
    id: uuidString(row.id),
    full_name: row.full_name,
    nickname: row.nickname,
    username: normalizedUsername(row.username),
    status: row.status,
    created_at: isoOrNull(row.created_at),
    must_change_password: Boolean(row.must_change_password),
    temporary_password_expires_at: isoOrNull(row.temporary_password_expires_at),
    temporary_password_claimed_at: isoOrNull(row.temporary_password_claimed_at),
    avatar_url: row.avatar_url ?? null,
    avatar_config: stableJson(config ?? {}),
    access_role: row.access_role,
  };
}

function canonicalStaff(row) {
  return {
    user_id: uuidString(row.user_id),
    display_name: row.display_name,
    role: row.role,
    is_active: Boolean(row.is_active),
    created_at: isoOrNull(row.created_at),
  };
}

function canonicalIdentity(row) {
  return {
    identity_type: row.identity_type,
    normalized_value: row.normalized_value,
    user_id: uuidString(row.user_id),
    created_at: isoOrNull(row.created_at),
  };
}

async function targetCount(tx, table) {
  let result;
  switch (table) {
    case "accounts": result = await tx`SELECT COUNT(*) AS row_count FROM accounts`; break;
    case "participants": result = await tx`SELECT COUNT(*) AS row_count FROM participants`; break;
    case "staff_profiles": result = await tx`SELECT COUNT(*) AS row_count FROM staff_profiles`; break;
    case "auth_sessions": result = await tx`SELECT COUNT(*) AS row_count FROM auth_sessions`; break;
    case "auth_identity_keys": result = await tx`SELECT COUNT(*) AS row_count FROM auth_identity_keys`; break;
    default: throw new Error("Unexpected target table");
  }
  return Number(result?.[0]?.[0]?.row_count ?? 0);
}

function buildAccountStruct(row) {
  return new Struct({
    user_id: new Uuid(row.user_id),
    username: new Text(row.username),
    password_hash: new Optional(new Bytes(Buffer.from(row.password_hash, "utf8"))),
    password_hash_scheme: new Optional(new Text("bcrypt"), new TextType()),
    auth_state: new Text(row.auth_state),
    must_reset_password: new Bool(row.must_reset_password),
    created_at: new Timestamp(row.created_at),
    password_changed_at: optionalTimestamp(null),
  });
}

function buildParticipantStruct(row) {
  return new Struct({
    id: new Uuid(row.id),
    full_name: new Text(row.full_name),
    nickname: new Text(row.nickname),
    username: new Text(row.username),
    status: new Text(row.status),
    created_at: new Timestamp(row.created_at),
    must_change_password: new Bool(row.must_change_password),
    temporary_password_expires_at: optionalTimestamp(row.temporary_password_expires_at),
    temporary_password_claimed_at: optionalTimestamp(row.temporary_password_claimed_at),
    avatar_url: optionalText(row.avatar_url),
    avatar_config: new Text(row.avatar_config),
    access_role: new Text(row.access_role),
  });
}

function buildStaffStruct(row) {
  return new Struct({
    user_id: new Uuid(row.user_id),
    display_name: new Text(row.display_name),
    role: new Text(row.role),
    is_active: new Bool(row.is_active),
    created_at: new Timestamp(row.created_at),
  });
}

function buildIdentityStruct(row) {
  return new Struct({
    identity_type: new Text(row.identity_type),
    normalized_value: new Text(row.normalized_value),
    user_id: new Uuid(row.user_id),
    created_at: new Timestamp(row.created_at),
  });
}

let sourceConnected = false;
let ydbConnected = false;
let stage = "initialize";
try {
  stage = "connect to Supabase read-only JIT";
  await source.connect();
  sourceConnected = true;

  stage = "connect to isolated YDB test";
  await driver.ready();
  ydbConnected = true;
  const sql = query(driver);

  stage = "read source Auth/profile rows into runner memory";
  const [authResult, participantResult, staffResult] = await Promise.all([
    source.query(`
      SELECT id, email, encrypted_password, created_at, banned_until,
             deleted_at, is_anonymous, raw_user_meta_data->>'username' AS metadata_username
      FROM auth.users
      WHERE id = ANY($1::uuid[])
      ORDER BY id
    `, [Array.from(ALLOWED_USER_IDS)]),
    source.query(`
      SELECT id, full_name, nickname, username, status, created_at,
             must_change_password, temporary_password_expires_at,
             temporary_password_claimed_at, avatar_url, avatar_config, access_role
      FROM public.participants
      WHERE id = ANY($1::uuid[])
      ORDER BY id
    `, [Array.from(ALLOWED_USER_IDS)]),
    source.query(`
      SELECT user_id, display_name, role, is_active, created_at
      FROM public.staff_profiles
      WHERE user_id = ANY($1::uuid[])
      ORDER BY user_id
    `, [Array.from(ALLOWED_USER_IDS)]),
  ]);

  const authRows = authResult.rows;
  const participantRows = participantResult.rows;
  const staffRows = staffResult.rows;

  if (authRows.length !== 3 || participantRows.length !== 3 || staffRows.length !== 2 || authRows.some(row => !ALLOWED_USER_IDS.has(uuidString(row.id)))) {
    throw new Error("Allowlisted source inventory must contain exactly the three approved accounts, their three profiles and two staff profiles");
  }
  if (staffRows.length !== EXPECTED_ADMIN_IDS.size || staffRows.some(row => !EXPECTED_ADMIN_IDS.has(uuidString(row.user_id)) || String(row.role) !== "admin" || row.is_active !== true)) throw new Error("Staff profiles do not match the two approved active administrators");

  const participantsById = new Map(participantRows.map(row => [uuidString(row.id), row]));
  const staffById = new Map(staffRows.map(row => [uuidString(row.user_id), row]));
  const seenUsernames = new Set();
  const seenNicknames = new Set();

  const accounts = [];
  const participants = [];
  const staffProfiles = [];
  const identityKeys = [];

  for (const profile of participantRows) {
    if (!profile.full_name || !profile.nickname || !profile.username || !profile.status || !profile.access_role) {
      throw new Error("Participant row missing a required field");
    }
    const normalized = normalizedNickname(profile.nickname);
    if (!normalized || seenNicknames.has(normalized)) throw new Error("Duplicate or invalid normalized nickname");
    seenNicknames.add(normalized);
  }

  for (const auth of authRows) {
    const id = uuidString(auth.id);
    const participant = participantsById.get(id) ?? null;
    const staff = staffById.get(id) ?? null;
    if (!participant && !staff) throw new Error("Auth identity has no participant or staff profile");
    if (auth.is_anonymous === true || auth.deleted_at || (auth.banned_until && new Date(auth.banned_until) > new Date())) {
      throw new Error("Inactive, deleted or anonymous Auth identity requires manual review");
    }
    if (typeof auth.encrypted_password !== "string" || !/^\$2[aby]\$\d{2}\$/.test(auth.encrypted_password)) {
      throw new Error("Auth identity has a missing or unsupported password hash");
    }

    let username;
    if (participant) {
      username = normalizedUsername(participant.username);
      const metadataUsername = normalizedUsername(auth.metadata_username);
      if (metadataUsername && metadataUsername !== username) {
        throw new Error("Participant and Auth metadata usernames do not match");
      }
      if (!auth.email || auth.email !== username + "@login.gorizont.invalid") {
        throw new Error("Participant internal login alias does not match username");
      }
    } else {
      const email = String(auth.email ?? "");
      const suffix = "@login.gorizont.invalid";
      if (!email.endsWith(suffix)) throw new Error("Staff-only identity is missing the expected internal alias");
      username = normalizedUsername(email.slice(0, -suffix.length));
    }

    if (EXPECTED_USERNAMES.get(id) !== username) throw new Error("Approved account UUID does not match its expected login");
    if (!/^[a-z0-9_]{3,24}$/.test(username) || seenUsernames.has(username)) {
      throw new Error("Duplicate or invalid normalized username");
    }
    seenUsernames.add(username);

    const profileActive = participant?.status === "active" || staff?.is_active === true;
    const createdAt = dateValue(auth.created_at ?? participant?.created_at ?? staff?.created_at, "account.created_at");

    accounts.push({
      user_id: id,
      username,
      password_hash: auth.encrypted_password,
      password_hash_scheme: "bcrypt",
      auth_state: profileActive ? "active" : "disabled",
      must_reset_password: participant?.must_change_password === true,
      created_at: createdAt,
    });

    identityKeys.push({
      identity_type: "username",
      normalized_value: username,
      user_id: id,
      created_at: createdAt,
    });

    if (participant) {
      const participantCreatedAt = dateValue(participant.created_at, "participants.created_at");
      const avatarConfig = jsonText(participant.avatar_config);
      participants.push({
        id,
        full_name: String(participant.full_name),
        nickname: String(participant.nickname),
        username,
        status: String(participant.status),
        created_at: participantCreatedAt,
        must_change_password: participant.must_change_password === true,
        temporary_password_expires_at: participant.temporary_password_expires_at
          ? dateValue(participant.temporary_password_expires_at, "temporary_password_expires_at") : null,
        temporary_password_claimed_at: participant.temporary_password_claimed_at
          ? dateValue(participant.temporary_password_claimed_at, "temporary_password_claimed_at") : null,
        avatar_url: participant.avatar_url == null ? null : String(participant.avatar_url),
        avatar_config: avatarConfig,
        access_role: String(participant.access_role) === "winter_test" ? "participant" : "participant",
      });
      identityKeys.push({
        identity_type: "nickname",
        normalized_value: normalizedNickname(participant.nickname),
        user_id: id,
        created_at: createdAt,
      });
    }
  }

  for (const row of staffRows) {
    if (!row.display_name || !row.role || row.is_active == null) {
      throw new Error("Staff profile row missing a required field");
    }
    staffProfiles.push({
      user_id: uuidString(row.user_id),
      display_name: String(row.display_name),
      role: String(row.role),
      is_active: Boolean(row.is_active),
      created_at: dateValue(row.created_at, "staff_profiles.created_at"),
    });
  }

  if (accounts.length !== 3 || participants.length !== 3 || staffProfiles.length !== 2 ||
      identityKeys.length !== 6 || authRows.some(row => !participantsById.has(uuidString(row.id)) ||
      (uuidString(row.id) !== "172e0488-6291-4bfc-b7b6-1da21bc9e594" && !staffById.has(uuidString(row.id))))) {
    throw new Error("Identity mapping does not match the approved three-account inventory");
  }

  const accountValues = new List(...accounts.map(buildAccountStruct));
  const participantValues = new List(...participants.map(buildParticipantStruct));
  const staffValues = new List(...staffProfiles.map(buildStaffStruct));
  const identityValues = new List(...identityKeys.map(buildIdentityStruct));

  stage = "confirm isolated identity targets are empty before import";
  const beforeImport = {};
  for (const table of targetTables) beforeImport[table] = await targetCount(sql, table);
  console.log("Identity target pre-import counts:", JSON.stringify(beforeImport));
  if (Object.values(beforeImport).some(count => count !== 0)) {
    throw new Error("Identity target tables are not empty; refusing to import");
  }

  if (!IMPORT_APPLY) {
    console.log(JSON.stringify({ identity_import: "dry_run_passed", target: "isolated gorizont-test", approved_accounts: accounts.map(({ user_id, username }) => ({ user_id, username })), participant_profiles: participants.length, staff_profiles: staffProfiles.length, identity_keys: identityKeys.length, target_tables_empty: true, writes_performed: false, password_hashes_logged: false }));
  } else {
  stage = "atomic import and read-back verification in YDB";
  const result = await sql.begin(async (tx) => {
    const before = {};
    for (const table of targetTables) before[table] = await targetCount(tx, table);
    if (Object.values(before).some(count => count !== 0)) {
      throw new Error("Identity target tables are not empty; refusing to import");
    }

    stage = "insert accounts";
    await tx`
      INSERT INTO accounts
        (user_id, username, password_hash, password_hash_scheme, auth_state,
         must_reset_password, created_at, password_changed_at)
      SELECT user_id, username, password_hash, password_hash_scheme, auth_state,
             must_reset_password, created_at, password_changed_at
      FROM AS_TABLE(${accountValues})
    `;
    stage = "insert participants";
    await tx`
      INSERT INTO participants
        (id, full_name, nickname, username, status, created_at,
         must_change_password, temporary_password_expires_at,
         temporary_password_claimed_at, avatar_url, avatar_config, access_role)
      SELECT id, full_name, nickname, username, status, created_at,
             must_change_password, temporary_password_expires_at,
             temporary_password_claimed_at, avatar_url, avatar_config, access_role
      FROM AS_TABLE(${participantValues})
    `;
    stage = "insert staff profiles";
    await tx`
      INSERT INTO staff_profiles
        (user_id, display_name, role, is_active, created_at)
      SELECT user_id, display_name, role, is_active, created_at
      FROM AS_TABLE(${staffValues})
    `;
    stage = "insert identity keys";
    await tx`
      INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
      SELECT identity_type, normalized_value, user_id, created_at
      FROM AS_TABLE(${identityValues})
    `;

    stage = "read back imported accounts";
    const [targetAccounts] = await tx`SELECT user_id, username, password_hash, password_hash_scheme, auth_state, must_reset_password, created_at, password_changed_at FROM accounts ORDER BY user_id`;
    stage = "read back imported participants";
    const [targetParticipants] = await tx`SELECT id, full_name, nickname, username, status, created_at, must_change_password, temporary_password_expires_at, temporary_password_claimed_at, avatar_url, avatar_config, access_role FROM participants ORDER BY id`;
    stage = "read back imported staff profiles";
    const [targetStaff] = await tx`SELECT user_id, display_name, role, is_active, created_at FROM staff_profiles ORDER BY user_id`;
    stage = "read back imported identity keys";
    const [targetKeys] = await tx`SELECT identity_type, normalized_value, user_id, created_at FROM auth_identity_keys ORDER BY identity_type, normalized_value`;

    const sourceCanonical = {};
    const targetCanonical = {};

    stage = "canonicalize accounts";
    sourceCanonical.accounts = stableRows(accounts, "user_id", row => canonicalAccount(row));
    targetCanonical.accounts = stableRows(targetAccounts, "user_id", row => canonicalAccount(row, true));

    stage = "canonicalize participant profiles";
    sourceCanonical.participants = stableRows(participants, "id", row => canonicalParticipant(row));
    targetCanonical.participants = stableRows(targetParticipants, "id", row => canonicalParticipant(row, true));

    stage = "canonicalize staff profiles";
    sourceCanonical.staff_profiles = stableRows(staffProfiles, "user_id", row => canonicalStaff(row));
    targetCanonical.staff_profiles = stableRows(targetStaff, "user_id", row => canonicalStaff(row));

    stage = "canonicalize identity keys";
    sourceCanonical.auth_identity_keys = stableRows(identityKeys, row => row.identity_type + "|" + row.normalized_value, row => canonicalIdentity(row));
    targetCanonical.auth_identity_keys = stableRows(targetKeys, row => row.identity_type + "|" + row.normalized_value, row => canonicalIdentity(row));

    for (const table of Object.keys(sourceCanonical)) {
      stage = "verify read-back checksum: " + table;
      if (sourceCanonical[table].length !== targetCanonical[table].length) {
        throw new Error("CHECKSUM_MISMATCH:" + table + ":row_count");
      }
      const fields = Object.keys(sourceCanonical[table][0] ?? {});
      for (const field of fields) {
        stage = "verify read-back field: " + table + "." + field;
        const sourceFieldHash = hashCanonical(sourceCanonical[table].map(row => row[field]));
        const targetFieldHash = hashCanonical(targetCanonical[table].map(row => row[field]));
        if (sourceFieldHash !== targetFieldHash) {
          throw new Error("CHECKSUM_MISMATCH:" + table + ":" + field);
        }
      }
    }

    stage = "verify post-import row counts";
    const after = {};
    for (const table of targetTables) after[table] = await targetCount(tx, table);
    const expected = {
      accounts: 3,
      participants: 3,
      staff_profiles: 2,
      auth_sessions: 0,
      auth_identity_keys: 6,
    };
    for (const [table, count] of Object.entries(expected)) {
      if (after[table] !== count) throw new Error("YDB post-import row count mismatch: " + table);
    }

    return after;
  });

  console.log(JSON.stringify({
    identity_import: "passed",
    target: "isolated gorizont-test",
    tables: result,
    content_verification: "all imported rows matched source checksums",
    password_hashes: "3 bcrypt hashes copied as binary bytes; values not logged",
    uuid_preservation: "all 3 approved Auth UUIDs preserved",
    old_auth_sessions_imported: 0,
    sensitive_values_logged: false,
    production_data_touched: false,
  }));
  }
} catch (error) {
  const diagnostic = String(error?.message ?? error?.cause?.message ?? "").toLowerCase();
  let category = "unclassified";
  if (/optional value|not null column|type mismatch|incompatible type/.test(diagnostic)) category = "ydb_type_mismatch";
  else if (/already exists|duplicate|unique constraint|primary key/.test(diagnostic)) category = "duplicate_key";
  else if (/resource_exhausted|overloaded|rate limit|throttl/.test(diagnostic)) category = "ydb_ru_limit";
  else if (/checksum_mismatch|checksum|content verification mismatch/.test(diagnostic) ||
           /^CHECKSUM_MISMATCH:/.test(String(error?.message ?? ""))) category = "content_checksum_mismatch";
  else if (/row count mismatch/.test(diagnostic)) category = "row_count_mismatch";
  else if (/not empty|refusing to import/.test(diagnostic)) category = "target_not_empty";
  console.error("Identity import stopped at stage:", stage,
    "error_type:", error?.name ?? "Error",
    "error_code:", error?.code ?? error?.cause?.code ?? "not-provided",
    "category:", category,
    "safe_marker:", (String(error?.message ?? "").match(/CHECKSUM_MISMATCH:[a-z_]+:[a-z_,]+/) ?? ["none"])[0]);
  process.exitCode = 1;
} finally {
  if (sourceConnected) await source.end().catch(() => {});
  if (ydbConnected) {
    try { await driver.close(); } catch { /* best-effort cleanup */ }
  }
}
