import { MetadataCredentialsProvider } from "@ydbjs/auth/metadata";

/**
 * Holds one YDB driver/query client for each warm Cloud Function execution
 * context. @ydbjs/query keeps a session pool on this driver; callers must not
 * close it at the end of each HTTP request.
 *
 * MetadataCredentialsProvider obtains and refreshes the function service
 * account IAM token automatically, so a cached driver never retains an
 * invocation-scoped, expiring access token.
 */
export function createYdbRuntimeClientManager({
  DriverClass,
  queryFactory,
  MetadataCredentialsProviderClass = MetadataCredentialsProvider,
} = {}) {
  if (typeof DriverClass !== "function" ||
      typeof queryFactory !== "function" ||
      typeof MetadataCredentialsProviderClass !== "function") {
    throw new TypeError("YDB runtime client dependencies are required");
  }

  const clients = new Map();

  return async function withYdbClient({ connectionString }, callback) {
    if (typeof connectionString !== "string" || !connectionString ||
        typeof callback !== "function") {
      throw new TypeError("YDB connection string and callback are required");
    }

    let entry = clients.get(connectionString);
    if (!entry) {
      entry = {
        active: 0,
        closed: false,
        driver: null,
        sql: null,
        ready: null,
      };
      // Publish the in-flight initialization immediately so concurrent
      // invocations share one Driver and one query session pool.
      clients.set(connectionString, entry);
      entry.ready = (async () => {
        const credentialsProvider = new MetadataCredentialsProviderClass();
        const driver = new DriverClass(connectionString, { credentialsProvider });
        entry.driver = driver;
        await driver.ready();
        entry.sql = queryFactory(driver);
      })();
    }

    entry.active += 1;
    try {
      await entry.ready;
      return await callback(entry.sql);
    } catch (error) {
      // Only retire a client whose initialization failed. Application errors
      // must not discard a healthy shared connection pool.
      if (entry.driver && !entry.sql) {
        if (clients.get(connectionString) === entry) clients.delete(connectionString);
        if (!entry.closed) {
          entry.closed = true;
          try { await entry.driver.close(); } catch { /* preserve original error */ }
        }
      }
      throw error;
    } finally {
      entry.active -= 1;
    }
  };
}
