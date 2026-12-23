import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = name => readFile(new URL("./" + name, import.meta.url), "utf8")
  .then(source => source.replace(/\r\n/g, "\n"));
const [deploy, acl, manifest, pushDeploy, pushDispatch, ydbIndexes, recovery] = await Promise.all([
  read(".github/workflows/deploy-yandex-test-stack.yml"),
  read(".github/workflows/apply-ydb-runtime-acl.yml"),
  read("docs/yandex-migration/YDB_RUNTIME_ACL_MANIFEST.md"),
  read(".github/workflows/deploy-yandex-push-worker.yml"),
  read(".github/workflows/dispatch-yandex-push-delivery.yml"),
  read("scripts/apply-ydb-test-indexes.sh"),
  read(".github/workflows/recover-yandex-test-achievements.yml"),
]);

test("test-stack deployment requires explicit approval and is locked to the test database", () => {
  assert.match(deploy, /confirm_test_deployment:/);
  assert.match(deploy, /default: false/);
  assert.ok(deploy.includes("github.event_name == 'workflow_dispatch' && inputs.confirm_test_deployment == true"));
  assert.ok(deploy.includes("github.event_name == 'push' && contains(github.event.head_commit.message, '[deploy-yandex-test-stack]')"));
  assert.ok(deploy.includes("test/yandex-full-site"));
  assert.ok(deploy.includes(".github/workflows/deploy-yandex-test-stack.yml"));
  assert.match(deploy, /gorizont-test/);
  assert.match(deploy, /etnofu6o1378vhl61amp/);
  assert.doesNotMatch(deploy, /supabase|production|gorizont-deti\.ru/i);
});


test("test avatar uploads use a separate object prefix", async () => {
  assert.match(deploy, /AVATAR_OBJECT_PREFIX: gorizont-test/);
  assert.match(deploy, /AVATAR_FUNCTION_ENV=.*AVATAR_OBJECT_PREFIX=\$AVATAR_OBJECT_PREFIX/);
  const avatarFunction = await read("avatar-function/index.js");
  assert.match(avatarFunction, /objectPrefix: env\.AVATAR_OBJECT_PREFIX/);
  const storage = await read("auth-prototype/avatar-storage.js");
  assert.match(storage, /createAvatarObjectKey\(userId, objectPrefix = ""\)/);
  assert.match(storage, /rawPrefix\.split\("\/"\)\.filter\(Boolean\)/);
});

test("one-off achievement repair is never run automatically during test-stack deployment", () => {
  assert.doesNotMatch(deploy, /name: Recover verified missing achievement events/);
  assert.doesNotMatch(deploy, /node economy-prototype\/ydb-achievement-recovery\.js/);
  assert.match(recovery, /confirm_test_recovery:/);
  assert.match(recovery, /default: false/);
  assert.match(recovery, /inputs\.confirm_test_recovery == true/);
  assert.match(recovery, /\[repair-yandex-test-achievements\]/);
  assert.match(recovery, /etnofu6o1378vhl61amp/);
});

test("test deployment proves the achievement index can be queried before publishing functions", () => {
  assert.match(ydbIndexes, /FROM participant_achievements VIEW idx_participant_achievements_participant_achievement/);
  assert.match(ydbIndexes, /table query execute --type data --file "\$achievement_probe"/);
  assert.match(ydbIndexes, /Verified participant_achievements index is queryable/);
});

test("test deployment reports the exact required GitHub Actions variable and secrets", () => {
  assert.match(deploy, /Missing GitHub Actions Repository Variable: GORIZONT_TEST_ALLOWED_ORIGIN/);
  assert.match(deploy, /Missing GitHub Actions Repository Secret: AUTH_RATE_LIMIT_HMAC_KEY/);
  assert.match(deploy, /Missing GitHub Actions Repository Secret: AUTH_CSRF_HMAC_KEY/);
});

test("deployment uses distinct Auth/App runtime variables and a dedicated Gateway invoker", () => {
  assert.match(deploy, /AUTH_RUNTIME_SERVICE_ACCOUNT_ID: ajemq3g7s6634k97a231/);
  assert.match(deploy, /APP_API_RUNTIME_SERVICE_ACCOUNT_ID: ajepu2gibl0v08v4kvjs/);
  assert.match(deploy, /AVATAR_RUNTIME_SERVICE_ACCOUNT_ID: aje56djkuam467nvcdjs/);
  assert.match(deploy, /Verify service-account use and runtime impersonation[\s\S]*?AVATAR_RUNTIME_SERVICE_ACCOUNT_ID:/);
  assert.match(deploy, /--service-account-id "\$AVATAR_RUNTIME_SERVICE_ACCOUNT_ID"/);
  assert.match(deploy, /API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID: \$\{\{ vars\.API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID \}\}/);
  assert.match(deploy, /functions\.functionInvoker/);
  assert.match(deploy, /--service-account-id "\$AUTH_RUNTIME_SERVICE_ACCOUNT_ID"/);
  assert.match(deploy, /--service-account-id "\$APP_API_RUNTIME_SERVICE_ACCOUNT_ID"/);
  assert.match(deploy, /iam\.serviceAccounts\.user/);
  assert.match(deploy, /iam\.serviceAccounts\.tokenCreator/);
  assert.doesNotMatch(deploy, /YDB_RUNTIME_ACL_APPROVED/);
  assert.match(deploy, /AUTH_RUNTIME_TABLE_ACCESS_OK/);
  assert.match(deploy, /APP_RUNTIME_POSITIVE_AND_IDENTITY_DENIAL_CHECKS_OK/);
  assert.match(deploy, /for table in accounts auth_identity_keys password_reset_requests nickname_blocklist/);
});

test("test gateway is created once after functions and no missing resource output is referenced", () => {
  assert.equal((deploy.match(/name: Create or update the private test API Gateway/g) || []).length, 1);
  assert.ok(deploy.indexOf("name: Deploy Auth, App API and Avatar function versions") <
            deploy.indexOf("name: Create or update the private test API Gateway"));
  assert.ok(deploy.indexOf("name: Create or update the private test API Gateway") <
            deploy.indexOf("name: Smoke-test Auth, App API and private Avatar routing"));
  assert.doesNotMatch(deploy, /steps\.resources\.outputs\.gateway_id/);
  assert.match(deploy, /API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID: \$\{\{ vars\.API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID \}\}/);
  assert.match(deploy, /avatar_private_status/);
  assert.match(deploy, /AVATAR_FUNCTION_ID: \$\{\{ steps\.resources\.outputs\.avatar_function_id \}\}/);
});

test("deployment avoids paid Lockbox and uses masked GitHub secrets for HMAC keys", () => {
  assert.match(deploy, /secrets\.AUTH_RATE_LIMIT_HMAC_KEY/);
  assert.match(deploy, /secrets\.AUTH_CSRF_HMAC_KEY/);
  assert.match(deploy, /::add-mask::\$AUTH_RATE_LIMIT_HMAC_KEY/);
  assert.match(deploy, /::add-mask::\$AUTH_CSRF_HMAC_KEY/);
  assert.doesNotMatch(deploy, /Lockbox|lockbox|--secret\s/i);
});

test("function packages are checked against Yandex direct upload limit", () => {
  assert.match(deploy, /--source-path dist\/gorizont-auth\.zip/);
  assert.match(deploy, /--source-path dist\/gorizont-app\.zip/);
  assert.match(deploy, /3670016/);
  assert.match(deploy, /size < 3670016/);
});

test("runtime ACL workflow is separately gated and does not use broad database editor grants", () => {
  assert.match(acl, /confirm_acl_changes:/);
  assert.match(acl, /default: false/);
  assert.ok(acl.includes("github.event_name == 'workflow_dispatch' && inputs.confirm_acl_changes == true"));
  assert.ok(acl.includes("github.event_name == 'push' && contains(github.event.head_commit.message, '[run-ydb-test-acl]')"));
  assert.ok(acl.includes("feat/yandex-serverless-migration"));
  assert.match(acl, /ydb\.generic\.list/);
  assert.match(acl, /ydb\.granular\.select_row/);
  assert.match(acl, /ydb\.granular\.update_row/);
  assert.match(acl, /ydb\.granular\.erase_row/);
  assert.doesNotMatch(acl, /ydb\.editor|ydb\.generic\.use|ydb\.generic\.full/);
});

test("optional Push runtime is isolated from Auth/App and limited to delivery tables", () => {
  assert.match(acl, /PUSH_RUNTIME_ID: .*PUSH_RUNTIME_SERVICE_ACCOUNT_ID/);
  assert.match(acl, /Push runtime must be a dedicated service account distinct from Auth and App/);
  assert.ok(acl.includes('grant_table "$push_subject" notifications read'));
  assert.ok(acl.includes('grant_table "$push_subject" notification_preferences read write'));
  assert.ok(acl.includes('grant_table "$push_subject" push_subscriptions read erase'));
  assert.ok(acl.includes('grant_table "$push_subject" push_delivery_outbox read write'));
  assert.ok(acl.includes('grant_table "$push_subject" push_delivery_attempts read write'));
  assert.ok(acl.includes("PUSH_POSITIVE_READS_AND_IDENTITY_DENIALS_OK"));
  assert.ok(acl.includes("Push runtime can read restricted table $table."));
  assert.ok(manifest.includes("## Push Delivery runtime"));
  assert.ok(manifest.includes("| push_delivery_attempts | yes | yes | no |"));
  assert.ok(manifest.includes("The Push runtime must fail `SELECT` on `accounts`, `auth_identity_keys`, `password_reset_requests`, and `nickname_blocklist`."));
});
test("private Push worker deployment is test-only, uses the dedicated runtime, and never stores VAPID in function configuration", () => {
  assert.ok(pushDeploy.includes("gorizont-test"));
  assert.ok(pushDeploy.includes("PUSH_RUNTIME_SERVICE_ACCOUNT_ID"));
  assert.ok(!pushDeploy.includes("WEB_PUSH_VAPID_PRIVATE_KEY"), "deployment job must not receive the VAPID secret");
  assert.ok(pushDeploy.includes("serverless function deny-unauthenticated-invoke"));
  assert.ok(pushDeploy.includes("serverless function list-access-bindings"));
  assert.ok(pushDeploy.includes("functions.functionInvoker"));
  assert.ok(pushDeploy.includes("--service-account-id \"$PUSH_RUNTIME_SERVICE_ACCOUNT_ID\""));
  assert.ok(pushDeploy.includes('--environment "YDB_CONNECTION_STRING=$YDB_CONNECTION_STRING"'));
  assert.ok(!pushDeploy.includes("VAPID_PRIVATE_KEY=$WEB_PUSH_VAPID_PRIVATE_KEY"));
  assert.ok(pushDeploy.includes("3670016"));
  assert.ok(pushDeploy.includes("[deploy-yandex-push-worker]"));
});

test("Push dispatcher sends the VAPID key only in a private IAM-authenticated HTTPS body", () => {
  assert.ok(pushDispatch.includes("vars.PUSH_DELIVERY_ENABLED == 'true'"));
  assert.ok(pushDispatch.includes('node-version: "22"'));
  assert.ok(pushDispatch.includes("cron: '2/5 * * * *'"));
  assert.ok(pushDispatch.includes("[run-yandex-push-delivery]"));
  assert.ok(pushDispatch.includes("inputs.confirm_push_delivery == true"));
  assert.ok(pushDispatch.includes("Authorization: Bearer $YC_IAM_TOKEN"));
  assert.ok(pushDispatch.includes("https://functions.yandexcloud.net/$FUNCTION_ID"));
  assert.ok(pushDispatch.includes("vapid_private_key:process.env.WEB_PUSH_VAPID_PRIVATE_KEY"));
  assert.ok(pushDispatch.includes("trap 'rm -f"));
  assert.ok(pushDispatch.includes("WEB_PUSH_VAPID_PRIVATE_KEY"));
  assert.ok(pushDispatch.includes("        env:\n          WEB_PUSH_VAPID_PRIVATE_KEY: ${{ secrets.WEB_PUSH_VAPID_PRIVATE_KEY }}"), "VAPID secret must be scoped to explicit steps only");
  assert.ok(!pushDispatch.split("\n").some(line => line.startsWith("      WEB_PUSH_VAPID_PRIVATE_KEY:")), "VAPID secret must not be inherited by every job step");
  assert.ok(pushDispatch.includes("functions.functionInvoker"));
  assert.doesNotMatch(pushDispatch, /--environment[^\n]*VAPID_PRIVATE_KEY/);
});

test("runtime identity impersonation is verified before ACL changes", () => {
  const preflight = acl.indexOf("Preflight runtime identities before any ACL modification");
  const apply = acl.indexOf("Apply additive table-scoped ACL grants");
  assert.ok(preflight >= 0 && apply > preflight);
  const preflightBlock = acl.slice(preflight, apply);
  assert.match(preflightBlock, /--impersonate-service-account-id/);
  assert.match(preflightBlock, /No YDB ACLs have been modified/);
  assert.match(preflightBlock, /accounts auth_identity_keys password_reset_requests nickname_blocklist/);
});

test("App API runtime ACL grants only the two required stereogram tables", async () => {
  assert.match(acl, /grant_table "\$app_subject" stereogram_answers read write/);
  assert.match(acl, /grant_table "\$app_subject" stereogram_answer_keys read write/);
  assert.match(manifest, /\| stereogram_answers \| yes \| yes \| no \|/);
  assert.match(manifest, /\| stereogram_answer_keys \| yes \| yes \| no \|/);
});
test("App API remains denied from credential, reset and nickname identity tables", () => {
  assert.match(acl, /for table in accounts auth_identity_keys password_reset_requests nickname_blocklist/);
  assert.match(acl, /APP_POSITIVE_READS_AND_IDENTITY_DENIALS_OK/);
  assert.match(manifest, /must fail `SELECT` on `accounts`, `auth_identity_keys`, `password_reset_requests`, and `nickname_blocklist`/);
  assert.match(manifest, /No `ydb\.editor`, `ydb\.generic\.use`, `ydb\.generic\.full`/);
});

test("read-only runtime ACL audit fails closed and verifies every App identity denial", async () => {
  const source = await read(".github/workflows/audit-ydb-runtime-acl-readonly.yml");
  assert.match(source, /POSITIVE_CHECK_FAILED auth-runtime-cannot-read-/);
  assert.match(source, /POSITIVE_CHECK_FAILED app-runtime-cannot-read-/);
  assert.match(source, /for table in accounts auth_identity_keys password_reset_requests nickname_blocklist/);
  assert.match(source, /SECURITY_FAIL app-runtime-can-read-\$table/);
  assert.match(source, /IMPERSONATION_UNAVAILABLE/);
  assert.match(source, /return 1/);
});


test("bearer session transport is explicitly limited to the isolated Yandex test stack", async () => {
  assert.match(deploy, /AUTH_ALLOW_BEARER_TEST_SESSIONS=true/);
  const handler = await read("auth-prototype/http-handler.js");
  assert.match(handler, /options\.allowBearerTestSessions === true/);
  assert.match(handler, /test_session = \{/);
});
