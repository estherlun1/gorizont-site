import { randomBytes } from "node:crypto";
import { hashOpaqueToken } from "./auth-core.js";

const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;

function unauthorized() {
  const error = new Error("Сессия недействительна или истекла");
  error.statusCode = 401;
  return error;
}

function makeTokenPair(sessionId, userId, now) {
  const accessToken = randomBytes(32).toString("base64url");
  const refreshToken = randomBytes(48).toString("base64url");
  return {
    session_id: sessionId,
    user_id: userId,
    created_at: now.toISOString(),
    access: {
      token_hash: hashOpaqueToken(accessToken),
      expires_at: new Date(now.getTime() + ACCESS_TTL_SECONDS * 1000).toISOString(),
    },
    refresh: {
      token_hash: hashOpaqueToken(refreshToken),
      expires_at: new Date(now.getTime() + REFRESH_TTL_SECONDS * 1000).toISOString(),
    },
    raw: { accessToken, refreshToken },
  };
}

async function isIdentityActive(repository, userId) {
  const [participant, staff] = await Promise.all([
    repository.findParticipantById(userId),
    repository.findStaffProfileById(userId),
  ]);
  return participant?.status === "active" || staff?.is_active === true;
}

export async function validateAccessToken(token, repository, now = new Date()) {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) {
    throw unauthorized();
  }
  const session = await repository.findSessionByTokenHash(hashOpaqueToken(token));
  if (!session || session.token_type !== "access" || session.revoked_at ||
      new Date(session.expires_at).getTime() <= now.getTime() ||
      !(await isIdentityActive(repository, session.user_id))) {
    throw unauthorized();
  }
  return { user_id: session.user_id, session_id: session.session_id };
}

export async function refreshSession(refreshToken, repository, now = new Date()) {
  if (typeof refreshToken !== "string" || refreshToken.length < 20 || refreshToken.length > 200) {
    throw unauthorized();
  }
  const oldHash = hashOpaqueToken(refreshToken);
  const old = await repository.findSessionByTokenHash(oldHash);
  if (!old || old.token_type !== "refresh") throw unauthorized();

  if (old.revoked_at) {
    // Reuse of a rotated refresh token revokes every credential in its session family.
    await repository.revokeSessionFamily(old.session_id, now.toISOString());
    throw unauthorized();
  }
  if (new Date(old.expires_at).getTime() <= now.getTime() ||
      !(await isIdentityActive(repository, old.user_id))) {
    throw unauthorized();
  }

  const next = makeTokenPair(old.session_id, old.user_id, now);
  const committed = await repository.rotateRefreshSession({
    old_refresh_hash: oldHash,
    session_id: old.session_id,
    user_id: old.user_id,
    revoked_at: now.toISOString(),
    access: next.access,
    refresh: next.refresh,
  });
  if (!committed) throw unauthorized();

  return {
    access_token: next.raw.accessToken,
    refresh_token: next.raw.refreshToken,
    expires_in: ACCESS_TTL_SECONDS,
    expires_at: Math.floor(new Date(next.access.expires_at).getTime() / 1000),
    token_type: "bearer",
  };
}

export async function logoutWithAccessToken(token, repository, now = new Date()) {
  const identity = await validateAccessToken(token, repository, now);
  await repository.revokeSessionFamily(identity.session_id, now.toISOString());
  return { success: true };
}
