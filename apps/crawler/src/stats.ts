// Quick overview of what's in the database.   npm run stats
import { openDb, getState } from "./db.js";

const db = await openDb();
try {
  const one = async (sql: string) => (await db.query(sql)).rows[0];
  const total = await one("SELECT COUNT(*)::int AS n, MIN(id) AS min, MAX(id) AS max FROM accounts");
  const deleted = await one("SELECT COUNT(*)::int AS n FROM accounts WHERE is_deleted");
  const renamed = await one("SELECT COUNT(DISTINCT user_id)::int AS n FROM name_history WHERE NOT is_current");
  const gaps = await one("SELECT COUNT(*)::int AS n FROM missing_ids");
  const active = await one("SELECT COUNT(*)::int AS n FROM accounts WHERE last_seen > NOW() - INTERVAL '7 days' OR online_status <> 'offline'");
  const badges = await one(`SELECT
      COUNT(*) FILTER (WHERE is_staff)::int AS staff, COUNT(*) FILTER (WHERE is_moderator)::int AS moderator,
      COUNT(*) FILTER (WHERE is_booster)::int AS booster, COUNT(*) FILTER (WHERE is_content_creator)::int AS creator,
      COUNT(*) FILTER (WHERE is_developer)::int AS developer FROM accounts`);

  console.log(`Accounts:        ${total.n}  (IDs #${total.min} to #${total.max})`);
  console.log(`Active (7 days): ${active.n}`);
  console.log(`Deleted:         ${deleted.n}`);
  console.log(`Have renamed:    ${renamed.n}`);
  console.log(`Missing IDs:     ${gaps.n}`);
  console.log(`Badges:          staff ${badges.staff}, mod ${badges.moderator}, booster ${badges.booster}, creator ${badges.creator}, dev ${badges.developer}`);
  console.log(`Backfill:        ${(await getState(db, "backfill_done")) === "true" ? "done" : `in progress (at #${await getState(db, "backfill_cursor")})`}`);

  const { rows: days } = await db.query(
    `SELECT TO_CHAR(DATE(created_at), 'YYYY-MM-DD') AS day, COUNT(*)::int AS n FROM accounts
     WHERE created_at > NOW() - INTERVAL '7 days' GROUP BY 1 ORDER BY 1`,
  );
  console.log("\nSignups, last 7 days:");
  for (const d of days) console.log(`  ${d.day}  ${d.n}`);

  const { rows: short } = await db.query(
    "SELECT id, username FROM accounts WHERE LENGTH(username) <= 3 AND NOT is_deleted ORDER BY id LIMIT 50",
  );
  console.log(`\nNames of 3 characters or fewer (${short.length}${short.length === 50 ? "+" : ""}):`);
  console.log("  " + (short.map((s) => s.username).join(", ") || "none yet"));
} finally {
  await db.close();
}
