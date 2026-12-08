// Fake Vortex API server for integration tests. Run standalone or import start/stop.
//
// IDs 1–5: old accounts (created_at = 100 days ago) — should NOT produce new_account events.
// IDs 6–8: recent accounts (created_at = 30 min ago) — SHOULD produce new_account events.
// IDs 9+ : 404.
import { createServer, type Server } from "node:http";

export const FAKE_PORT = 3999;

const OLD_CREATED = new Date(Date.now() - 100 * 86_400_000).toISOString();
const RECENT_CREATED = new Date(Date.now() - 30 * 60_000).toISOString();

function makeUser(id: number, recent: boolean) {
  return {
    id, username: `user${id}`, previous_usernames: [], bio: "",
    friend_count: 0, follower_count: 0, following_count: 0, visits: 0,
    online_status: "offline", created_at: recent ? RECENT_CREATED : OLD_CREATED,
    is_deleted: false, is_staff: false, is_moderator: false,
    is_booster: false, is_content_creator: false, is_developer: false,
    shirt_id: null, last_seen: null,
  };
}

let server: Server | null = null;

export function start(): Promise<void> {
  return new Promise((resolve) => {
    server = createServer((req, res) => {
      const m = req.url?.match(/^\/api\/users\/(\d+)$/);
      if (!m) { res.writeHead(404); res.end(); return; }
      const id = Number(m[1]);
      if (id >= 1 && id <= 8) {
        const user = makeUser(id, id >= 6);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(user));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    server.listen(FAKE_PORT, resolve);
  });
}

export function stop(): Promise<void> {
  return new Promise((resolve, reject) => {
    server?.close((err) => (err ? reject(err) : resolve()));
  });
}

// If run directly: stay alive until killed.
if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}`) {
  await start();
  console.log(`Fake Vortex server on http://localhost:${FAKE_PORT}`);
  process.on("SIGINT", () => { stop().then(() => process.exit(0)); });
  process.on("SIGTERM", () => { stop().then(() => process.exit(0)); });
}
