// The complete database schema. Applied by openDb() on every connection (all statements are
// idempotent), so deploying a new version automatically migrates existing databases.

export const SCHEMA_SQL = `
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

-- Added in v0.4: website refresh requests and event log.

-- Website inserts (account_id) ON CONFLICT DO NOTHING to request a fresh Vortex fetch.
-- The crawler serves these before regular refresh/backfill (priority lane), inside the
-- existing rate limit. After serving, the row is deleted.
CREATE TABLE IF NOT EXISTS refresh_queue (
  id          SERIAL PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  inserted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT refresh_queue_one_per_account UNIQUE (account_id)
);
CREATE INDEX IF NOT EXISTS refresh_queue_inserted ON refresh_queue (inserted_at);

-- Append-only log of notable account events detected by the crawler.
-- event_type: 'new_account' | 'renamed' | 'deleted' | 'shirt_changed' | 'badge_changed'
-- No FK on account_id so events survive any future soft-delete logic.
CREATE TABLE IF NOT EXISTS events (
  id          BIGSERIAL PRIMARY KEY,
  account_id  INTEGER NOT NULL,
  event_type  TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  payload     JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS events_account_time ON events (account_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS events_type_time    ON events (event_type, occurred_at DESC);
CREATE INDEX IF NOT EXISTS events_occurred     ON events (occurred_at DESC);
`;
