import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";

const USERNAME_RE = /^[a-z0-9_]{3,24}$/;
const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;


const PASSWORD_MIN = 10;
const PASSWORD_MAX = 72;
const NICKNAME_MIN = 2;
const NICKNAME_MAX = 30;

export function validateRegistration(input) {
  const fullName = typeof input.full_name === "string" ? input.full_name.trim() : "";
  const nickname = typeof input.nickname === "string" ? input.nickname.trim().replace(/\s+/g, " ") : "";
  const username = normalizeUsername(input.username);
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (fullName.length < 2 || fullName.length > 100) throw Object.assign(new Error("Проверьте имя"), { statusCode: 400 });
  if (nickname.length < NICKNAME_MIN || nickname.length > NICKNAME_MAX || !normalizeNickname(nickname)) throw Object.assign(new Error("Проверьте никнейм"), { statusCode: 400 });
  if (/[<>\x00-\x1f]/.test(nickname)) throw Object.assign(new Error("Никнейм должен быть обычным текстом без разметки."), { statusCode: 400 });
  if (!USERNAME_RE.test(username)) throw Object.assign(new Error("Логин: 3–24 символа, только латинские буквы, цифры и _"), { statusCode: 400 });
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Object.assign(new Error("Укажи корректный адрес электронной почты."), { statusCode: 400 });
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX || Buffer.byteLength(password, "utf8") > 72) {
    throw Object.assign(new Error("Пароль должен содержать от 10 до 72 символов"), { statusCode: 400 });
  }
  return { full_name: fullName, nickname, username, email, password };
}

export function normalizeNickname(value) {
  return typeof value === "string"
    ? value.toLocaleLowerCase("ru-RU").replace(/[^a-zа-яё0-9]/g, "")
    : "";
}

export async function registerParticipant(input, repository, now = new Date()) {
  const startedAt = Date.now();
  const trace = stage => {
    if (process.env.AUTH_DIAGNOSTICS === "1") {
      console.info("[auth.register]", stage, Date.now() - startedAt, "ms");
    }
  };
  trace("start");
  const data = validateRegistration(input);
  const blocked = await repository.findBlockedNicknameTerms();
  trace("blocked-terms-loaded");
  const normalized = normalizeNickname(data.nickname);
  const existing = typeof repository.findRegistrationConflicts === "function"
    ? await repository.findRegistrationConflicts(data.username, normalized)
    : {
        login: await repository.findAccountByUsername(data.username),
        nickname: await repository.findParticipantByNormalizedNickname(normalized),
      };
  trace("identity-conflicts-checked");
  if (existing.login || existing.nickname) {
    throw Object.assign(new Error("Логин или никнейм уже используются."), { statusCode: 409 });
  }
  if (blocked.some(term => normalized.includes(normalizeNickname(term)))) {
    throw Object.assign(new Error("Выбери корректный ник без грубых слов, оскорблений и неприличных выражений."), { statusCode: 400 });
  }
  const id = (await import("node:crypto")).randomUUID();
  const passwordHash = await bcrypt.hash(data.password, 12);
  trace("password-hash-created");
  try {
    await repository.createParticipantAccount({
      user_id: id, username: data.username, password_hash: passwordHash,
      password_hash_scheme: "bcrypt", auth_state: "active",
      must_reset_password: false, created_at: now.toISOString(),
      password_changed_at: now.toISOString(), full_name: data.full_name,
      email: data.email, nickname: data.nickname, status: "active", must_change_password: false,
      temporary_password_expires_at: null, temporary_password_claimed_at: null,
      avatar_config: "{}", access_role: "participant",
    });
  } catch (error) {
    // A serializable YDB transaction may report a transaction/precondition
    // failure rather than a duplicate-key error when two registrations race.
    // Confirm the committed identity key before translating it to HTTP 409;
    // never turn an unrelated database outage into a "login is taken" response.
    let identityConflict = false;
    if (typeof repository.findRegistrationConflicts === "function") {
      try {
        const conflicts = await repository.findRegistrationConflicts(data.username, normalized);
        identityConflict = Boolean(conflicts?.login || conflicts?.nickname);
      } catch {
        // Preserve the original write error if the diagnostic lookup also fails.
      }
    }
    const recognizedConflict = typeof repository.isRegistrationConflictError === "function" &&
      repository.isRegistrationConflictError(error);
    if (identityConflict || recognizedConflict) {
      throw Object.assign(new Error("Логин или никнейм уже используются."), {
        statusCode: 409,
        cause: error,
      });
    }
    throw error;
  }
  trace("account-transaction-committed");
  return { success: true, message: "Аккаунт успешно создан!", participant: {
    id, full_name: data.full_name, nickname: data.nickname, username: data.username, email: data.email,
  }};
}

export async function changeParticipantPassword({ current_password, new_password }, repository, authenticatedUserId, now = new Date()) {
  if (typeof authenticatedUserId !== "string" || !authenticatedUserId) throw Object.assign(new Error("Требуется авторизация"), { statusCode: 401 });
  if (typeof new_password !== "string" || new_password.length < PASSWORD_MIN ||
      new_password.length > PASSWORD_MAX || Buffer.byteLength(new_password, "utf8") > 72) {
    throw Object.assign(new Error("Новый пароль должен содержать от 10 до 72 символов."), { statusCode: 400 });
  }
  const account = await repository.findAccountById(authenticatedUserId);
  if (!account || account.auth_state !== "active" || !account.password_hash ||
      !await bcrypt.compare(String(current_password ?? ""), account.password_hash)) {
    throw genericCredentialsError();
  }
  const hash = await bcrypt.hash(new_password, 12);
  await repository.updatePassword(authenticatedUserId, hash, now, { clearTemporary: true });
  return { success: true, message: "Пароль успешно изменён." };
}

export async function changeTemporaryPassword({ username: rawUsername, temporary_password, new_password }, repository, now = new Date()) {
  const username = normalizeUsername(rawUsername);
  if (!USERNAME_RE.test(username) || typeof temporary_password !== "string" || !temporary_password) {
    throw Object.assign(new Error("Временный пароль недействителен. Обратись к администратору."), { statusCode: 401 });
  }
  if (typeof new_password !== "string" || new_password.length < PASSWORD_MIN ||
      new_password.length > PASSWORD_MAX || Buffer.byteLength(new_password, "utf8") > 72) {
    throw Object.assign(new Error("Новый пароль должен содержать от 10 до 72 символов."), { statusCode: 400 });
  }
  const account = await repository.findAccountByUsername(username);
  const participant = account ? await repository.findParticipantById(account.user_id) : null;
  if (!account || account.auth_state !== "active" || !participant || participant.status !== "active" ||
      !account.must_reset_password || !participant.must_change_password ||
      participant.temporary_password_claimed_at ||
      !participant.temporary_password_expires_at ||
      new Date(participant.temporary_password_expires_at).getTime() <= now.getTime() ||
      !await bcrypt.compare(temporary_password, account.password_hash ?? "")) {
    throw Object.assign(new Error("Временный пароль недействителен. Обратись к администратору."), { statusCode: 401 });
  }
  const hash = await bcrypt.hash(new_password, 12);
  const consumed = await repository.consumeTemporaryPasswordAndUpdatePassword(account.user_id, hash, now);
  if (!consumed) throw Object.assign(new Error("Временный пароль уже использован. Обратись к администратору."), { statusCode: 409 });
  return { success: true, message: "Пароль изменён. Теперь войди с новым паролем." };
}

export async function adminResetParticipantPassword({ username }, repository, authenticatedActorId, now = new Date()) {
  if (typeof authenticatedActorId !== "string" || !authenticatedActorId) throw Object.assign(new Error("Требуется авторизация"), { statusCode: 401 });
  const staff = await repository.findStaffProfileById(authenticatedActorId);
  if (!staff || !staff.is_active || staff.role !== "admin") {
    throw Object.assign(new Error("Недостаточно прав"), { statusCode: 403 });
  }
  const normalized = normalizeUsername(username);
  if (!USERNAME_RE.test(normalized)) throw Object.assign(new Error("Проверь логин участника"), { statusCode: 400 });
  const participant = await repository.findParticipantByUsername(normalized);
  if (!participant || participant.status !== "active") {
    throw Object.assign(new Error("Активный участник с таким логином не найден"), { statusCode: 404 });
  }
  const temporaryPassword = randomBytes(18).toString("base64url");
  const passwordHash = await bcrypt.hash(temporaryPassword, 12);
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  await repository.setTemporaryPassword(participant.id, passwordHash, expiresAt, now);
  return { success: true, username: normalized, temporary_password: temporaryPassword, expires_at: expiresAt.toISOString() };
}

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
  const startedAt = Date.now();
  let stage = "validate-input";
  const trace = (nextStage) => {
    stage = nextStage;
    if (process.env.AUTH_DIAGNOSTICS === "1") {
      console.info("[auth.login]", stage, Date.now() - startedAt, "ms");
    }
  };
  try {
    const username = normalizeUsername(rawUsername);
    if (!USERNAME_RE.test(username) || typeof password !== "string" ||
        password.length < 1 || password.length > 72 ||
        Buffer.byteLength(password, "utf8") > 72) {
      throw genericCredentialsError();
    }

    trace("load-login-context");
    const loginContext = typeof repository.findLoginContextByUsername === "function"
      ? await repository.findLoginContextByUsername(username)
      : null;
    trace("load-account");
    const account = loginContext?.account ?? await repository.findAccountByUsername(username);
    if (!account || account.auth_state !== "active" ||
        account.password_hash_scheme !== "bcrypt" ||
        typeof account.password_hash !== "string" ||
        !/^\$2[aby]\$\d{2}\$/.test(account.password_hash)) {
      throw genericCredentialsError();
    }

    trace("verify-password");
    let passwordMatches = false;
    try {
      passwordMatches = await bcrypt.compare(password, account.password_hash);
    } catch {
      throw genericCredentialsError();
    }
    if (!passwordMatches) throw genericCredentialsError();

    trace("resolve-profiles");
    const participant = loginContext
      ? loginContext.participant
      : await repository.findParticipantById(account.user_id);
    const staff = loginContext
      ? loginContext.staff
      : await repository.findStaffProfileById(account.user_id);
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
      trace("temporary-password-change-required");
      return { success: true, must_change_password: true, username };
    }

    trace("create-session-pair");
    const accessToken = randomBytes(32).toString("base64url");
    const refreshToken = randomBytes(48).toString("base64url");
    const sessionId = randomBytes(16).toString("hex");
    const createdAt = now.toISOString();
    const accessExpiresAt = new Date(now.getTime() + ACCESS_TTL_SECONDS * 1000).toISOString();
    const refreshExpiresAt = new Date(now.getTime() + REFRESH_TTL_SECONDS * 1000).toISOString();

    await repository.createSessionPair({
      session_id: sessionId,
      user_id: account.user_id,
      created_at: createdAt,
      access: { token_hash: hashOpaqueToken(accessToken), expires_at: accessExpiresAt },
      refresh: { token_hash: hashOpaqueToken(refreshToken), expires_at: refreshExpiresAt },
    });

    trace("session-pair-committed");
    const safeParticipant = activeParticipant ? {
      id: participant.id,
      full_name: participant.full_name,
      nickname: participant.nickname,
      username: participant.username,
      avatar_url: participant.avatar_url ?? null,
      avatar_config: participant.avatar_config ?? null,
    } : null;

    trace("complete");
    return {
      success: true,
      message: "Вход выполнен успешно!",
      session: {
        session_id: sessionId,
        user_id: account.user_id,
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: ACCESS_TTL_SECONDS,
        expires_at: Math.floor(new Date(accessExpiresAt).getTime() / 1000),
        token_type: "bearer",
      },
      participant: safeParticipant,
      staff: activeStaff ? { display_name: staff.display_name, role: staff.role } : null,
    };
  } catch (error) {
    if (process.env.AUTH_DIAGNOSTICS === "1") {
      console.error("[auth.login] failed", stage, error?.name ?? "Error",
        String(error?.message ?? "unknown").replace(/[\\r\\n]+/g, " ").slice(0, 240));
    }
    throw error;
  }
}

export const authConstants = Object.freeze({
  accessTtlSeconds: ACCESS_TTL_SECONDS,
  refreshTtlSeconds: REFRESH_TTL_SECONDS,
});
