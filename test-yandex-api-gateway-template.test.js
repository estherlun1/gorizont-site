import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

const template = await readFile(new URL("./deployment/yandex/api-gateway.openapi.template.yaml", import.meta.url), "utf8");

test("all credential and password-reset routes are explicitly routed to the dedicated Auth Function", () => {
  const routes = [
    "register", "login", "refresh", "logout", "csrf", "change-password",
    "change-temporary-password", "admin/reset-password",
    "password-reset-requests", "password-reset/complete", "admin/password-reset-link", "admin/update-participant-email", "admin/password-reset-requests", "update-nickname", "admin/update-participant-nickname",
  ];
  for (const route of routes) {
    const marker = `/api/v1/auth/${route}:`;
    const start = template.indexOf(marker);
    assert.notEqual(start, -1, `missing Auth route: ${route}`);
    const next = template.indexOf("\n  /api/v1/", start + marker.length);
    const block = template.slice(start, next === -1 ? undefined : next);
    assert.match(block, /function_id: __AUTH_FUNCTION_ID__/);
    assert.match(block, /service_account_id: __API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID__/);
  }
});

test("non-Auth API routes are forwarded to App API through a greedy path", () => {
  const marker = "/api/v1/{proxy+}:";
  const start = template.indexOf(marker);
  assert.notEqual(start, -1);
  const block = template.slice(start);
  assert.match(block, /x-yc-apigateway-any-method:/);
  assert.match(block, /function_id: __APP_API_FUNCTION_ID__/);
  assert.match(block, /service_account_id: __API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID__/);
  assert.match(block, /payload_format_version: "1.0"/);
});

test("Gateway uses payload v1.0 for the real path and multi-value Set-Cookie compatibility", () => {
  const integrations = template.match(/payload_format_version: "1\.0"/g) ?? [];
  assert.equal(integrations.length, 16);
  assert.doesNotMatch(template, /service_account_id:\s*__AUTH_FUNCTION_ID__/);
});

test("renderer substitutes only validated function and invocation identity IDs", () => {
  const result = spawnSync(process.execPath, ["scripts/render-yandex-api-gateway.mjs"], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      AUTH_FUNCTION_ID: "d4e6exampleauth123",
      APP_API_FUNCTION_ID: "d4e6exampleapp123",
      AUTH_RUNTIME_SERVICE_ACCOUNT_ID: "ajemq3g7s6634k97a231",
      APP_API_RUNTIME_SERVICE_ACCOUNT_ID: "ajepu2gibl0v08v4kvjs",
      API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID: "aje6gatewayinvoker123",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /function_id: d4e6exampleauth123/);
  assert.match(result.stdout, /function_id: d4e6exampleapp123/);
  assert.match(result.stdout, /service_account_id: aje6gatewayinvoker123/);
  assert.doesNotMatch(result.stdout, /__[A-Z0-9_]+__/);
});

test("renderer fails closed when any deployment identity is missing", () => {
  const result = spawnSync(process.execPath, ["scripts/render-yandex-api-gateway.mjs"], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      AUTH_FUNCTION_ID: "d4e6exampleauth123",
      APP_API_FUNCTION_ID: "",
      APP_API_RUNTIME_SERVICE_ACCOUNT_ID: "ajepu2gibl0v08v4kvjs",
      API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID: "aje6gatewayinvoker123",
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /APP_API_FUNCTION_ID/);
});
