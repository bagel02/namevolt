// Talks to Vortex's API politely: one request at a time, a fixed gap between requests,
// and automatic slow-down if Vortex says we're going too fast (HTTP 429) or has problems (5xx).
// Node's fetch never sends browser cookies, so every request is logged out.
import { config } from "./config.js";

export interface VortexUser {
  id: number;
  username: string;
  previous_usernames: string[];
  bio: string;
  friend_count: number;
  follower_count: number;
  following_count: number;
  visits: number;
  online_status: string;
  created_at: string;
  is_deleted: boolean;
  is_staff: boolean;
  is_moderator: boolean;
  is_booster: boolean;
  is_content_creator: boolean;
  is_developer: boolean;
  shirt_id: number | null;
  last_seen: string | null;
}

export type FetchResult = { kind: "found"; user: VortexUser } | { kind: "missing" };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let lastRequestAt = 0;
let extraDelayMs = 0; // grows when Vortex pushes back, shrinks again when things are fine
export let requestCount = 0;
// Auto-throttle: if Vortex starts answering slowly, it's probably busy, so back off before it has to send 429s.
let latencyEwmaMs = 0;
const SLOW_MS = 1500;

const userAgent = `NameVolt/0.1 (fan-made username tracker${config.contact ? `; contact: ${config.contact}` : ""})`;

async function waitTurn() {
  const gap = config.requestDelayMs + extraDelayMs;
  const wait = lastRequestAt + gap - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

export async function fetchUser(id: number): Promise<FetchResult> {
  for (let attempt = 1; ; attempt++) {
    await waitTurn();
    requestCount++;
    let res: Response;
    const started = Date.now();
    try {
      res = await fetch(`${config.baseUrl}/api/users/${id}`, {
        headers: { "User-Agent": userAgent, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      await backOff(attempt, `network error on #${id}: ${(err as Error).message}`);
      continue;
    }

    const took = Date.now() - started;
    latencyEwmaMs = latencyEwmaMs === 0 ? took : latencyEwmaMs * 0.9 + took * 0.1;
    if (latencyEwmaMs > SLOW_MS) extraDelayMs = Math.min(10_000, extraDelayMs + 100);

    if (res.status === 200) {
      if (latencyEwmaMs <= SLOW_MS) extraDelayMs = Math.max(0, extraDelayMs - 50);
      return { kind: "found", user: (await res.json()) as VortexUser };
    }
    if (res.status === 404) {
      await res.body?.cancel();
      return { kind: "missing" };
    }
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("retry-after"));
      extraDelayMs = Math.min(10_000, Math.max(extraDelayMs * 2, 500));
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 0;
      await res.body?.cancel();
      await backOff(attempt, `429 Too Many Requests, slowing down (extra ${extraDelayMs} ms per request)`, waitMs);
      continue;
    }
    await res.body?.cancel();
    await backOff(attempt, `HTTP ${res.status} on #${id}`);
  }
}

async function backOff(attempt: number, reason: string, minWaitMs = 0) {
  const waitMs = Math.max(minWaitMs, Math.min(5 * 60_000, 1000 * 2 ** Math.min(attempt, 8)));
  console.warn(`[vortex] ${reason}. Waiting ${Math.round(waitMs / 1000)}s (attempt ${attempt}).`);
  await sleep(waitMs);
}
