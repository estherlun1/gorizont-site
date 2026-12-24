undefined

test("registration maps an atomic concurrent identity reservation conflict to HTTP 409", async () => {
  const conflict = Object.assign(new Error("YDB PRECONDITION_FAILED: key already exists"), {
    code: "PRECONDITION_FAILED",
  });
  const repository = {
    async findBlockedNicknameTerms() { return []; },
    async findRegistrationConflicts() { return { login: null, nickname: null }; },
    isRegistrationConflictError(error) { return error?.code === "PRECONDITION_FAILED"; },
    async createParticipantAccount() { throw conflict; },
  };
  await assert.rejects(registerParticipant({
    full_name: "Concurrent Participant",
    nickname: "Concurrent Kid",
    email: "parent@example.com",
    username: "concurrent_kid",
    password: "correct-horse-42",
  }, repository, NOW), {
    statusCode: 409,
    message: "Логин или никнейм уже используются.",
  });
});


test("registration confirms a committed identity key before normalizing a YDB transaction race to HTTP 409", async () => {
  let conflictLookupCount = 0;
  const transactionRace = Object.assign(new Error("YDB transaction was aborted"), {
    code: "TRANSACTION_ABORTED",
  });
  const repository = {
    async findBlockedNicknameTerms() { return []; },
    async findRegistrationConflicts() {
      conflictLookupCount += 1;
      return conflictLookupCount === 1
        ? { login: null, nickname: null }
        : { login: { user_id: "winner" }, nickname: null };
    },
    async createParticipantAccount() { throw transactionRace; },
  };
  await assert.rejects(registerParticipant({
    full_name: "Concurrent Participant",
    nickname: "Concurrent Kid",
    email: "parent@example.com",
    username: "concurrent_kid",
    password: "correct-horse-42",
  }, repository, NOW), {
    statusCode: 409,
    message: "Логин или никнейм уже используются.",
  });
  assert.equal(conflictLookupCount, 2, "the identity must be rechecked after the failed atomic insert");
});

test("registration preserves unrelated YDB errors when no identity key was committed", async () => {
  const databaseError = Object.assign(new Error("YDB temporarily unavailable"), {
    code: "UNAVAILABLE",
  });
  const repository = {
    async findBlockedNicknameTerms() { return []; },
    async findRegistrationConflicts() { return { login: null, nickname: null }; },
    async createParticipantAccount() { throw databaseError; },
  };
  await assert.rejects(registerParticipant({
    full_name: "Database Failure",
    nickname: "Database Kid",
    email: "parent@example.com",
    username: "database_kid",
    password: "correct-horse-42",
  }, repository, NOW), error => error === databaseError);
});
