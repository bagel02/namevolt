// Verifies the three v0.4 bug fixes. Run with:  npx tsx tests/test-fixes.ts
//
//   Test 1 (unit):        new_account events are only emitted for accounts with
//                         created_at within the last 24 h (issue 2).
//   Test 2 (unit):        db.close() with holdLock=true completes quickly and
//                         does not hang (PGlite code path of issue 1).
//   Test 3 (integration): Full crawl run against fake server; correct new_account
//                         events appear in the test database.
//
// Note on SIGTERM (issue 1, Postgres advisory lock path):
//   On Windows, there is no way to deliver a graceful SIGTERM to a subprocess —
//   the signal calls TerminateProcess immediately without firing handlers.
//   The fix (ending the lock client in db.close(), then calling process.exit(0))
//   is verified by code review and typecheck; confirm on Railway after deploy.
//
// Tests use a fake Vortex server and in-memory / temp PGlite — never touch production.
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { SCHEMA_SQL, type Db } from "@namevolt/core";
import { saveUser } from "../apps/crawler/src/store.js";
import type { VortexUser } from "@namevolt/core";
import { openDb } from "../apps/crawler/src/db.js";
import { start as startFakeServer, stop as stopFakeServer, FAKE_PORT } from "./fake-server.js";

const TEST_DB = "./data/test-pglite";

function makeUser(id: number, recentSignup: boolean): VortexUser {
  const created = recentSignup
    ? new Date(Date.now() - 30 * 60_000).toISOString()   // 30 min ago
    : new Date(Date.now() - 100 * 86_400_000).toISOString(); // 100 days ago
  return {
    id, username: `user${id}`, previous_usernames: [], bio: "",
    friend_count: 0, follower_count: 0, following_count: 0, visits: 0,
    online_status: "offline", created_at: created,
    is_deleted: false, is_staff: false, is_moderator: false,
    is_booster: false, is_content_creator: false, is_developer: false,
    shirt_id: null, last_seen: null,
  };
}

async function createInMemoryDb(): Promise<Db> {
  const lite = new PGlite();
  const db: Db = {
    query: (sql, params) => lite.query(sql, params) as any,
    exec:  async (sql) => { await lite.exec(sql); },
    close: () => lite.close(),
  };
  await db.exec(SCHEMA_SQL);
  return db;
}

function cleanupTestDb() {
  for (const p of [TEST_DB, `${TEST_DB}.lock`]) {
    if (existsSync(p)) rmSync(p, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Test 1: new_account event filtering (unit test)
// ---------------------------------------------------------------------------
async function testNewAccountFiltering() {
  console.log("\n[Test 1] new_account event filtering");
  const db = await createInMemoryDb();
  try {
    await saveUser(db, makeUser(100, false)); // old account — no new_account event
    await saveUser(db, makeUser(101, true));  // recent signup — new_account event
    const { rows } = await db.query<{ account_id: number }>(
      "SELECT account_id FROM events WHERE event_type = 'new_account'",
    );
    assert.equal(rows.length, 1, `Expected 1 new_account event, got ${rows.length}`);
    assert.equal(rows[0].account_id, 101, `Expected account_id 101, got ${rows[0].account_id}`);
    console.log("  PASS: only the recent account got a new_account event");
  } finally {
    await db.close();
  }
}

// ---------------------------------------------------------------------------
// Test 2: db.close() doesn't hang with holdLock=true (unit test, PGlite path)
// ---------------------------------------------------------------------------
async function testDbCloseDoesNotHang() {
  console.log("\n[Test 2] db.close() with holdLock=true completes quickly");
  cleanupTestDb();
  process.env.PGLITE_PATH = TEST_DB;
  try {
    const db = await openDb({ holdLock: true });
    // Verify lock file was created
    assert.ok(existsSync(`${TEST_DB}.lock`), "Lock file should exist after openDb with holdLock");
    // Close should complete quickly (< 2 s); if it hangs, the test runner times out
    const start = Date.now();
    await db.close();
    const elapsed = Date.now() - start;
    console.log(`  db.close() completed in ${elapsed} ms`);
    assert.ok(elapsed < 2000, `db.close() took too long: ${elapsed} ms`);
    console.log("  PASS: db.close() completed quickly");
  } finally {
    delete process.env.PGLITE_PATH;
    cleanupTestDb();
  }
}

// ---------------------------------------------------------------------------
// Test 3: Integration — crawler runs correctly against fake server
// ---------------------------------------------------------------------------
async function testCrawlerIntegration() {
  console.log("\n[Test 3] Crawler integration (fake server + temp PGlite)");
  cleanupTestDb();

  const child = spawn(
    process.execPath,
    ["--import", "tsx/esm", "apps/crawler/src/crawler.ts"],
    {
      env: {
        ...process.env,
        PGLITE_PATH: TEST_DB,
        VORTEX_BASE_URL: `http://localhost:${FAKE_PORT}`,
        REQUEST_DELAY_MS: "50",
        MISS_LIMIT: "2",
        SEED_ID: "5",
        DATABASE_URL: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let stdout = "";
  child.stdout?.on("data", (d: Buffer) => { process.stdout.write(d); stdout += d.toString(); });
  child.stderr?.on("data", (d: Buffer) => process.stderr.write(d));

  // Wait for the crawler to finish startup.
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Crawler did not reach 'Scheduler tuned' within 20 s")),
      20_000,
    );
    const poll = () => {
      if (stdout.includes("Scheduler tuned")) { clearTimeout(timer); resolve(); return; }
      setTimeout(poll, 200);
    };
    poll();
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!stdout.includes("Scheduler tuned")) {
        clearTimeout(timer);
        reject(new Error(`Crawler exited early with code ${code}`));
      }
    });
  });

  // Let it run for 1 s to finish any in-progress work, then kill it.
  await new Promise<void>((r) => setTimeout(r, 1000));
  console.log("  → killing crawler process...");
  // On Windows, process.kill(pid, 'SIGTERM') calls TerminateProcess (forced kill).
  // On Linux, it delivers a graceful SIGTERM. The graceful path is tested on Railway.
  process.kill(child.pid!, "SIGTERM");

  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => { child.kill(); resolve(); }, 5000);
    child.on("exit", () => { clearTimeout(timer); resolve(); });
  });

  // Check the events table in the test database.
  const lite = new PGlite(TEST_DB);
  try {
    const { rows } = await lite.query<{ account_id: number }>(
      "SELECT account_id FROM events WHERE event_type = 'new_account' ORDER BY account_id",
    );
    const ids = rows.map((r) => r.account_id);
    console.log(`  new_account event account_ids: ${ids.join(", ") || "(none)"}`);
    // IDs 6-8 had recent created_at in the fake server; 1-5 were old.
    assert.ok(ids.length > 0, "Expected at least one new_account event (IDs 6-8)");
    assert.ok(
      ids.every((id) => id >= 6 && id <= 8),
      `Expected only IDs 6-8 to have new_account events, got [${ids}]`,
    );
    console.log("  PASS: new_account events only for recent signups (IDs 6-8)");
  } finally {
    await lite.close();
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
await startFakeServer();
console.log(`Fake server on http://localhost:${FAKE_PORT}`);

let failed = false;
try {
  await testNewAccountFiltering();
  await testDbCloseDoesNotHang();
  await testCrawlerIntegration();
  console.log("\nAll tests PASSED.");
  console.log(
    "\nNote: SIGTERM graceful exit (issue 1 Postgres path) cannot be tested on Windows." +
    "\n      Verify on Railway after deploy: check logs for '[lock] Advisory lock acquired.'" +
    "\n      and that the new container starts within 30 s of redeploy.",
  );
} catch (err) {
  console.error("\nTest FAILED:", err);
  failed = true;
} finally {
  cleanupTestDb();
  await stopFakeServer();
}

process.exit(failed ? 1 : 0);
