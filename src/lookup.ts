// Look up a name or an account ID in your NameVolt database.
//   npm run lookup bagel      -> who has "bagel" now, and everyone who has ever had it
//   npm run lookup 119245     -> one account and all its names
import { openDb } from "./db.js";

const arg = process.argv[2];
if (!arg) {
  console.log("Usage: npm run lookup <name or id>");
  process.exit(1);
}

const fmt = (d: string | Date | null) => (d ? new Date(d).toISOString().slice(0, 16).replace("T", " ") : "unknown");
const badges = (a: any) =>
  ["staff", "moderator", "booster", "content_creator", "developer"].filter((b) => a[`is_${b}`]).join(", ") || "none";

const db = await openDb();
try {
  if (/^\d+$/.test(arg)) {
    const id = Number(arg);
    const { rows } = await db.query("SELECT * FROM accounts WHERE id = $1", [id]);
    if (rows.length === 0) {
      console.log(`#${id} isn't in the database yet.`);
    } else {
      const a = rows[0];
      console.log(`#${a.id}  ${a.username}${a.is_deleted ? "  (deleted)" : ""}`);
      console.log(`  joined:  ${fmt(a.created_at)}`);
      console.log(`  badges:  ${badges(a)}`);
      console.log(`  checked: ${fmt(a.last_crawled_at)}`);
      const { rows: names } = await db.query(
        "SELECT * FROM name_history WHERE user_id = $1 ORDER BY first_seen NULLS FIRST, id",
        [id],
      );
      console.log("  names:");
      for (const n of names) {
        const when = n.source === "vortex" ? "before tracking (dates unknown)" : `${fmt(n.first_seen)} -> ${n.is_current ? "now" : fmt(n.last_seen)}`;
        console.log(`    ${n.username.padEnd(20)} ${when}`);
      }
    }
  } else {
    const lower = arg.toLowerCase();
    const { rows: current } = await db.query(
      "SELECT id, username, created_at, is_deleted FROM accounts WHERE username_lower = $1",
      [lower],
    );
    if (current.length === 0) console.log(`Nobody we've seen is called "${arg}" right now.`);
    for (const a of current) {
      console.log(`Now: #${a.id} ${a.username} (joined ${fmt(a.created_at)})${a.is_deleted ? " (deleted)" : ""}`);
    }
    const { rows: history } = await db.query(
      `SELECT h.*, a.username AS current_name FROM name_history h
       LEFT JOIN accounts a ON a.id = h.user_id
       WHERE h.username_lower = $1 ORDER BY h.first_seen NULLS FIRST, h.id`,
      [lower],
    );
    console.log(`\nEveryone who's been "${arg}" (${history.length}):`);
    for (const h of history) {
      const when = h.source === "vortex" ? "before tracking" : `${fmt(h.first_seen)} -> ${h.is_current ? "now" : fmt(h.last_seen)}`;
      const now = h.is_current ? "" : `  (now "${h.current_name}")`;
      console.log(`  #${String(h.user_id).padEnd(8)} ${h.username.padEnd(20)} ${when}${now}`);
    }
  }
} finally {
  await db.close();
}
