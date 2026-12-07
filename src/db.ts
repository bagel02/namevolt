// One small wrapper so the same code works with:
//  - PGlite: a real Postgres that runs inside Node, saved to ./data (no install needed, good for your PC)
//  - pg: a normal Postgres server (what you'll use on Railway), picked when DATABASE_URL is set
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { config } from "./config.js";

export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

const SCHEMA = `
-- One row per Vortex account: its latest known state.
CREATE TABLE IF NOT EXISTS accounts (
  id                 INTEGER PRIMARY KEY,
  username           TEXT NOT NULL,
  username_lower     TEXT NOT NULL,
  bio                TEXT,
  created_at         TIMESTAMPTZ,
  last_seen          TIMESTAMPTZ,          -- used privately for crawl priority; don't publish
  online_status      TEXT,
  is_deleted         BOOLEAN NOT NULL DEFAULT FALSE,
  is_staff           BOOLEAN NOT NULL DEFAULT FALSE,
  is_moderator       BOOLEAN NOT NULL DEFAULT FALSE,
  is_booster         BOOLEAN NOT NULL DEFAULT FALSE,
  is_content_creator BOOLEAN NOT NULL DEFAULT FALSE,
  is_developer       BOOLEAN NOT NULL DEFAULT FALSE,
  shirt_id           INTEGER,
  friend_count       INTEGER,
  follower_count     INTEGER,
  following_count    INTEGER,
  visits             INTEGER,
  previous_usernames JSONB NOT NULL DEFAULT '[]',
  first_crawled_at   TIMESTAMPTZ NOT NULL,
  last_crawled_at    TIMESTAMPTZ NOT NULL,
  next_check_at      TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS accounts_username_lower ON accounts (username_lower);
CREATE INDEX IF NOT EXISTS accounts_next_check ON accounts (next_check_at);

-- Every name every account has had. This powers "everyone who's ever been named bagel".
-- source = 'crawl'  -> we saw it ourselves, so first_seen/last_seen are real dates
-- source = 'vortex' -> came from Vortex's previous_usernames list, dates unknown
CREATE TABLE IF NOT EXISTS name_history (
  id             SERIAL PRIMARY KEY,
  user_id        INTEGER NOT NULL,
  username       TEXT NOT NULL,
  username_lower TEXT NOT NULL,
  source         TEXT NOT NULL,
  first_seen     TIMESTAMPTZ,
  last_seen      TIMESTAMPTZ,
  is_current     BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS name_history_lower ON name_history (username_lower);
CREATE INDEX IF NOT EXISTS name_history_user ON name_history (user_id);

-- IDs that returned 404 (gaps), so we don't keep re-asking for them.
CREATE TABLE IF NOT EXISTS missing_ids (
  id         INTEGER PRIMARY KEY,
  checked_at TIMESTAMPTZ NOT NULL
);

-- Added in v0.2 (smarter scheduling). Safe to run on an existing database.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS change_count    INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS observed_days   DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS last_changed_at TIMESTAMPTZ;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS priority        DOUBLE PRECISION NOT NULL DEFAULT 0.03;

-- Added in v0.3: snapshots. These only ever hold totals, never anything about one person.
-- Trends (shirts, activity, the city-lights map) are built from these, and they can't be
-- recreated later, so the crawler writes one row per hour / per day from now on.
CREATE TABLE IF NOT EXISTS hourly_stats (
  hour           TIMESTAMPTZ PRIMARY KEY,
  total_accounts INTEGER NOT NULL,
  max_id         INTEGER,
  online_now     INTEGER NOT NULL,
  active_1h      INTEGER NOT NULL,
  active_1d      INTEGER NOT NULL,
  new_accounts   INTEGER NOT NULL,          -- accounts created in the previous hour
  backfill_done  BOOLEAN NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_stats (
  day              DATE PRIMARY KEY,
  taken_at         TIMESTAMPTZ NOT NULL,
  total_accounts   INTEGER NOT NULL,
  max_id           INTEGER,
  active_1d        INTEGER NOT NULL,
  active_7d        INTEGER NOT NULL,
  active_30d       INTEGER NOT NULL,
  signups_prev_day INTEGER NOT NULL,
  deleted_total    INTEGER NOT NULL,
  renamed_accounts INTEGER NOT NULL,
  renames_prev_day INTEGER NOT NULL,
  staff            INTEGER NOT NULL,
  moderators       INTEGER NOT NULL,
  boosters         INTEGER NOT NULL,
  creators         INTEGER NOT NULL,
  developers       INTEGER NOT NULL,
  short_names      INTEGER NOT NULL,          -- names of 3 characters or fewer
  backfill_done    BOOLEAN NOT NULL           -- false = totals were still growing from the backfill
);

CREATE TABLE IF NOT EXISTS daily_shirts (
  day           DATE NOT NULL,
  shirt_id      INTEGER NOT NULL,
  wearers       INTEGER NOT NULL,
  active_wearers INTEGER NOT NULL,            -- wearers active in the last 7 days
  PRIMARY KEY (day, shirt_id)
);

-- Small key/value store for crawler progress (highest ID, backfill position, ...).
CREATE TABLE IF NOT EXISTS crawl_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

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

export const SCHEMA_SQL = SCHEMA;

/**
 * Open the database. By default: Postgres if DATABASE_URL is set, otherwise the local one in ./data.
 * `url` forces a specific Postgres server; `local: true` forces the local database.
 */
export async function openDb(opts: { holdLock?: boolean; url?: string; local?: boolean } = {}): Promise<Db> {
  let db: Db;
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
  }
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
  await db.exec(SCHEMA);
  return db;
}

export async function getState(db: Db, key: string): Promise<string | null> {
  const { rows } = await db.query<{ value: string }>("SELECT value FROM crawl_state WHERE key = $1", [key]);
  return rows[0]?.value ?? null;
}

export async function setState(db: Db, key: string, value: string | number | boolean): Promise<void> {
  await db.query(
    `INSERT INTO crawl_state (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, String(value)],
  );
}
