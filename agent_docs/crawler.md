# Crawler internals

## Code layout (apps/crawler/src/)
config.ts, vortex.ts, db.ts, store.ts, scheduler.ts, snapshots.ts, crawler.ts, migrate.ts, lookup.ts, stats.ts, renames.ts. Shared types, schema SQL, and helper queries live in packages/core/src/.

## Main loop (apps/crawler/src/crawler.ts)
1. Edge watch first: check for new signups past max_id.
2. Website refresh queue (refresh_queue table): served next, capped at ~0.5 req/s (one item per 2000 ms), so a flood of queued requests can't starve regular refresh or backfill. Queue items don't count toward the fair-share split.
3. Refresh and backfill under fair 50/50 shares. Each 50% is a minimum, not a cap: capacity one side doesn't use goes to the other, so backfill often runs above 50%. Refresh gets 100% once the backfill is done.
4. Hourly and daily snapshots (snapshots.ts), periodic retuning, and a clean stop on SIGINT/SIGTERM.

On SIGTERM/SIGINT the crawler finishes its in-flight request, calls db.close() (which also releases the Postgres advisory lock if held), logs "Stopped cleanly." and calls process.exit(0). process.exit(0) is required: without it, the event loop may stay alive (pg pool timers, PGlite WASM threads, etc.) and the process would hang.

## Postgres advisory lock (apps/crawler/src/db.ts)
Only one crawler may run against the same Postgres server at once. openDb({ holdLock: true }) acquires pg_try_advisory_lock("NVLT", 1) on a dedicated pg.Client. The lock is held for the life of the process. db.close() ends the lock client first (releasing the lock immediately) then drains the pool, so the new container can acquire the lock as soon as the old one calls db.close(). The new container retries for up to 30 s; Railway's rolling deploy normally completes well within that window.

## Re-check scheduling (apps/crawler/src/scheduler.ts)
Each account's re-check interval combines three things: its learned change rate, an activity signal, and its importance. These are combined with a square-root rule. A constant K is auto-tuned so the total fits the request budget. K is retuned every 10 minutes, and intervals are clamped between 10 minutes and 7 days.

## Saving (apps/crawler/src/store.ts)
Upserts the account, detects changes, writes name_history rows, sets next_check_at, and inserts into the events table. new_account is only emitted if created_at is within 24 h of now (backfill discovers old accounts — those are not signups).

## Testing
Test against a fake server or local PGlite, never against Vortex at higher speed. Railway redeploys on every push to main and the crawler resumes from crawl_state, so test before pushing. Run: npx tsx tests/test-fixes.ts (uses a fake Vortex server on port 3999 and a temp PGlite). Set PGLITE_PATH to a custom directory to avoid touching ./data/pglite during tests.
