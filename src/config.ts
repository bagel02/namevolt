import "dotenv/config";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${raw}"`);
  return n;
}

export const config = {
  databaseUrl: process.env.DATABASE_URL || "",
  baseUrl: (process.env.VORTEX_BASE_URL || "https://playvortex.io").replace(/\/$/, ""),
  seedId: num("SEED_ID", 119245),
  requestDelayMs: num("REQUEST_DELAY_MS", 500),
  missLimit: num("MISS_LIMIT", 25),
  backfillMissLimit: num("BACKFILL_MISS_LIMIT", 300),
  edgeCheckSeconds: num("EDGE_CHECK_SECONDS", 60),
  contact: process.env.CONTACT || "",
};
