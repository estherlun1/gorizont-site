import { Driver } from "@ydbjs/core";
import { AccessTokenCredentialsProvider } from "@ydbjs/auth/access-token";
import { query } from "@ydbjs/query";
import { createAuthHttpHandler } from "./http-handler.js";
import { createYdbAuthRepository } from "./ydb-repository.js";
import { createYdbSupportRepository } from "./ydb-support-repository.js";
import { createYdbNotificationsRepository } from "./ydb-notifications-repository.js";
import { createYdbSocialRepository } from "./ydb-social-repository.js";
import { createYdbEconomyRepository } from "../economy-prototype/ydb-economy-repository.js";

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
    .split(",")
    .map(value => value.trim())
    .filter(Boolean);
}

/**
 * Build an injectable Cloud Functions handler. A fresh YDB Driver is created
 * per invocation so the short-lived IAM token from that invocation context is
 * never retained beyond it. The driver is always closed after the request.
 */
export function createAuthCloudFunctionHandler({
  DriverClass = Driver,
  queryFactory = query,
  AccessTokenCredentialsProviderClass = AccessTokenCredentialsProvider,
  repositoryFactory = createYdbAuthRepository,
  economyRepositoryFactory = createYdbEconomyRepository,
  supportRepositoryFactory = createYdbSupportRepository,
  notificationsRepositoryFactory = createYdbNotificationsRepository,
  socialRepositoryFactory = createYdbSocialRepository,
  httpHandlerFactory = createAuthHttpHandler,
  env = process.env,
} = {}) {
  return async function authCloudFunctionHandler(event, context) {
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

    let driver;
    try {
      const credentialsProvider = new AccessTokenCredentialsProviderClass({ token: iamToken });
      driver = new DriverClass(connectionString, { credentialsProvider });
      await driver.ready();

      const sql = queryFactory(driver);
      const repository = repositoryFactory(sql);
      const economyRepository = economyRepositoryFactory(sql);
      const supportRepository = supportRepositoryFactory(sql);
      const notificationsRepository = notificationsRepositoryFactory(sql);
      const socialRepository = socialRepositoryFactory(sql);
      const httpHandler = httpHandlerFactory(repository, {
        economyRepository,
        supportRepository,
        notificationsRepository,
        socialRepository,
        allowedOrigins,
        rateLimitSecret,
        csrfSecret,
        avatarStorageBucket: env.AVATAR_STORAGE_BUCKET,
        avatarPublicBaseUrl: env.AVATAR_PUBLIC_BASE_URL,
      });
      return await httpHandler(event, context);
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

// Yandex Cloud Functions entry point: index.handler
export const handler = createAuthCloudFunctionHandler();
