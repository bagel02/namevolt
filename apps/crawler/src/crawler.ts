// The NameVolt crawler. Run with:  npm run crawl
//
// It does three jobs:
//   1. Edge watch: find brand-new accounts above the highest known ID (checked every minute).
//   2. Refresh:    re-check known accounts when they're due. When "due" is decided by scheduler.ts,
//                  which learns how often each account actually changes.
//   3. Backfill:   walk downward from the starting ID to collect every older account, once.
//
// Edge watch always goes first. Website refresh requests (refresh_queue) are served next.
// Refresh and backfill share the remaining requests by fixed shares (weighted fair queuing),
// so neither can starve the other.
//
// Progress is saved in the database, so you can stop it (Ctrl+C) and start it again any time.
import { config } from "./config.js";
import { openDb, getState, setState, type Db } from "./db.js";
import { fetchUser, requestCount } from "./vortex.js";
import { saveUser, markMissing } from "./store.js";
import { tuneK } from "./scheduler.js";
import { takeSnapshots } from "./snapshots.js";

// Share of requests for each job while the backfill is still running. After it finishes, refresh gets everything.
const SHARES_DURING_BACKFILL = { refresh: 0.5, backfill: 0.5 };
const RETUNE_EVERY_MS = 10 * 60_000;
const SNAPSHOT_CHECK_EVERY_MS = 5 * 60_000;
const used = { refresh: 0, backfill: 0 };

const EDGE_PEEK = 5; // quick check: how many IDs above the edge to peek at each minute
const FULL_EDGE_WALK_EVERY_MS = 60 * 60_000; // once an hour, do a deeper check in case of a big gap

let stopping = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().replace("T", " ").slice(0, 19);
const log = (msg: string) => console.log(`${stamp()}  ${msg}`);

const stats = { found: 0, missing: 0, newAccounts: 0, renames: 0 };

/** Fetch one ID, store the result, and report whether an account exists there. */
async function check(db: Db, id: number): Promise<boolean> {
  const result = await fetchUser(id);
  if (result.kind === "missing") {
    stats.missing++;
    const { rows } = await db.query("SELECT 1 FROM accounts WHERE id = $1", [id]);
    if (rows.length > 0) {
      // We knew this account but it now returns 404. Keep our record, look again tomorrow.
      log(`#${id} used to exist but now returns 404, keeping its history`);
      await db.query("UPDATE accounts SET next_check_at = $2 WHERE id = $1", [id, new Date(Date.now() + 86_400_000)]);
    }
    await markMissing(db, id);
    return false;
  }
  stats.found++;
  const saved = await saveUser(db, result.user);
  if (saved.renamedFrom !== null) {
    stats.renames++;
    log(`RENAME  #${id}: ${saved.renamedFrom} -> ${result.user.username}`);
  }
  if (saved.becameDeleted) log(`DELETED #${id} (${result.user.username})`);
  return true;
}

/** Walk upward from the highest known ID until `limit` IDs in a row are missing. */
async function edgeWalk(db: Db, limit: number, announce = true): Promise<void> {
  let max = Number(await getState(db, "max_id"));
  let id = max + 1;
  let misses = 0;
  while (misses < limit && !stopping) {
    if (await check(db, id)) {
      if (id > max && announce) {
        stats.newAccounts++;
        log(`NEW     #${id}`);
      }
      max = id;
      misses = 0;
      await setState(db, "max_id", max);
    } else {
      misses++;
    }
    id++;
  }
}

/** Quick check: peek a few IDs above the edge; if anything is there, walk properly. */
async function edgePeek(db: Db): Promise<void> {
  const max = Number(await getState(db, "max_id"));
  for (let id = max + 1; id <= max + EDGE_PEEK && !stopping; id++) {
    const { rows } = await db.query("SELECT 1 FROM accounts WHERE id = $1", [id]);
    if (rows.length > 0) continue;
    if (await check(db, id)) {
      stats.newAccounts++;
      log(`NEW     #${id}`);
      await setState(db, "max_id", Math.max(id, Number(await getState(db, "max_id"))));
      await edgeWalk(db, config.missLimit);
      return;
    }
  }
}

/** The account that has been due the longest, if any. */
async function dueId(db: Db): Promise<number | null> {
  const { rows } = await db.query<{ id: number }>(
    "SELECT id FROM accounts WHERE next_check_at <= NOW() ORDER BY next_check_at LIMIT 1",
  );
  return rows[0]?.id ?? null;
}

async function retune(db: Db, backfillDone: boolean) {
  const perDay = (1000 / config.requestDelayMs) * 86_400 * 0.95; // keep 5% for edge watch and retries
  const share = backfillDone ? 1 : SHARES_DURING_BACKFILL.refresh;
  const { K, expectedPerDay } = await tuneK(db, perDay * share);
  log(`Scheduler tuned: K=${K.toFixed(4)} days, ~${Math.round(expectedPerDay)} re-checks/day planned`);
}

/** Move the backfill one ID further down. Returns false when the backfill is finished. */
async function backfillOne(db: Db): Promise<boolean> {
  if ((await getState(db, "backfill_done")) === "true") return false;
  const cursor = Number(await getState(db, "backfill_cursor"));
  let misses = Number((await getState(db, "backfill_misses")) ?? 0);

  if (cursor < 1 || misses >= config.backfillMissLimit) {
    const { rows } = await db.query<{ min: number }>("SELECT MIN(id) AS min FROM accounts");
    await setState(db, "backfill_done", true);
    await setState(db, "min_id", rows[0]?.min ?? "");
    log(`Backfill finished. Oldest account found: #${rows[0]?.min}`);
    return false;
  }

  const { rows: known } = await db.query("SELECT 1 FROM accounts WHERE id = $1", [cursor]);
  if (known.length === 0) {
    misses = (await check(db, cursor)) ? 0 : misses + 1;
  } else {
    misses = 0;
  }
  await setState(db, "backfill_cursor", cursor - 1);
  await setState(db, "backfill_misses", misses);
  return true;
}

/**
 * Atomically dequeue and serve the oldest pending website refresh request.
 * Returns true if a request was served (and one rate-limit slot was consumed).
 * FOR UPDATE SKIP LOCKED prevents double-serving if ever two processes share a DB.
 */
async function serveRefreshQueue(db: Db): Promise<boolean> {
  const { rows } = await db.query<{ account_id: number }>(
    `DELETE FROM refresh_queue
     WHERE id = (SELECT id FROM refresh_queue ORDER BY inserted_at LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING account_id`,
  );
  if (!rows.length) return false;
  log(`QUEUE   #${rows[0].account_id}`);
  await check(db, rows[0].account_id); // fetchUser() enforces the rate limit as normal
  return true;
}

async function main() {
  const db = await openDb({ holdLock: true });
  log(`Database ready (${config.databaseUrl ? "Postgres server" : "local, ./data"}). Target: ${config.baseUrl}`);

  // First run: start just below the seed ID; the edge walk will find everything above it.
  if ((await getState(db, "max_id")) === null) {
    await setState(db, "max_id", config.seedId - 1);
    await setState(db, "backfill_cursor", config.seedId - 1);
    await setState(db, "backfill_misses", 0);
    log(`First run. Starting from account #${config.seedId}.`);
  }

  const stop = () => {
    if (stopping) process.exit(1);
    stopping = true;
    log("Stopping after the current request... (press Ctrl+C again to force)");
  };
  process.on("SIGINT", stop); // Ctrl+C
  process.on("SIGTERM", stop); // Railway sends this when redeploying

  log("Checking for accounts created since the last run...");
  await edgeWalk(db, config.missLimit, false);
  log(`Newest account: #${await getState(db, "max_id")}`);

  let nextEdgePeek = Date.now() + config.edgeCheckSeconds * 1000;
  let nextFullWalk = Date.now() + FULL_EDGE_WALK_EVERY_MS;
  let nextQueueSlot = 0; // allows queue service immediately on the first tick
  let nextReport = Date.now() + 60_000;
  let backfillDone = (await getState(db, "backfill_done")) === "true";
  await retune(db, backfillDone);
  let nextRetune = Date.now() + RETUNE_EVERY_MS;
  let nextSnapshot = 0;

  while (!stopping) {
    const now = Date.now();
    if (now >= nextFullWalk) {
      await edgeWalk(db, config.missLimit);
      nextFullWalk = now + FULL_EDGE_WALK_EVERY_MS;
    } else if (now >= nextEdgePeek) {
      await edgePeek(db);
      nextEdgePeek = now + config.edgeCheckSeconds * 1000;
    } else if (now >= nextSnapshot) {
      const written = await takeSnapshots(db);
      if (written.length) log(`Snapshot saved: ${written.join(", ")}`);
      nextSnapshot = now + SNAPSHOT_CHECK_EVERY_MS;
    } else if (now >= nextRetune) {
      await retune(db, backfillDone);
      nextRetune = now + RETUNE_EVERY_MS;
    } else if (Date.now() >= nextQueueSlot && await serveRefreshQueue(db)) {
      // served a website refresh request; cap queue at ~0.5 req/s so it can't starve refresh/backfill
      nextQueueSlot = Date.now() + 2000;
    } else {
      const due = await dueId(db);
      // Pick the job that's furthest below its fair share.
      const preferBackfill =
        !backfillDone &&
        (due === null ||
          used.backfill / SHARES_DURING_BACKFILL.backfill <= used.refresh / SHARES_DURING_BACKFILL.refresh);
      if (preferBackfill) {
        used.backfill++;
        if (!(await backfillOne(db))) {
          backfillDone = true;
          await retune(db, backfillDone);
        }
      } else if (due !== null) {
        used.refresh++;
        await check(db, due);
      } else {
        await sleep(1000); // nothing to do right now
      }
    }

    if (Date.now() >= nextReport) {
      const { rows } = await db.query<{ n: string }>("SELECT COUNT(*) AS n FROM accounts");
      const cursor = await getState(db, "backfill_cursor");
      const done = (await getState(db, "backfill_done")) === "true";
      log(
        `accounts=${rows[0].n}  requests=${requestCount}  found=${stats.found}  404s=${stats.missing}` +
          `  new=${stats.newAccounts}  renames=${stats.renames}  newest=#${await getState(db, "max_id")}` +
          `  backfill=${done ? "done" : `at #${cursor}`}  split=${used.refresh}/${used.backfill} (refresh/backfill)`,
      );
      nextReport = Date.now() + 60_000;
    }
  }

  await db.close(); // also releases the Postgres advisory lock (if held)
  log("Stopped cleanly.");
  process.exit(0); // needed: without this the event loop may keep running (pg pool timers, etc.)
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
