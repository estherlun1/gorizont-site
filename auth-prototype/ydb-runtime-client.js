/**
 * Reuses a YDB Driver and its pooled query sessions for the lifetime of a warm
 * Yandex Cloud Function execution context.
 *
 * The IAM token comes from each invocation context. A new token rotates the
 * client; an old driver is closed only after all requests using it have left.
 */
export function createYdbRuntimeClientManager({
  DriverClass,
  queryFactory,
  AccessTokenCredentialsProviderClass,
  now = Date.now,
  refreshSkewMs = 30_000,
} = {}) {
  if (typeof DriverClass !== "function" ||
      typeof queryFactory !== "function" ||
      typeof AccessTokenCredentialsProviderClass !== "function") {
    throw new TypeError("YDB runtime client dependencies are required");
  }

  const currentByConnection = new Map();

  async function closeIfIdle(entry) {
    if (!entry || !entry.retired || entry.active !== 0 || entry.closed) return;
    entry.closed = true;
    try {
      await entry.driver?.close();
    } catch {
      // Driver cleanup must not mask the request outcome.
    }
  }

  function createEntry(connectionString, accessToken, expiresInSeconds) {
    const lifetime = Number.isFinite(Number(expiresInSeconds))
      ? Math.max(1, Number(expiresInSeconds))
      : 300;
    const entry = {
      accessToken,
      expiresAt: now() + lifetime * 1000,
      active: 0,
      retired: false,
      closed: false,
      driver: null,
      sql: null,
      ready: null,
    };
    entry.ready = (async () => {
      const credentialsProvider = new AccessTokenCredentialsProviderClass({
        token: accessToken,
      });
      const driver = new DriverClass(connectionString, { credentialsProvider });
      entry.driver = driver;
      await driver.ready();
      entry.sql = queryFactory(driver);
    })();
    return entry;
  }

  return async function withYdbClient({
    connectionString,
    accessToken,
    expiresInSeconds,
  }, callback) {
    if (typeof connectionString !== "string" || !connectionString ||
        typeof accessToken !== "string" || !accessToken ||
        typeof callback !== "function") {
      throw new TypeError("YDB connection string, invocation IAM token and callback are required");
    }

    let entry = currentByConnection.get(connectionString);
    const reusable = entry &&
      !entry.retired &&
      entry.accessToken === accessToken &&
      entry.expiresAt > now() + refreshSkewMs;

    if (!reusable) {
      const previous = entry;
      entry = createEntry(connectionString, accessToken, expiresInSeconds);
      currentByConnection.set(connectionString, entry);
      if (previous) {
        previous.retired = true;
        void closeIfIdle(previous);
      }
    }

    entry.active += 1;
    try {
      await entry.ready;
      return await callback(entry.sql);
    } catch (error) {
      if (entry.driver && !entry.sql) {
        entry.retired = true;
        if (currentByConnection.get(connectionString) === entry) {
          currentByConnection.delete(connectionString);
        }
      }
      throw error;
    } finally {
      entry.active -= 1;
      await closeIfIdle(entry);
    }
  };
}
