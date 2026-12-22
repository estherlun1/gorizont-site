import { Driver } from "@ydbjs/core";
import { AccessTokenCredentialsProvider } from "@ydbjs/auth/access-token";
import { query } from "@ydbjs/query";
import { createYdbRuntimeClientManager } from "./ydb-runtime-client.js";
import { createAuthHttpHandler, AUTH_ROUTE_ALLOWLIST } from "./http-handler.js";
import { createYdbAuthRepository } from "./ydb-repository.js";

function jsonResponse(statusCode, message) {
  return {
    statusCode,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
    body: JSON.stringify({ error: message }),
  };
}

function allowedOriginsFrom(env) {
  return String(env.AUTH_ALLOWED_ORIGINS ?? "")
    .split(/[,\s]+/)
    .map(value => value.trim())
    .filter(Boolean);
}

/**
 * Dedicated Auth Cloud Function entrypoint.
 *
 * Only authentication routes are exposed. This function owns password hash
 * reads/writes, account registration and auth session issuance/rotation.
 * Business repositories are deliberately not initialized here.
 */
export function createAuthCloudFunctionHandler({
  DriverClass = Driver,
  queryFactory = query,
  AccessTokenCredentialsProviderClass = AccessTokenCredentialsProvider,
  repositoryFactory = createYdbAuthRepository,
  httpHandlerFactory = createAuthHttpHandler,
  env = process.env,
} = {}) {

  const withYdbClient = createYdbRuntimeClientManager({
    DriverClass,
    queryFactory,
    AccessTokenCredentialsProviderClass,
  });  return async function authCloudFunctionHandler(event, context) {
    const connectionString = env.YDB_CONNECTION_STRING;
    const rateLimitSecret = env.AUTH_RATE_LIMIT_HMAC_KEY;
    const csrfSecret = env.AUTH_CSRF_HMAC_KEY;
    const allowedOrigins = allowedOriginsFrom(env);
    const iamToken = context?.token?.access_token;

    if (!connectionString || !rateLimitSecret ||
        Buffer.byteLength(rateLimitSecret, "utf8") < 32 ||
        !csrfSecret || Buffer.byteLength(csrfSecret, "utf8") < 32 ||
        allowedOrigins.length === 0 || !iamToken) {
      return jsonResponse(503, "Сервис авторизации временно недоступен.");
    }

    try {
      return await withYdbClient({
        connectionString,
        accessToken: iamToken,
        expiresInSeconds: context?.token?.expires_in,
      }, async sql => {
              const repository = repositoryFactory(sql);
              const httpHandler = httpHandlerFactory(repository, {
                allowedRoutes: AUTH_ROUTE_ALLOWLIST,
                allowedOrigins,
                allowBearerTestSessions: env.AUTH_ALLOW_BEARER_TEST_SESSIONS === "true",
                rateLimitSecret,
                csrfSecret,
              });
                return await httpHandler(event, context);
      });
    } catch {
      // Never return or log IAM tokens, database errors, credentials, or SQL.
      return jsonResponse(503, "Сервис авторизации временно недоступен.");
    } finally {
      try {
        driver?.close();
      } catch {
        // Cleanup failures must not expose internal connection details.
      }
    }
  };
}

// Yandex Cloud Functions entry point for the dedicated Auth function.
export const handler = createAuthCloudFunctionHandler();
