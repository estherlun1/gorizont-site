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
