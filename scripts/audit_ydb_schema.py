#!/usr/bin/env python3
"""Read-only comparison of a Supabase schema snapshot against YDB CREATE TABLE DDL."""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = ROOT / "database/ydb/audit/supabase-public-schema.snapshot.json"
SCHEMA_FILES = [
    ROOT / "database/ydb/schema/001_core_accounts.yql",
    ROOT / "database/ydb/schema/002_games_achievements_economy.yql",
    ROOT / "database/ydb/schema/003_social_admin_notifications.yql",
    ROOT / "database/ydb/schema/004_auth_sessions.yql",
    ROOT / "database/ydb/schema/005_economy_guards.yql",
    ROOT / "database/ydb/schema/006_auth_identity_keys.yql",
    ROOT / "database/ydb/schema/017_site_appearance_settings.yql",
]
TYPE_MAP = {
    "uuid": "Uuid", "text": "Utf8", "integer": "Int32", "smallint": "Int16",
    "boolean": "Bool", "timestamp with time zone": "Timestamp", "date": "Date",
    "jsonb": "Utf8",
}

def parse_yql():
    tables = {}
    for path in SCHEMA_FILES:
        sql = path.read_text(encoding="utf-8")
        for match in re.finditer(r"CREATE TABLE IF NOT EXISTS\s+(\w+)\s*\(([\s\S]*?)\);", sql, re.I):
            name, body = match.group(1), match.group(2)
            columns, primary_key = {}, []
            for line in body.splitlines():
                line = line.strip().rstrip(",")
                col = re.match(r"^([A-Za-z_]\w*)\s+([A-Za-z0-9_]+)(\?)?(?:\s|$)", line)
                if col:
                    columns[col.group(1)] = {"type": col.group(2), "nullable": bool(col.group(3))}
                pk = re.match(r"^PRIMARY KEY\s*\(([^)]+)\)", line, re.I)
                if pk:
                    primary_key = [v.strip() for v in pk.group(1).split(",")]
            tables[name] = {"columns": columns, "primary_key": primary_key}
    return tables

def main():
    source = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
    ydb = parse_yql()
    src = {t["name"]: t for t in source["tables"]}
    missing_tables = sorted(set(src) - set(ydb))
    extra_tables = sorted(set(ydb) - set(src) - {"accounts", "auth_sessions", "operation_idempotency", "daily_reward_claims", "weekly_reward_claims", "achievement_event_keys", "hint_attempt_state", "auth_identity_keys", "site_appearance_settings"})
    missing_columns, type_mismatches, nullable_mismatches, pk_mismatches = [], [], [], []
    fk_mapping_issues = []
    # Supabase Auth identities are represented by the custom YDB accounts table.
    table_map = {"auth.users": "accounts"}
    column_map = {("auth.users", "id"): "user_id"}
    for name, table in src.items():
        if name not in ydb:
            continue
        target = ydb[name]
        for col in table["columns"]:
            actual = target["columns"].get(col["name"])
            if actual is None:
                missing_columns.append(f"{name}.{col['name']}")
                continue
            expected = TYPE_MAP.get(col["type"])
            if expected and actual["type"] != expected:
                type_mismatches.append(f"{name}.{col['name']}: {col['type']} -> expected {expected}, found {actual['type']}")
            if col["nullable"] != actual["nullable"]:
                nullable_mismatches.append(f"{name}.{col['name']}: source nullable={col['nullable']}, YDB nullable={actual['nullable']}")
        if sorted(table["primary_keys"]) != sorted(target["primary_key"]):
            pk_mismatches.append(f"{name}: source={table['primary_keys']}, YDB={target['primary_key']}")
        for fk in table.get("foreign_keys", []):
            target_name = table_map.get(fk["target_table"], fk["target_table"])
            target_table = ydb.get(target_name)
            if target_table is None:
                fk_mapping_issues.append(f"{name}: referenced YDB table {target_name} is missing")
                continue
            for source_col, target_col in zip(fk["columns"], fk["target_columns"]):
                mapped_target_col = column_map.get((fk["target_table"], target_col), target_col)
                if source_col not in target["columns"]:
                    fk_mapping_issues.append(f"{name}.{source_col}: foreign-key source column is missing")
                if mapped_target_col not in target_table["columns"]:
                    fk_mapping_issues.append(f"{name}.{source_col} -> {target_name}.{mapped_target_col}: target column is missing")
    issues = len(missing_tables)+len(extra_tables)+len(missing_columns)+len(type_mismatches)+len(nullable_mismatches)+len(pk_mismatches)+len(fk_mapping_issues)
    lines = [
        "# YDB schema audit", "",
        f"- Source: {source['source']} (snapshot date: {source['captured_at']})",
        f"- Supabase public tables: {len(src)}",
        f"- YDB DDL tables: {len(ydb)} (includes custom auth/economy guard tables)",
        f"- Result: {'PASS' if issues == 0 else 'REVIEW REQUIRED'}",
        "", "## Table coverage",
        f"- Missing source tables: {len(missing_tables)}",
        f"- Unexpected YDB tables: {len(extra_tables)}",
        "", "## Column and key checks",
        f"- Missing columns: {len(missing_columns)}",
        f"- Type mismatches: {len(type_mismatches)}",
        f"- Nullability mismatches: {len(nullable_mismatches)}",
        f"- Primary-key mismatches: {len(pk_mismatches)}",
        f"- Foreign-key mapping issues: {len(fk_mapping_issues)}",
        "", "## Foreign keys",
        f"- Supabase foreign-key constraints captured: {sum(len(t['foreign_keys']) for t in src.values())}",
        "- YDB schema does not declare equivalent PostgreSQL-style foreign keys; application/backend validation and transactional integrity must enforce these relationships.",
        "", "## Details",
    ]
    for title, items in [
        ("Missing tables", missing_tables), ("Unexpected tables", extra_tables),
        ("Missing columns", missing_columns), ("Type mismatches", type_mismatches),
        ("Nullability mismatches", nullable_mismatches), ("Primary-key mismatches", pk_mismatches),
        ("Foreign-key mapping issues", fk_mapping_issues),
    ]:
        lines += ["", f"### {title}"]
        lines += [f"- {item}" for item in items] if items else ["- None"]
    lines += ["", "## Scope and safety", "- This audit reads repository schema files and a metadata-only Supabase schema snapshot.", "- It does not connect to YDB or Supabase, export rows, copy credentials, or modify either database.", "- Re-run the snapshot capture when the Supabase schema changes; this workflow compares against the committed snapshot."]
    report = "\n".join(lines) + "\n"
    out = ROOT / "ydb-schema-audit-report.md"
    out.write_text(report, encoding="utf-8")
    print(report)
    sys.exit(1 if issues else 0)

if __name__ == "__main__":
    main()
