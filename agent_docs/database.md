# Database

The exact schema lives in src/db.ts (CREATE ... IF NOT EXISTS, ADD COLUMN IF NOT EXISTS). Read it for column lists. This file covers meaning and gotchas only.

## accounts
One row per Vortex account, holding its latest state.
- Use `username_lower` (indexed) for every name search.
- `created_at` is the real join date from Vortex. `first_crawled_at` is when we first saw the account.
- `previous_usernames` (jsonb) comes straight from Vortex.
- `last_seen`, `online_status`, `next_check_at`, `change_count`, `observed_days` and `priority` are for crawl scheduling only. Never expose them per person.

## name_history
Every name each account has had.
- `source='crawl'`: we saw it ourselves, so first_seen and last_seen are real dates of observation.
- `source='vortex'`: came from previous_usernames and has no dates.
- Careful: for an account's first row, `first_seen` is when the crawler first saw the name, not when the player picked it. For an account's original name, use `accounts.created_at` as the "had it since" date. `first_seen` is the true rename time only for names that changed while we were watching.
- `is_current` marks the current name.
- To find everyone who's been named bagel: `WHERE username_lower = 'bagel'`.

## Other tables
- missing_ids: IDs that returned 404.
- crawl_state: key/value progress (max_id, backfill_cursor, backfill_misses, backfill_done, min_id).
- hourly_stats, daily_stats, daily_shirts: totals only, starting 2026-12-07. These can't be backfilled. Base trends and charts on them, not on scans of accounts.

## Migrations
Only add tables, columns and indexes. Never drop, delete or rewrite history. The Stop hook fails on DELETE/TRUNCATE against protected tables and on DROP TABLE/COLUMN.
