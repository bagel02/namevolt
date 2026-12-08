# Crawler internals

## Main loop (src/crawler.ts)
1. Edge watch first: check for new signups past max_id.
2. Then refresh and backfill under fair 50/50 shares. Each 50% is a minimum, not a cap: capacity one side doesn't use goes to the other, so backfill often runs above 50%. Refresh gets 100% once the backfill is done.
3. Hourly and daily snapshots (src/snapshots.ts), periodic retuning, and a clean stop on SIGINT/SIGTERM.

## Re-check scheduling (src/scheduler.ts)
Each account's re-check interval combines three things: its learned change rate, an activity signal, and its importance. These are combined with a square-root rule. A constant K is auto-tuned so the total fits the request budget. K is retuned every 10 minutes, and intervals are clamped between 10 minutes and 7 days.

## Saving (src/store.ts)
Upserts the account, detects changes, writes name_history rows, and sets next_check_at.

## Testing
Test against a fake server or local PGlite, never against Vortex at higher speed. Railway redeploys on every push to main and the crawler resumes from crawl_state, so test before pushing.
