// One small wrapper so the same code works with:
//  - PGlite: a real Postgres that runs inside Node, saved to ./data (no install needed, good for your PC)
//  - pg: a normal Postgres server (what you'll use on Railway), picked when DATABASE_URL is set
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type Db, SCHEMA_SQL } from "@namevolt/core";
import { config } from "./config.js";

export type { Db };
export { SCHEMA_SQL };
// Re-export so callers that import from "./db.js" don't need to change.
export { getState, setState } from "@namevolt/core";

// "NVLT" namespace (0x4E564C54 = 1314278484) + lock number 1.
// Two int4 args avoid any BigInt serialization concerns.
const LOCK_NS = 1314278484;
const LOCK_ID = 1;

async function acquireAdvisoryLock(url: string): Promise<void> {
  const pg = await import("pg");
  const lockClient = new pg.default.Client({ connectionString: url });
  await lockClient.connect();

  const deadline = Date.now() + 30_000;
  for (;;) {
    const { rows } = await lockClient.query<{ ok: boolean }>(
      "SELECT pg_try_advisory_lock($1::int4, $2::int4) AS ok",
      [LOCK_NS, LOCK_ID],
    );
    if (rows[0].ok) {
      console.log("[lock] Advisory lock acquired.");
      break;
    }
    if (Date.now() >= deadline) {
      await lockClient.end().catch(() => {});
      throw new Error(
        "Could not acquire crawler advisory lock within 30s. " +
          "Another instance may still be shutting down. Railway will retry.",
      );
    }
    console.warn("[lock] Lock held by another instance, retrying in 2s...");
    await new Promise<void>((r) => setTimeout(r, 2_000));
  }
  // Keep the connection open for the process lifetime; closing it releases the lock.
  process.on("exit", () => { lockClient.end().catch(() => {}); });
}

// The local database can only be opened by one program at a time. The crawler holds a lock file
// so that "lookup" and "stats" refuse to open it at the same moment (which could damage it).
const LOCK = "./data/crawler.lock";

function lockIsHeld(): boolean {
  if (!existsSync(LOCK)) return false;
  const pid = Number(readFileSync(LOCK, "utf8"));
  try {
    process.kill(pid, 0); // throws if that process isn't running any more
    return pid !== process.pid;
  } catch {
    return false;
  }
}

/**
 * Open the database. By default: Postgres if DATABASE_URL is set, otherwise the local one in ./data.
 * `url` forces a specific Postgres server; `local: true` forces the local database.
 */
export async function openDb(opts: { holdLock?: boolean; url?: string; local?: boolean } = {}): Promise<Db> {
  const url = opts.local ? "" : (opts.url ?? config.databaseUrl);

  if (!url) {
    mkdirSync("./data", { recursive: true });
    if (lockIsHeld()) {
      throw new Error(
        "The crawler is running and has the local database open. Stop it first (Ctrl+C in its window), " +
          "or set DATABASE_URL to use a Postgres server, which allows many programs at once.",
      );
    }
    if (opts.holdLock) {
      writeFileSync(LOCK, String(process.pid));
      process.on("exit", () => { try { rmSync(LOCK); } catch {} });
    }
  } else if (opts.holdLock) {
    await acquireAdvisoryLock(url);
  }

  let db: Db;
  if (url) {
    const pg = await import("pg");
    const pool = new pg.default.Pool({ connectionString: url, max: 4 });
    // A dropped connection shouldn't crash silently; the next query will reconnect.
    pool.on("error", (err) => console.warn(`[db] connection problem: ${err.message}`));
    db = {
      query: (sql, params) => pool.query(sql, params as any[]) as any,
      exec: async (sql) => { await pool.query(sql); },
      close: () => pool.end(),
    };
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    const lite = new PGlite("./data/pglite");
    db = {
      query: (sql, params) => lite.query(sql, params) as any,
      exec: async (sql) => { await lite.exec(sql); },
      close: () => lite.close(),
    };
  }
  await db.exec(SCHEMA_SQL);
  return db;
}
