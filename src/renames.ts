// Every account that has had more than one name.   npm run renames
import { openDb } from "./db.js";

const fmt = (d: string | Date | null) => (d ? new Date(d).toISOString().slice(0, 16).replace("T", " ") : "date unknown");

const db = await openDb();
try {
  const { rows } = await db.query(
    `SELECT h.user_id, h.username, h.source, h.first_seen, h.last_seen, h.is_current, a.username AS current_name
     FROM name_history h JOIN accounts a ON a.id = h.user_id
     WHERE h.user_id IN (SELECT user_id FROM name_history WHERE NOT is_current)
     ORDER BY h.user_id, h.first_seen NULLS FIRST, h.id`,
  );
  if (rows.length === 0) console.log("No renames recorded yet.");
  let current = -1;
  for (const r of rows) {
    if (r.user_id !== current) {
      current = r.user_id;
      console.log(`\n#${r.user_id}  (now "${r.current_name}")`);
    }
    const when =
      r.source === "vortex"
        ? "before tracking (from Vortex's previous names list)"
        : `${fmt(r.first_seen)} -> ${r.is_current ? "now" : fmt(r.last_seen)}`;
    console.log(`  ${r.username.padEnd(20)} ${when}`);
  }
} finally {
  await db.close();
}
