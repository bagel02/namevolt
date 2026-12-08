# Website

Planned stack: Next.js + Recharts. Deployed on Railway or Vercel, with Cloudflare's free plan in front.

## Architecture rules
- Connect with a read-only database user only.
- Rate-limit search.
- Cache heavy queries.
- Charts read the snapshot tables (hourly_stats, daily_stats, daily_shirts), never raw scans of accounts.
- When someone views a profile, fetch it live from Vortex with about 20 minutes of caching. This also keeps popular accounts fresh.
- The website and the crawler are separate programs that share one 2 requests/second budget, and neither knows about the other. Split it: the website's live fetches get at most 0.5 requests/second (enforced in the website's own Vortex client), and the crawler's REQUEST_DELAY_MS goes up to 667 (1.5/s). Change both in the same commit, before the site goes live. When the budget is used up, serve the cached or database copy instead of fetching.
- The privacy rules in CLAUDE.md apply to every page, API route, share card and image.

## Data notes
- Join-date eras and their boundaries are in agent_docs/vortex.md.
- Name and history queries are explained in agent_docs/database.md.
