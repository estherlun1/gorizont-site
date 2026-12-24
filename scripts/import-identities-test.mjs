// Intentionally disabled: do not read Supabase directly from the YDB importer.
// The approved migration path is a separately reviewed, allowlisted and encrypted
// source-export artifact, followed by a YDB-only dry-run/import process.
// This guard prevents accidentally running the legacy direct-JIT importer.
throw new Error("Legacy direct-source identity importer is disabled; use the reviewed export-artifact migration workflow.");
