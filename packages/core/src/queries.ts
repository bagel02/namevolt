// Database helpers shared across all apps.
import type { Db } from "./types.js";

export async function getState(db: Db, key: string): Promise<string | null> {
  const { rows } = await db.query<{ value: string }>("SELECT value FROM crawl_state WHERE key = $1", [key]);
  return rows[0]?.value ?? null;
}

export async function setState(db: Db, key: string, value: string | number | boolean): Promise<void> {
  await db.query(
    `INSERT INTO crawl_state (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, String(value)],
  );
}
