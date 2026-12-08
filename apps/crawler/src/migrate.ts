// Copy everything from the local database (./data) to a Postgres server (e.g. Railway).
//
//   1. Stop the crawler (Ctrl+C).
//   2. Set TARGET_DATABASE_URL to the server's connection string (Railway: DATABASE_PUBLIC_URL).
//   3. npm run migrate
//
// Safe to run more than once: rows already on the server are updated, nothing is duplicated.
import "dotenv/config";
import { openDb, type Db } from "./db.js";

const target = process.env.TARGET_DATABASE_URL;
if (!target) {
  console.error("Set TARGET_DATABASE_URL first (in .env or in the terminal). See README, 'Move to Railway'.");
  process.exit(1);
}

// table -> primary key columns (used for paging and for "update if it's already there")
// Order matters: accounts must come before refresh_queue (FK dependency).
const TABLES: Record<string, string[]> = {
  accounts: ["id"],
  name_history: ["id"],
  missing_ids: ["id"],
  crawl_state: ["key"],
  hourly_stats: ["hour"],
  daily_stats: ["day"],
  daily_shirts: ["day", "shirt_id"],
  events: ["id"],
  refresh_queue: ["id"],
};
const BATCH = 2000;

async function columns(db: Db, table: string): Promise<string[]> {
  const { rows } = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = $1 AND table_schema = current_schema() ORDER BY ordinal_position`,
    [table],
  );
  return rows.map((r) => r.column_name);
}

const src = await openDb({ local: true }); // refuses to open if the crawler is running
const dst = await openDb({ url: target }); // creates the tables on the server if needed
console.log("Connected. Copying...");

try {
  for (const [table, keys] of Object.entries(TABLES)) {
    const cols = await columns(src, table);
    const nonKey = cols.filter((c) => !keys.includes(c));
    const update = nonKey.length
      ? `DO UPDATE SET ${nonKey.map((c) => `${c} = EXCLUDED.${c}`).join(", ")}`
      : "DO NOTHING";
    const order = keys.join(", ");
    let offset = 0;
    let copied = 0;
    for (;;) {
      const { rows } = await src.query(`SELECT * FROM ${table} ORDER BY ${order} LIMIT ${BATCH} OFFSET ${offset}`);
      if (rows.length === 0) break;
      // json_populate_recordset turns a JSON array back into typed rows on the server.
      await dst.query(
        `INSERT INTO ${table} (${cols.join(", ")})
         SELECT ${cols.join(", ")} FROM json_populate_recordset(NULL::${table}, $1::json)
         ON CONFLICT (${keys.join(", ")}) ${update}`,
        [JSON.stringify(rows)],
      );
      copied += rows.length;
      offset += rows.length;
      process.stdout.write(`\r  ${table}: ${copied}`);
    }
    console.log(`\r  ${table}: ${copied} rows`);
  }
  // Move serial counters past the copied rows so new inserts don't collide.
  await dst.query(
    "SELECT setval(pg_get_serial_sequence('name_history', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM name_history), 1))",
  );
  await dst.query(
    "SELECT setval(pg_get_serial_sequence('events', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM events), 1))",
  );
  await dst.query(
    "SELECT setval(pg_get_serial_sequence('refresh_queue', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM refresh_queue), 1))",
  );

  const check = async (db: Db) => (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM accounts")).rows[0].n;
  const [a, b] = [await check(src), await check(dst)];
  console.log(a === b ? `Done. ${b} accounts on the server, matching local.` : `Warning: local has ${a} accounts, server has ${b}.`);
} finally {
  await src.close();
  await dst.close();
}
