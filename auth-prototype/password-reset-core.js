import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { hashOpaqueToken, normalizeNickname, normalizeUsername } from "./auth-core.js";

const USERNAME_RE = /^[a-z0-9_]{3,24}$/;
const REQUEST_MESSAGE =
  "Если данные совпадают с активным аккаунтом, запрос будет передан администратору. Повторный запрос можно отправить позже.";

function domainError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

function normalizedPersonName(value) {
  return typeof value === "string"
    ? value.trim().replace(/\s+/g, " ").toLocaleLowerCase("ru-RU")
    : "";
}

export async function requestParticipantPasswordReset(input, repository, now = new Date()) {
  const username = normalizeUsername(input?.username);
  const fullName = typeof input?.full_name === "string"
    ? input.full_name.trim().replace(/\s+/g, " ")
    : "";
  const nickname = typeof input?.nickname === "string"
    ? input.nickname.trim().replace(/\s+/g, " ")
    : "";

  if (!USERNAME_RE.test(username) ||
      fullName.length < 2 || fullName.length > 100 ||
      nickname.length < 2 || nickname.length > 30 ||
      /[<>\x00-\x1f]/.test(fullName + nickname) ||
      !normalizeNickname(nickname)) {
    throw domainError("Проверь логин, полное имя и игровой ник.", 400);
  }

  if (!repository || typeof repository.createPasswordResetRequest !== "function") {
    throw domainError("Сервис восстановления пароля временно недоступен.", 503);
  }

  // The repository deliberately returns the same public result whether or not
  // the submitted identity matched an active account.
  await repository.createPasswordResetRequest({
    username,
    full_name: fullName,
    nickname,
    normalized_full_name: normalizedPersonName(fullName),
    normalized_nickname: normalizeNickname(nickname),
    requested_at: now,
  });

  return { success: true, message: REQUEST_MESSAGE };
}

export async function listParticipantPasswordResetRequests(repository, actorId) {
  if (typeof actorId !== "string" || !actorId) {
    throw domainError("Требуется авторизация.", 401);
  }
  if (!repository || typeof repository.listPasswordResetRequests !== "function") {
    throw domainError("Сервис восстановления пароля временно недоступен.", 503);
  }
  return repository.listPasswordResetRequests(actorId);
}

export async function processParticipantPasswordResetRequest(input, repository, actorId, now = new Date()) {
  if (typeof actorId !== "string" || !actorId) {
    throw domainError("Требуется авторизация.", 401);
  }
  const requestId = typeof input?.request_id === "string" ? input.request_id : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
    throw domainError("Не удалось определить запрос на восстановление.", 400);
  }
  const action = input?.action;
  const adminNote = typeof input?.admin_note === "string" ? input.admin_note.trim() : "";
  if (adminNote.length > 2000) {
    throw domainError("Заметка не должна превышать 2000 символов.", 400);
  }

  if (!repository) {
    throw domainError("Сервис восстановления пароля временно недоступен.", 503);
  }

  if (action === "mark_in_progress") {
    if (typeof repository.markPasswordResetRequestInProgress !== "function") {
      throw domainError("Сервис восстановления пароля временно недоступен.", 503);
    }
    await repository.markPasswordResetRequestInProgress({
      request_id: requestId, admin_id: actorId, admin_note: adminNote, now,
    });
    return { success: true, status: "in_progress" };
  }

  if (action === "reject") {
    if (typeof repository.rejectPasswordResetRequest !== "function") {
      throw domainError("Сервис восстановления пароля временно недоступен.", 503);
    }
    await repository.rejectPasswordResetRequest({
      request_id: requestId, admin_id: actorId, admin_note: adminNote, now,
    });
    return { success: true, status: "rejected" };
  }

  if (action !== "issue_temporary_password" ||
      typeof repository.issuePasswordResetRequest !== "function") {
    throw domainError("Неизвестное действие с запросом.", 400);
  }

  const temporaryPassword = randomBytes(18).toString("base64url");
  const passwordHash = await bcrypt.hash(temporaryPassword, 12);
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  const result = await repository.issuePasswordResetRequest({
    request_id: requestId,
    admin_id: actorId,
    password_hash: passwordHash,
    expires_at: expiresAt,
    admin_note: adminNote,
    now,
  });

  return {
    success: true,
    status: "completed",
    username: result.username,
    temporary_password: temporaryPassword,
    expires_at: expiresAt.toISOString(),
  };
}


const PARTICIPANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RESET_TOKEN_RE = /^[A-Za-z0-9_-]{40,100}$/;

export async function createParticipantPasswordResetLink(input, repository, actorId, now = new Date()) {
  if (typeof actorId !== "string" || !actorId) throw domainError("Требуется авторизация.", 401);
  const participantId = typeof input?.participant_id === "string" ? input.participant_id : "";
  if (!PARTICIPANT_ID_RE.test(participantId)) throw domainError("Не удалось определить участника.", 400);
  if (typeof repository?.createParticipantPasswordResetToken !== "function") {
    throw domainError("Сервис восстановления пароля временно недоступен.", 503);
  }
  const token = randomBytes(32).toString("base64url");
  const result = await repository.createParticipantPasswordResetToken({
    participant_id: participantId,
    admin_id: actorId,
    token_hash: hashOpaqueToken(token),
    created_at: now,
  });
  return {
    success: true,
    username: result.username,
    email: result.email,
    reset_token: token,
  };
}

export async function completeParticipantPasswordReset(input, repository, now = new Date()) {
  const token = typeof input?.token === "string" ? input.token : "";
  const password = typeof input?.new_password === "string" ? input.new_password : "";
  if (!RESET_TOKEN_RE.test(token)) throw domainError("Ссылка восстановления недействительна или уже использована.", 400);
  if (password.length < 10 || password.length > 72 || Buffer.byteLength(password, "utf8") > 72) {
    throw domainError("Новый пароль должен содержать от 10 до 72 символов.", 400);
  }
  if (typeof repository?.consumeParticipantPasswordResetToken !== "function") {
    throw domainError("Сервис восстановления пароля временно недоступен.", 503);
  }
  const passwordHash = await bcrypt.hash(password, 12);
  const consumed = await repository.consumeParticipantPasswordResetToken({
    token_hash: hashOpaqueToken(token),
    password_hash: passwordHash,
    changed_at: now,
  });
  if (!consumed) throw domainError("Ссылка восстановления недействительна или уже использована.", 401);
  return { success: true, message: "Пароль изменён. Теперь войди с новым паролем." };
}


export async function adminUpdateParticipantEmail(input, repository, actorId) {
  if (typeof actorId !== "string" || !actorId) throw domainError("Требуется авторизация.", 401);
  const participantId = typeof input?.participant_id === "string" ? input.participant_id : "";
  const email = typeof input?.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!PARTICIPANT_ID_RE.test(participantId)) throw domainError("Не удалось определить участника.", 400);
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw domainError("Укажи корректный адрес электронной почты.", 400);
  }
  if (typeof repository?.updateParticipantEmail !== "function") {
    throw domainError("Сервис изменения электронной почты временно недоступен.", 503);
  }
  return repository.updateParticipantEmail({ participant_id: participantId, email, admin_id: actorId });
}
