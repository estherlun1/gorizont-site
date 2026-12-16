# Isolated YDB authentication prototype

This is a non-deployed authentication core. It does not replace the live Supabase login flow and has no public endpoint.

## Implemented

- Username normalization and current username/password input limits.
- Verification of existing bcrypt $2a$ / $2b$ / $2y$ hashes with pinned bcryptjs.
- Server-side account-state validation.
- Active participant checks and staff-only identity support through trusted staff_profiles.
- Temporary-password expiry and mandatory-change handling without issuing a session.
- Random opaque access and refresh tokens. Only SHA-256 token hashes are passed to the persistence adapter.
- 15-minute access token and 30-day refresh token expiry policy.

## Adapter contract still to implement

The repository adapter must read accounts, participants, and staff_profiles from YDB. createSessionPair must insert both rows in a single YDB transaction. It must never log raw passwords, hashes, or bearer tokens.

The new auth_sessions table stores only token hashes. Session validation, refresh-token rotation, reuse detection, logout/revocation, rate limiting, and Argon2id rehash-on-success are not yet implemented.

## Security and migration boundaries

- No production credentials or hashes were exported.
- No live Supabase records, auth settings, functions, or website files were changed.
- No public function or paid/always-on infrastructure was deployed.
- Existing user UUIDs remain the account key.
- This prototype is not production-ready and must not be wired into the live frontend.
