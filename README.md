# NameVolt crawler

Collects every Vortex account from `playvortex.io/api/users/<id>` and keeps a history of every username each account has had. This is the data side of NameVolt. The website comes later and reads from the same database.

## Run it on Windows

1. Install **Node.js LTS** from https://nodejs.org (use the default options).
2. Unzip this folder somewhere, e.g. `Documents\namevolt`.
3. Open the folder, click the address bar, type `cmd` and press Enter. A terminal opens in that folder.
4. Install the dependencies (only needed once):
   ```
   npm install
   ```
5. Optional: copy `.env.example` to `.env` and put your Discord or email in `CONTACT=`, so Vortex knows who's crawling.
6. Start the crawler:
   ```
   npm run crawl
   ```

Leave the window open. It prints a summary line every minute. Press **Ctrl+C** to stop. Progress is saved, so it continues where it left off next time.

## Look at the data

Stop the crawler first (Ctrl+C). The local database can only be opened by one program at a time, and the commands below will refuse to run while the crawler has it open.

```
npm run stats              overview: account count, signups per day, short names, badges
npm run lookup bagel       who has "bagel" now, and everyone who's ever had it
npm run lookup 119245      one account and all its names
npm run renames            every account that has changed its name
```

## What it does

| Job | What |
|---|---|
| Edge watch | Finds brand-new accounts above the highest known ID. Peeks every minute, deeper check every hour. Always goes first. |
| Refresh | Re-checks known accounts for renames, deletions, badges, shirt and bio changes. |
| Backfill | Walks down from `SEED_ID` to collect every older account, once. Finishes after 300 missing IDs in a row. |

**Sharing the budget.** While the backfill runs, refresh and backfill each get half of the requests (weighted fair queuing), so neither can starve the other. After the backfill finishes, refresh gets everything.

**When an account gets re-checked** (`src/scheduler.ts`, based on how search-engine crawlers schedule re-visits):
1. **It learns each account's own change rate** from what it has actually seen change (name, shirt, bio, badges, deletion). Accounts that keep changing get checked more often. Ones that never change get checked less.
2. **It uses activity as a signal.** An account can only change while its owner is online, so recent `last_seen` makes a change more likely.
3. **It weights by importance.** Short names (3 characters or fewer counts most) and badge holders matter more to NameVolt users.
4. **It fills the budget exactly.** Every 10 minutes it re-tunes one number (K) so the planned re-checks match the refresh share, using a square-root rule: busy accounts get more attention, but can't take everything.

Rough intervals with Vortex's current numbers: online now ~1 h, active today ~2 h, active this week ~4 h, dormant ~2 days. After the backfill these are roughly halved. No account goes longer than 7 days unchecked.

- **Speed:** 2 requests a second (`REQUEST_DELAY_MS=500`). It slows down automatically on 429s and also when Vortex starts responding slowly, then speeds back up.
- **Logged out:** it never sends cookies.
- **Gaps:** 404s are recorded in `missing_ids` and don't stop the crawl.
- **Privacy:** `last_seen` and `online_status` are stored only to decide when to re-check an account. Don't show them publicly.

## Database

When `DATABASE_URL` is empty, it uses a built-in Postgres (PGlite) saved in `./data`. **Back up that folder.** Name history can't be recovered once lost.

On Railway, add a Postgres database and set `DATABASE_URL` to its connection string. The same code then uses the real server, and the website can read from it while the crawler runs.

Tables:
- `accounts`: the latest state of every account
- `name_history`: every name each account has had. `source = 'crawl'` rows have real dates. `source = 'vortex'` rows come from Vortex's `previous_usernames` list and have no dates.
- `missing_ids`: IDs that returned 404
- `crawl_state`: crawler progress

## Settings (`.env`)

See `.env.example`. The main ones: `SEED_ID` (starting account), `REQUEST_DELAY_MS` (speed), `CONTACT` (shown to Vortex in the User-Agent).
