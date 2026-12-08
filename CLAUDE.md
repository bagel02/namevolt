# NameVolt

Unofficial, fan-made username tracker for Vortex (playvortex.io), a Roblox-like game. It's like NameMC, but for Vortex: name lookup, name history, "everyone who's ever been named X", OG and rarity info, name drops. "Volt" is Vortex's currency.

Owner: bagel02, on Windows (PowerShell), building mostly with AI help. Explain non-obvious choices briefly in code comments and replies. Give Windows-friendly commands with relative paths.

## Status
- Crawler (v0.3): done, running 24/7 on Railway.
- Website: not started. Next up.

## Rules (never break these)
- Be polite to Vortex: max 2 requests/second in total across everything we run (REQUEST_DELAY_MS=500 today; the website will get a share, see agent_docs/website.md), and keep the backoff in src/vortex.ts. Never add proxies, IP rotation or anything else that gets around a limit or block. If Vortex blocks us, slow down and ask the owner.
- Never test against Vortex at higher speed. Test crawler changes against a fake server or local PGlite.
- Always logged out. Never send cookies, tokens or credentials from a personal Vortex account.
- Name history can't be recreated. Never delete rows from name_history, accounts or the stats tables, and never overwrite a past name in name_history (updating is_current or last_seen is fine). Migrations add columns and never drop them.
- Never publish last_seen or online_status per person; they exist only for crawl scheduling. Totals are fine.
- No public list or feed of new accounts, because Vortex skews young. Show signup totals and trends instead.
- Never publicly link alt accounts. Show only alts a user has verified as theirs.
- Say "unofficial fan site" in the footer. No Vortex logos, and don't imply affiliation.
- Never edit the Railway database service's own variables.

## Stack
TypeScript, Node 22+, ESM, run with tsx (no build step). Postgres on Railway in production. Locally, PGlite in ./data is used when DATABASE_URL is empty. The planned website uses Next.js + Recharts and reads the same database through a read-only user.

## Commands
```
npm run crawl      # the crawler (Railway runs this)
npm run stats      # overview, including current totals
npm run lookup X   # name or ID
npm run renames    # every account with more than one name
npm run migrate    # copy local ./data to TARGET_DATABASE_URL
npm run typecheck  # tsc --noEmit
```
Local PGlite allows one program at a time. While the crawler holds data/crawler.lock, other commands refuse to run. This doesn't apply with Postgres.

## Code map (src/)
- config.ts: env settings and defaults (.env is optional)
- vortex.ts: API client: one request at a time, backoff, User-Agent
- db.ts: database wrapper, schema (the source of truth), in-place migrations, crawl_state helpers
- store.ts: saves a fetched user, detects changes, writes name_history
- scheduler.ts: decides when to re-check each account
- crawler.ts: main loop
- snapshots.ts: hourly and daily totals
- lookup.ts, stats.ts, renames.ts: command-line tools
- migrate.ts: local-to-Postgres copy

## Workflow
Work on one feature at a time. Then typecheck, test, and commit: `git add . && git commit -m "..." && git push`. A Stop hook (.claude/hooks/stop-checks.mjs) runs the typecheck and the history-safety check automatically. Pushing to main redeploys the crawler, which resumes where it left off.

## Read before relevant work
Before starting, decide which of these apply and read them:
- agent_docs/vortex.md: Vortex API responses, game facts, history and eras, open questions
- agent_docs/database.md: what tables and columns mean, and how to query names and history
- agent_docs/crawler.md: how scheduling, edge watch, refresh and backfill work
- agent_docs/railway.md: deploys, production access, Railway variables
- agent_docs/website.md: website architecture rules (read for any website work)
- agent_docs/product_plan.md: feature roadmap and order
