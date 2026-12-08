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

## URLs
- `/u/{id}`: profile page. Canonical and permanent; all internal links point here.
- `/@{name}`: shareable handle. Temporary redirect (307, never 301/308, because the holder can change and browsers cache permanent redirects) to the current holder's `/u/{id}`. If nobody holds the name, redirect to `/search?q={name}`.
- `/search?q={query}`: everything about a name, NameMC-style:
  - The current holder at the top, linking to their `/u/{id}`.
  - Every past holder in order, labeled "Nth recorded holder". The label can change as older holders are found; links never depend on it.
  - If nobody holds it: say so, then show the past holders.
  - If the query is all digits (e.g. `750`), also show a link to account #`{query}`, since names like `750` and `9_2` exist.
- Names are case-insensitive: match on `username_lower`, display the real capitalization.
- Order holders by `accounts.created_at` for an account's original name and by `name_history.first_seen` for renames we observed. `source='vortex'` rows have no dates: list them as "before tracking". (See agent_docs/database.md.)

## Routing implementation
Next.js treats folders starting with `@` as parallel routes, so never create an `app/@...` folder. Handle handles in `proxy.ts` (Next.js 16's request proxy, formerly middleware), which also catches the encoded `/%40name` some apps send. A `next.config` rewrite does **not** handle `%40` (tested: 404).

```ts
// proxy.ts
import { NextResponse, type NextRequest } from "next/server";
export function proxy(req: NextRequest) {
  const m = req.nextUrl.pathname.match(/^\/(?:@|%40)([^/]+)\/?$/i);
  if (!m) return;
  const url = req.nextUrl.clone();
  url.pathname = `/handle/${m[1]}`;
  return NextResponse.rewrite(url);
}
```
`app/handle/[name]/page.tsx` decodes the name, looks up the current holder, and redirects (307) to `/u/{id}`, or to `/search?q=` if there's no holder.

## Share previews
- `/u/{id}` sets OpenGraph/Twitter meta tags with a generated OG card image (`next/og`): name, #ID, join date, era.
- Discord and others follow the `/@name` redirect, so the handle link previews the profile's card.
- Privacy rules apply to cards too: no last_seen, online status, or linked alts.
