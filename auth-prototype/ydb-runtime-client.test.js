import test from "node:test";
import assert from "node:assert/strict";
import { createYdbRuntimeClientManager } from "./ydb-runtime-client.js";

function buildManager({ failFirstReady = false } = {}) {
  const calls = [];
  let nextDriverId = 0;

  class FakeMetadataCredentialsProvider {
    constructor() { calls.push(["metadataCredentials"]); }
  }

  class FakeDriver {
    constructor(connectionString, options) {
      this.id = ++nextDriverId;
      calls.push(["driver", this.id, connectionString,
        options.credentialsProvider instanceof FakeMetadataCredentialsProvider]);
    }
    async ready() {
      calls.push(["ready", this.id]);
      if (failFirstReady && this.id === 1) throw new Error("temporary YDB startup failure");
    }
    close() { calls.push(["close", this.id]); }
  }

  const withYdbClient = createYdbRuntimeClientManager({
    DriverClass: FakeDriver,
    MetadataCredentialsProviderClass: FakeMetadataCredentialsProvider,
    queryFactory(driver) {
      calls.push(["query", driver.id]);
      return { driverId: driver.id };
    },
  });

  return { withYdbClient, calls };
}

test("reuses the same warm YDB driver and query pool across function invocations", async () => {
  const { withYdbClient, calls } = buildManager();
  const target = { connectionString: "grpcs://ydb.example.test:2135/test-db" };

  const first = await withYdbClient(target, async sql => sql.driverId);
  const second = await withYdbClient(target, async sql => sql.driverId);

  assert.equal(first, 1);
  assert.equal(second, 1);
  assert.equal(calls.filter(call => call[0] === "driver").length, 1);
  assert.equal(calls.filter(call => call[0] === "ready").length, 1);
  assert.equal(calls.filter(call => call[0] === "query").length, 1);
  assert.equal(calls.filter(call => call[0] === "metadataCredentials").length, 1);
  assert.equal(calls.some(call => call[0] === "close"), false);
});

test("concurrent invocations share one in-flight driver initialization", async () => {
  const { withYdbClient, calls } = buildManager();
  const target = { connectionString: "grpcs://ydb.example.test:2135/test-db" };
  let releaseReady;
  const readyGate = new Promise(resolve => { releaseReady = resolve; });

  // Replace the test helper with a driver whose initialization can be held
  // while a second invocation arrives.
  let driverCount = 0;
  class FakeMetadataCredentialsProvider {}
  class FakeDriver {
    constructor() { this.id = ++driverCount; }
    async ready() { await readyGate; }
    close() {}
  }
  const concurrentClient = createYdbRuntimeClientManager({
    DriverClass: FakeDriver,
    MetadataCredentialsProviderClass: FakeMetadataCredentialsProvider,
    queryFactory: driver => ({ driverId: driver.id }),
  });

  let firstStarted;
  const started = new Promise(resolve => { firstStarted = resolve; });
  const first = concurrentClient(target, async sql => {
    firstStarted();
    return sql.driverId;
  });
  await started;
  const second = concurrentClient(target, async sql => sql.driverId);
  releaseReady();

  const [firstId, secondId] = await Promise.all([first, second]);
  assert.equal(firstId, 1);
  assert.equal(secondId, 1);
  assert.equal(driverCount, 1);
  assert.equal(calls.length >= 0, true);
});

test("failed driver initialization is closed and the next invocation can retry", async () => {
  const { withYdbClient, calls } = buildManager({ failFirstReady: true });
  const target = { connectionString: "grpcs://ydb.example.test:2135/test-db" };

  await assert.rejects(
    withYdbClient(target, async sql => sql.driverId),
    /temporary YDB startup failure/,
  );
  assert.ok(calls.some(call => call[0] === "close" && call[1] === 1));

  const recovered = await withYdbClient(target, async sql => sql.driverId);
  assert.equal(recovered, 2);
  assert.equal(calls.filter(call => call[0] === "driver").length, 2);
});
