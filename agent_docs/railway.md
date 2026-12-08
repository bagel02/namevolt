# Railway and production

## Services
- Postgres service named `Namevolt`.
- Crawler service, deployed from GitHub bagel02/namevolt. It redeploys on every push to main.
- Crawler variable: `DATABASE_URL=${{Namevolt.DATABASE_URL}}` (private network).
- railway.json starts `npm run crawl` and restarts on failure (max 10).

Never edit the database service's own variables; Railway stops supporting the database if you do. Public TCP access is off, so use `railway connect` to reach the database.

## Querying production from Windows (PowerShell)
```
railway connect Namevolt --tunnel-only
$env:DATABASE_URL="<url it prints>"
npm run stats
```
Close the tunnel afterwards.

- The tunnel port can change each time, so copy the URL again on every connection.
- Never run `npm run crawl` in a terminal where DATABASE_URL points at production. That would start a second crawler on the live database, doubling requests to Vortex.
