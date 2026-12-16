import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";

const USERNAME_RE = /^[a-z0-9_]{3,24}$/;
const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;

export function normalizeUsername(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function hashOpaqueToken(token) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function genericCredentialsError() {
  const error = new Error("Неверный логин или пароль");
  error.statusCode = 401;
  return error;
}

export async function loginWithLegacyBcrypt({ username: rawUsername, password }, repository, now = new Date()) {
  const username = normalizeUsername(rawUsername);
  if (!USERNAME_RE.test(username) || typeof password !== "string" ||
      password.length < 1 || password.length > 72 ||
      Buffer.byteLength(password, "utf8") > 72) {
    throw genericCredentialsError();
  }

  const account = await repository.findAccountByUsername(username);
  if (!account || account.auth_state !== "active" ||
      account.password_hash_scheme !== "bcrypt" ||
      typeof account.password_hash !== "string" ||
      !/^\\$2[aby]\\$\\d{2}\\$/.test(account.password_hash)) {
    throw genericCredentialsError();
  }

  let passwordMatches = false;
  try {
    passwordMatches = await bcrypt.compare(password, account.password_hash);
  } catch {
    throw genericCredentialsError();
  }
  if (!passwordMatches) throw genericCredentialsError();

  const participant = await repository.findParticipantById(account.user_id);
  const staff = await repository.findStaffProfileById(account.user_id);
  const activeParticipant = participant?.status === "active";
  const activeStaff = staff?.is_active === true;
  if (!activeParticipant && !activeStaff) throw genericCredentialsError();

  const mustChangePassword =
    account.must_reset_password === true || participant?.must_change_password === true;
  if (mustChangePassword) {
    const expiry = participant?.temporary_password_expires_at;
    if (!expiry || new Date(expiry).getTime() <= now.getTime()) {
      const error = new Error("Срок временного пароля истёк. Обратись к администратору за новым.");
      error.statusCode = 401;
      throw error;
    }
    return { success: true, must_change_password: true, username };
  }

  const accessToken = randomBytes(32).toString("base64url");
  const refreshToken = randomBytes(48).toString("base64url");
  const sessionId = randomBytes(16).toString("hex");
  const createdAt = now.toISOString();
  const accessExpiresAt = new Date(now.getTime() + ACCESS_TTL_SECONDS * 1000).toISOString();
  const refreshExpiresAt = new Date(now.getTime() + REFRESH_TTL_SECONDS * 1000).toISOString();

  // Adapter contract: store both hashes atomically; never persist raw bearer tokens.
  await repository.createSessionPair({
    session_id: sessionId,
    user_id: account.user_id,
    created_at: createdAt,
    access: { token_hash: hashOpaqueToken(accessToken), expires_at: accessExpiresAt },
    refresh: { token_hash: hashOpaqueToken(refreshToken), expires_at: refreshExpiresAt },
  });

  const safeParticipant = activeParticipant ? {
    id: participant.id,
    full_name: participant.full_name,
    nickname: participant.nickname,
    username: participant.username,
    avatar_url: participant.avatar_url ?? null,
    avatar_config: participant.avatar_config ?? null,
  } : null;

  return {
    success: true,
    message: "Вход выполнен успешно!",
    session: {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: ACCESS_TTL_SECONDS,
      expires_at: Math.floor(new Date(accessExpiresAt).getTime() / 1000),
      token_type: "bearer",
    },
    participant: safeParticipant,
    staff: activeStaff ? { display_name: staff.display_name, role: staff.role } : null,
  };
}

export const authConstants = Object.freeze({
  accessTtlSeconds: ACCESS_TTL_SECONDS,
  refreshTtlSeconds: REFRESH_TTL_SECONDS,
});
