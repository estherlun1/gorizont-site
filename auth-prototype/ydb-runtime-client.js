import { CredentialsProvider } from "@ydbjs/auth";

/**
 * Reuses one YDB Driver per serverless runtime process while refreshing the
 * invocation-scoped IAM token before each request. Yandex Cloud Functions reuse
 * warm Node.js module state; rebuilding and closing the Driver on every request
 * discards its gRPC channels and endpoint discovery cache.
 */
class InvocationTokenCredentialsProvider extends CredentialsProvider {
  #token = null;

  setToken(token) {
    if (typeof token !== "string" || token.length < 20) {
      throw new TypeError("A valid Yandex Cloud IAM token is required");
    }
    this.#token = token;
  }

  async getToken(_force = false, signal) {
    signal?.throwIfAborted();
    if (!this.#token) throw new Error("Yandex Cloud IAM token is unavailable");
    return this.#token;
  }
}

const pools = new WeakMap();

function poolFor(DriverClass) {
  let pool = pools.get(DriverClass);
  if (!pool) {
    pool = new Map();
    pools.set(DriverClass, pool);
  }
  return pool;
}

export async function getYdbRuntimeClient({
  connectionString,
  accessToken,
  DriverClass,
  queryFactory,
}) {
  if (typeof DriverClass !== "function" || typeof queryFactory !== "function") {
    throw new TypeError("YDB Driver and query factories are required");
  }
  if (typeof connectionString !== "string" || !connectionString ||
      typeof accessToken !== "string" || accessToken.length < 20) {
    throw new TypeError("YDB connection settings and invocation IAM token are required");
  }

  const pool = poolFor(DriverClass);
  let state = pool.get(connectionString);
  if (!state) {
    const credentialsProvider = new InvocationTokenCredentialsProvider();
    credentialsProvider.setToken(accessToken);
    const driver = new DriverClass(connectionString, { credentialsProvider });
    state = {
      driver,
      credentialsProvider,
      sql: null,
      ready: null,
    };
    state.ready = Promise.resolve().then(async () => {
      await driver.ready();
      state.sql = queryFactory(driver);
      return state;
    }).catch(error => {
      if (pool.get(connectionString) === state) pool.delete(connectionString);
      try { driver.close?.(); } catch { /* Best-effort broken-driver cleanup. */ }
      throw error;
    });
    pool.set(connectionString, state);
  }

  // All invocations of a given function use the same runtime service account.
  // Updating before dispatch keeps the pooled Driver from retaining an expired
  // context token while preserving its warm gRPC connections.
  state.credentialsProvider.setToken(accessToken);
  try {
    await state.ready;
  } catch (error) {
    if (pool.get(connectionString) === state) pool.delete(connectionString);
    try { state.driver.close?.(); } catch { /* Best-effort broken-driver cleanup. */ }
    throw error;
  }
  return { driver: state.driver, sql: state.sql };
}

/** Test/process-shutdown helper; production invocations never close the warm pool. */
export function closeYdbRuntimeClientPool(DriverClass) {
  const pool = pools.get(DriverClass);
  if (!pool) return;
  for (const state of pool.values()) {
    try { state.driver.close?.(); } catch { /* Best effort. */ }
  }
  pool.clear();
  pools.delete(DriverClass);
}
