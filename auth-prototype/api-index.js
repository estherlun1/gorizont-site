import { Driver } from "@ydbjs/core";
import { AccessTokenCredentialsProvider } from "@ydbjs/auth/access-token";
import { query } from "@ydbjs/query";
import { createYdbRuntimeClientManager } from "./ydb-runtime-client.js";
import { createAuthHttpHandler, APP_ROUTE_ALLOWLIST } from "./http-handler.js";
import { createYdbAppSessionRepository } from "./ydb-app-session-repository.js";
import { createYdbSupportRepository } from "./ydb-support-repository.js";
import { createYdbNotificationsRepository } from "./ydb-notifications-repository.js";
import { createYdbSocialRepository } from "./ydb-social-repository.js";
import { createYdbEconomyRepository } from "../economy-prototype/ydb-economy-repository.js";
import { createAvatarFunctionClient } from "./avatar-function-client.js";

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
 * Dedicated general application API Cloud Function entrypoint.
 *
 * Uses a restricted repository that can validate existing sessions and read
 * profile/staff state, but has no account/password/identity-key/session-write
 * methods. Auth-only routes are rejected by an immutable route allowlist.
 */
export function createAppApiCloudFunctionHandler({
  DriverClass = Driver,
  queryFactory = query,
  AccessTokenCredentialsProviderClass = AccessTokenCredentialsProvider,
  sessionRepositoryFactory = createYdbAppSessionRepository,
  economyRepositoryFactory = createYdbEconomyRepository,
  supportRepositoryFactory = createYdbSupportRepository,
  notificationsRepositoryFactory = createYdbNotificationsRepository,
  socialRepositoryFactory = createYdbSocialRepository,
  httpHandlerFactory = createAuthHttpHandler,
  avatarUploaderFactory = createAvatarFunctionClient,
  fetchImpl = globalThis.fetch,
  env = process.env,
} = {}) {

  const withYdbClient = createYdbRuntimeClientManager({
    DriverClass,
    queryFactory,
    AccessTokenCredentialsProviderClass,
  });  return async function appApiCloudFunctionHandler(event, context) {
    const connectionString = env.YDB_CONNECTION_STRING;
    const rateLimitSecret = env.AUTH_RATE_LIMIT_HMAC_KEY;
    const csrfSecret = env.AUTH_CSRF_HMAC_KEY;
    const allowedOrigins = allowedOriginsFrom(env);
    const iamToken = context?.token?.access_token;

    if (!connectionString || !rateLimitSecret ||
        Buffer.byteLength(rateLimitSecret, "utf8") < 32 ||
        !csrfSecret || Buffer.byteLength(csrfSecret, "utf8") < 32 ||
        allowedOrigins.length === 0 || !iamToken) {
      return jsonResponse(503, "Сервис сайта временно недоступен.");
    }

    try {
      return await withYdbClient({
        connectionString,
        accessToken: iamToken,
        expiresInSeconds: context?.token?.expires_in,
      }, async sql => {
              const repository = sessionRepositoryFactory(sql);
              const economyRepository = economyRepositoryFactory(sql);
              const supportRepository = supportRepositoryFactory(sql);
              const notificationsRepository = notificationsRepositoryFactory(sql);
              const socialRepository = socialRepositoryFactory(sql);
              const avatarUploader = avatarUploaderFactory({
                functionId: env.AVATAR_STORAGE_FUNCTION_ID,
                fetchImpl,
              });
              const httpHandler = httpHandlerFactory(repository, {
                allowedRoutes: APP_ROUTE_ALLOWLIST,
                economyRepository,
                supportRepository,
                notificationsRepository,
                socialRepository,
                avatarUploader,
                allowedOrigins,
                allowBearerTestSessions: env.AUTH_ALLOW_BEARER_TEST_SESSIONS === "true",
                rateLimitSecret,
                csrfSecret,
              });
                return await httpHandler(event, context);
      });
    } catch {
      // Never return or log IAM tokens, database errors, credentials, or SQL.
      return jsonResponse(503, "Сервис сайта временно недоступен.");
    } finally {
      try {
        driver?.close();
      } catch {
        // Cleanup failures must not expose internal connection details.
      }
    }
  };
}

// Yandex Cloud Functions entry point for the general App API.
export const handler = createAppApiCloudFunctionHandler();
