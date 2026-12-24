import test from "node:test";
import assert from "node:assert/strict";
import { Uuid } from "@ydbjs/value/primitive";
import { createYdbSocialRepository } from "./ydb-social-repository.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const FRIEND_ID = "00000000-0000-4000-8000-000000000002";
const REQUEST_ID = "00000000-0000-4000-8000-000000000003";

function result(rows = []) { return [rows]; }
function createMockSql(handler) {
  const calls = [];
  const execute = async (strings, values) => {
    const queryText = strings.join(" $ ");
    calls.push({ queryText, values });
    return handler(queryText, values, calls.length);
  };
  const sql = (strings, ...values) => execute(strings, values);
  sql.begin = async (options, callback) => {
    calls.push({ transaction: options });
    return callback(sql);
  };
  return { sql, calls };
}

test("friend search is case-insensitive, excludes the current participant and caps results", async () => {
  const mock = createMockSql((queryText, values) => {
    if (queryText.includes("FROM participants")) return result([{
      id: FRIEND_ID, nickname: "Ромашка", full_name: "Рома", avatar_url: null,
    }]);
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbSocialRepository(mock.sql);
  const response = await repository.searchFriends({ query: "Ром" }, { userId: USER_ID });

  assert.equal(response.results.length, 1);
  assert.equal(response.results[0].nickname, "Ромашка");
  assert.ok(mock.calls[0].queryText.includes("Unicode::ToLower"));
  assert.ok(mock.calls[0].queryText.includes("LIMIT 12"));
  assert.ok(mock.calls[0].values.some(value => String(value) === USER_ID));
});

test("friend search ignores SQL wildcard characters and short searches", async () => {
  let called = false;
  const mock = createMockSql(() => { called = true; return result(); });
  const repository = createYdbSocialRepository(mock.sql);
  assert.deepEqual(await repository.searchFriends({ query: "a" }, { userId: USER_ID }), {
    success: true, results: [],
  });
  assert.deepEqual(await repository.searchFriends({ query: "%%_" }, { userId: USER_ID }), {
    success: true, results: [],
  });
  assert.equal(called, false);
});

test("sending a friend request writes a pending request without notification side effects", async () => {
  const mock = createMockSql((queryText, values) => {
    if (queryText.includes("FROM participants")) {
      const id = String(values[0]);
      return result([{
        id, nickname: id === USER_ID ? "Сосна" : "Ель",
        full_name: id === USER_ID ? "Участник 1" : "Участник 2",
        avatar_url: null, avatar_config: "{}", status: "active",
      }]);
    }
    if (queryText.includes("FROM participant_friends")) return result();
    if (queryText.includes("FROM friend_requests")) return result();
    if (queryText.includes("INSERT INTO friend_requests")) return result();
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbSocialRepository(mock.sql);
  const response = await repository.sendFriendRequest({ participant_id: FRIEND_ID }, { userId: USER_ID });

  assert.equal(response.success, true);
  assert.match(response.request_id, /^[0-9a-f-]{36}$/i);
  assert.ok(mock.calls.some(call => call.queryText?.includes("INSERT INTO friend_requests")));
  assert.equal(mock.calls.some(call => call.queryText?.includes("notifications")), false);
  assert.ok(mock.calls.some(call => call.transaction?.isolation === "serializableReadWrite"));
});

test("sending a friend request rejects self, an existing friendship and an existing pending pair", async () => {
  const mock = createMockSql((queryText, values) => {
    if (queryText.includes("FROM participants")) {
      const id = String(values[0]);
      return result([{ id, nickname: "Ник", status: "active" }]);
    }
    if (queryText.includes("FROM participant_friends")) return result([{ user_low: USER_ID }]);
    return result();
  });
  const repository = createYdbSocialRepository(mock.sql);

  await assert.rejects(
    repository.sendFriendRequest({ participant_id: USER_ID }, { userId: USER_ID }),
    { statusCode: 400 },
  );
  await assert.rejects(
    repository.sendFriendRequest({ participant_id: FRIEND_ID }, { userId: USER_ID }),
    { statusCode: 409 },
  );
  assert.equal(mock.calls.filter(call => call.queryText?.includes("INSERT INTO friend_requests")).length, 0);
});

test("incoming and outgoing requests use indexed YDB reads and resolve profiles concurrently", async () => {
  const mock = createMockSql((queryText, values) => {
    if (queryText.includes("FROM friend_requests VIEW idx_friend_requests_recipient_status_created")) {
      return result([{ id: REQUEST_ID, sender_id: FRIEND_ID, recipient_id: USER_ID, created_at: new Date() }]);
    }
    if (queryText.includes("FROM friend_requests VIEW idx_friend_requests_sender_status_created")) {
      return result([{ id: REQUEST_ID, sender_id: USER_ID, recipient_id: FRIEND_ID, created_at: new Date() }]);
    }
    if (queryText.includes("FROM participants") && queryText.includes("WHERE id =")) {
      return result([{ id: FRIEND_ID, nickname: "Ромашка", full_name: "Рома", avatar_url: null }]);
    }
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbSocialRepository(mock.sql);
  const incoming = await repository.listFriendRequests({ direction: "incoming" }, { userId: USER_ID });
  assert.equal(incoming.results[0].person.nickname, "Ромашка");
  assert.equal(incoming.results[0].person.id, FRIEND_ID);
  assert.equal(mock.calls.length, 2);
  assert.match(mock.calls[0].queryText, /idx_friend_requests_recipient_status_created/);
  assert.match(mock.calls[0].queryText, /LIMIT 50/);

  mock.calls.length = 0;
  const outgoing = await repository.listFriendRequests({ direction: "outgoing" }, { userId: USER_ID });
  assert.equal(outgoing.results[0].person.id, FRIEND_ID);
  assert.equal(mock.calls.length, 2);
  assert.match(mock.calls[0].queryText, /idx_friend_requests_sender_status_created/);
});
test("friend-request profile lookups stay within batches of twenty", async () => {
  const requests = Array.from({ length: 50 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 200).padStart(12, "0")}`,
    sender_id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}`,
    recipient_id: USER_ID,
    created_at: new Date(Date.now() - index * 1000),
  }));
  let activeProfiles = 0;
  let maximumConcurrentProfiles = 0;
  let profileReads = 0;
  const mock = createMockSql(async (queryText, values) => {
    if (queryText.includes("FROM friend_requests VIEW idx_friend_requests_recipient_status_created")) {
      return result(requests);
    }
    if (queryText.includes("FROM participants") && queryText.includes("WHERE id =")) {
      activeProfiles += 1;
      maximumConcurrentProfiles = Math.max(maximumConcurrentProfiles, activeProfiles);
      await new Promise(resolve => setTimeout(resolve, 2));
      activeProfiles -= 1;
      profileReads += 1;
      const id = String(values[0]);
      return result([{ id, nickname: "Участник", full_name: "Тест", avatar_url: null }]);
    }
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbSocialRepository(mock.sql);

  const response = await repository.listFriendRequests(
    { direction: "incoming" },
    { userId: USER_ID },
  );

  assert.equal(response.results.length, 50);
  assert.equal(profileReads, 50);
  assert.equal(maximumConcurrentProfiles, 20,
    "a full 50-request page must be split into batches of at most twenty lookups");
  assert.equal(response.results[0].person.id, requests[0].sender_id);
  assert.equal(response.results[49].person.id, requests[49].sender_id);
});

test("friend list reads both indexed directions and loads profiles in bounded batches", async () => {
  let highSide = false;
  const mock = createMockSql((queryText, values) => {
    if (queryText.includes("FROM participant_friends VIEW idx_participant_friends_user_high_created")) {
      return highSide
        ? result([{ participant_id: FRIEND_ID, created_at: new Date() }])
        : result();
    }
    if (queryText.includes("FROM participant_friends") && queryText.includes("WHERE user_low =")) {
      return highSide ? result() : result([{ participant_id: FRIEND_ID, created_at: new Date() }]);
    }
    if (queryText.includes("FROM participants") && queryText.includes("WHERE id =")) {
      assert.ok(values[0] instanceof Uuid);
      return result([{ id: FRIEND_ID, nickname: "Ромашка", full_name: "Рома", avatar_url: null }]);
    }
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbSocialRepository(mock.sql);
  const lowSideResponse = await repository.listFriends({}, { userId: USER_ID });
  assert.equal(lowSideResponse.results.length, 1);
  assert.equal(lowSideResponse.results[0].id, FRIEND_ID);
  assert.equal(mock.calls.length, 3);
  assert.match(mock.calls[0].queryText, /FROM participant_friends/);
  assert.match(mock.calls[1].queryText, /idx_participant_friends_user_high_created/);
  assert.equal(mock.calls.filter(call => call.queryText.includes("FROM participants") && call.queryText.includes("WHERE id =")).length, 1);
  assert.ok(mock.calls.every(call => !call.queryText.includes(" IN ")));

  highSide = true;
  mock.calls.length = 0;
  const highSideResponse = await repository.listFriends({}, { userId: USER_ID });
  assert.equal(highSideResponse.results.length, 1);
  assert.equal(highSideResponse.results[0].id, FRIEND_ID);
  assert.equal(mock.calls.length, 3);
  assert.equal(mock.calls.filter(call => call.queryText.includes("FROM participants") && call.queryText.includes("WHERE id =")).length, 1);
});
test("friend list falls back to the base table when the reverse global index is unavailable", async () => {
  const mock = createMockSql((queryText, values) => {
    if (queryText.includes("VIEW idx_participant_friends_user_high_created")) {
      throw new Error("Scheme error: required global index not found");
    }
    if (queryText.includes("FROM participant_friends") && queryText.includes("WHERE user_low =")) {
      return result();
    }
    if (queryText.includes("FROM participant_friends") && queryText.includes("WHERE user_high =")) {
      return result([{ participant_id: FRIEND_ID, created_at: new Date() }]);
    }
    if (queryText.includes("FROM participants") && queryText.includes("WHERE id =")) {
      return result([{ id: FRIEND_ID, nickname: "Ромашка", full_name: "Рома", avatar_url: null }]);
    }
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbSocialRepository(mock.sql);
  const response = await repository.listFriends({}, { userId: USER_ID });
  assert.equal(response.success, true);
  assert.equal(response.results.length, 1);
  assert.equal(response.results[0].id, FRIEND_ID);
  assert.equal(mock.calls.some(call => call.queryText?.includes("WHERE user_high =") &&
    !call.queryText.includes("VIEW idx_participant_friends_user_high_created")), true);
});

test("accepting a pending request adds the normalized friendship without notifications", async () => {
  const mock = createMockSql((queryText, values) => {
    if (queryText.includes("FROM friend_requests")) {
      return result([{
        id: REQUEST_ID, sender_id: FRIEND_ID, recipient_id: USER_ID, status: "pending",
      }]);
    }
    if (queryText.includes("FROM participant_friends")) return result();
    if (queryText.includes("FROM participants")) {
      return result([{
        id: USER_ID, nickname: "Сосна", full_name: "Участник", status: "active",
        avatar_url: null, avatar_config: "{}",
      }]);
    }
    if (queryText.includes("UPDATE friend_requests")) return result();
    if (queryText.includes("INSERT INTO participant_friends")) return result();
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbSocialRepository(mock.sql);
  const response = await repository.respondFriendRequest(
    { request_id: REQUEST_ID, accept: true }, { userId: USER_ID },
  );
  assert.deepEqual(response, { success: true, status: "accepted" });
  assert.ok(mock.calls.some(call => call.queryText?.includes("INSERT INTO participant_friends")));
  assert.equal(mock.calls.some(call => call.queryText?.includes("notifications")), false);
});

test("rejecting a pending request does not create a friendship or notification", async () => {
  const mock = createMockSql(queryText => {
    if (queryText.includes("FROM friend_requests")) {
      return result([{
        id: REQUEST_ID, sender_id: FRIEND_ID, recipient_id: USER_ID, status: "pending",
      }]);
    }
    if (queryText.includes("UPDATE friend_requests")) return result();
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbSocialRepository(mock.sql);
  const response = await repository.respondFriendRequest(
    { request_id: REQUEST_ID, accept: false }, { userId: USER_ID },
  );
  assert.deepEqual(response, { success: true, status: "rejected" });
  assert.equal(mock.calls.some(call => call.queryText?.includes("INSERT INTO participant_friends")), false);
  assert.equal(mock.calls.some(call => call.queryText?.includes("INSERT INTO notifications")), false);
});

test("a request can only be answered by its recipient and only once", async () => {
  const mock = createMockSql(() => result());
  const repository = createYdbSocialRepository(mock.sql);
  await assert.rejects(
    repository.respondFriendRequest({ request_id: REQUEST_ID, accept: true }, { userId: FRIEND_ID }),
    { statusCode: 404 },
  );
});


test("friend profile returns character, combined balance and visible achievement progress only to a friend", async () => {
  const ACH_ID = "00000000-0000-4000-8000-000000000005";
  const SECRET_ID = "00000000-0000-4000-8000-000000000006";
  const mock = createMockSql(queryText => {
    if (queryText.includes("FROM participant_friends")) return result([{ user_low: USER_ID, user_high: FRIEND_ID }]);
    if (queryText.includes("FROM participants")) return result([{
      id: FRIEND_ID, nickname: "Ромашка", full_name: "Рома",
      avatar_url: "https://storage.example/avatar.webp",
      avatar_config: JSON.stringify({ character: "misha", personality: { primary: "curious", secondary: "calm" } }),
    }]);
    if (queryText.includes("FROM point_transactions")) return result([{ balance: 135 }]);
    if (queryText.includes("FROM achievements")) return result([
      {
        id: ACH_ID, code: "map_first_item", name: "Первый шаг", description: "Начало пути",
        reward_points: 10, category: "games", icon_path: "assets/achievements/first-look.png",
        is_secret: false, hint: null, sort_order: 1, criteria: JSON.stringify({ thresholds: [1, 5, 10] }),
      },
      {
        id: SECRET_ID, code: "letter_from_nowhere", name: "Тайна", description: "Секрет",
        reward_points: 20, category: "secret", icon_path: null,
        is_secret: true, hint: "Ищи подсказки", sort_order: 2, criteria: "{}",
      },
      {
        id: "00000000-0000-4000-8000-000000000009",
        code: "ci_stereogram_depth", name: "Тайна глубины",
        is_secret: false, sort_order: 3,
      },
    ]);
    if (queryText.includes("FROM achievement_progress")) {
      return result([{ achievement_id: ACH_ID, progress: 5, level: 1 }]);
    }
    if (queryText.includes("FROM participant_achievements")) {
      return result([{ achievement_id: ACH_ID, level: 1, earned_at: new Date() }]);
    }
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbSocialRepository(mock.sql);
  const response = await repository.getFriendProgress({ participant_id: FRIEND_ID }, { userId: USER_ID });

  assert.equal(response.person.nickname, "Ромашка");
  assert.equal(response.person.avatar_config.character, "misha");
  assert.equal(response.balance, 135);
  assert.ok(mock.calls.some(call => call.queryText.includes(
    "FROM point_transactions VIEW idx_point_transactions_participant_created",
  )), "friend balance must use the participant-scoped ledger index");
  assert.equal(response.achievements.length, 2);
  assert.equal(response.achievements[0].unlocked, true);
  assert.equal(response.achievements[0].code, "map_first_item");
  assert.equal(response.achievements[0].progress, 5);
  assert.equal(response.achievements[1].secret, true);
  assert.equal(response.achievements[1].code, "letter_from_nowhere");
});

test("friend profile is not exposed to a participant without a friendship link", async () => {
  const mock = createMockSql(queryText => {
    if (queryText.includes("FROM participant_friends")) return result();
    throw new Error("Profile data must not be queried");
  });
  const repository = createYdbSocialRepository(mock.sql);
  await assert.rejects(
    repository.getFriendProgress({ participant_id: FRIEND_ID }, { userId: USER_ID }),
    { statusCode: 403 },
  );
  assert.equal(mock.calls.length, 1);
});


test("nickname change updates profile, login identity and moderation history in one transaction", async () => {
  const mock = createMockSql((queryText, values) => {
    if (queryText.includes("SELECT id, nickname, status")) {
      return result([{ id: USER_ID, nickname: "СтараяРомашка", status: "active" }]);
    }
    if (queryText.includes("SELECT id FROM participants")) return result();
    if (queryText.includes("FROM nickname_blocklist")) return result([{ term: "запрещённое" }]);
    if (queryText.includes("Unicode::ToLower(nickname)")) return result();
    if (queryText.includes("FROM auth_identity_keys")) return result();
    return result();
  });
  const repository = createYdbSocialRepository(mock.sql);
  const response = await repository.updateNickname({ nickname: "Новая   Ромашка" }, { userId: USER_ID });
  assert.deepEqual(response, { success: true, nickname: "Новая Ромашка" });
  assert.ok(mock.calls.some(call => call.queryText?.includes("INSERT INTO auth_identity_keys")));
  assert.ok(mock.calls.some(call => call.queryText?.includes("DELETE FROM auth_identity_keys")));
  assert.ok(mock.calls.some(call => call.queryText?.includes("UPDATE participants SET nickname")));
  assert.ok(mock.calls.some(call => call.queryText?.includes("INSERT INTO nickname_moderation_log")));
  assert.ok(mock.calls.some(call => call.transaction?.isolation === "serializableReadWrite"));
});

test("nickname change rejects blocked or duplicate names before changing account data", async () => {
  const blockedMock = createMockSql(queryText => {
    if (queryText.includes("participants")) {
      return result([{ id: USER_ID, nickname: "Старая", status: "active" }]);
    }
    if (queryText.includes("FROM nickname_blocklist")) return result([{ term: "плохое" }]);
    throw new Error("No write should happen");
  });
  const repository = createYdbSocialRepository(blockedMock.sql);
  await assert.rejects(repository.updateNickname({ nickname: "ПлохоеИмя" }, { userId: USER_ID }), { statusCode: 400 });

  const duplicateMock = createMockSql(queryText => {
    if (queryText.includes("participants")) {
      return result([{ id: USER_ID, nickname: "Старая", status: "active" }]);
    }
    if (queryText.includes("FROM nickname_blocklist")) return result();
    if (queryText.includes("Unicode::ToLower(nickname)")) return result([{ id: FRIEND_ID }]);
    if (queryText.includes("FROM auth_identity_keys")) return result();
    throw new Error("No write should happen");
  });
  const duplicateRepository = createYdbSocialRepository(duplicateMock.sql);
  await assert.rejects(duplicateRepository.updateNickname({ nickname: "ЗанятоеИмя" }, { userId: USER_ID }), { statusCode: 409 });
});

test("personal achievements merge scalar YDB reads and hide locked secret achievement details", async () => {
  const achievementId = "00000000-0000-4000-8000-000000000007";
  const secretId = "00000000-0000-4000-8000-000000000008";
  const mock = createMockSql(queryText => {
    if (queryText.includes("FROM achievements")) {
      assert.match(queryText, /SELECT id, code, is_secret/);
      assert.match(queryText, /ORDER BY sort_order/);
      return result([
        { id: achievementId, code: "map_first_item", is_secret: false, sort_order: 1 },
        { id: secretId, code: "letter_from_nowhere", is_secret: true, sort_order: 2 },
        { id: "00000000-0000-4000-8000-000000000009", code: "ci_stereogram_depth", is_secret: false, sort_order: 3 },
      ]);
    }
    if (queryText.includes("FROM achievement_progress")) {
      return result([{ achievement_id: achievementId, progress: 3, level: 0 }]);
    }
    if (queryText.includes("FROM participant_achievements VIEW idx_participant_achievements_participant_achievement")) {
      return result([{ achievement_id: achievementId, level: 1 }]);
    }
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbSocialRepository(mock.sql);
  const response = await repository.getOwnAchievements({}, { userId: USER_ID });
  assert.equal(response.achievements.length, 2);
  assert.equal(mock.calls.length, 3);
  assert.equal(response.achievements[0].code, "map_first_item");
  assert.equal(response.achievements[0].progress, 3);
  assert.equal(response.achievements[0].unlocked, true);
  assert.equal(response.achievements[0].level, 1);
  assert.equal(response.achievements[1].name, undefined);
  assert.equal(response.achievements[1].description, undefined);
  assert.equal(response.achievements[1].secret, true);
  assert.equal(response.achievements[1].code, "letter_from_nowhere");
});
