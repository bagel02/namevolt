// Hourly and daily snapshots of totals. Called by the crawler every few minutes; each snapshot is
// written at most once per hour / per day (UTC), so calling it often is cheap and safe.
import { type Db, getState } from "@namevolt/core";

export async function takeSnapshots(db: Db): Promise<string[]> {
  const written: string[] = [];
  const backfillDone = (await getState(db, "backfill_done")) === "true";
  const maxId = Number(await getState(db, "max_id")) || null;

  // --- hourly ---
  const hourly = await db.query(
    `INSERT INTO hourly_stats (hour, total_accounts, max_id, online_now, active_1h, active_1d, new_accounts, backfill_done)
     SELECT date_trunc('hour', NOW()),
            COUNT(*),
            $1::int,
            COUNT(*) FILTER (WHERE online_status IS NOT NULL AND online_status <> 'offline' AND NOT is_deleted),
            COUNT(*) FILTER (WHERE last_seen > NOW() - INTERVAL '1 hour'),
            COUNT(*) FILTER (WHERE last_seen > NOW() - INTERVAL '1 day'),
            COUNT(*) FILTER (WHERE created_at >= date_trunc('hour', NOW()) - INTERVAL '1 hour'
                               AND created_at <  date_trunc('hour', NOW())),
            $2::boolean
     FROM accounts
     ON CONFLICT (hour) DO NOTHING
     RETURNING hour`,
    [maxId, backfillDone],
  );
  if (hourly.rows.length) written.push("hourly");

  // --- daily (UTC day) ---
  const { rows: today } = await db.query<{ day: string }>(
    "SELECT ((NOW() AT TIME ZONE 'UTC')::date)::text AS day",
  );
  const day = today[0].day;
  const { rows: exists } = await db.query("SELECT 1 FROM daily_stats WHERE day = $1::date", [day]);
  if (exists.length === 0) {
    await db.query(
      `INSERT INTO daily_stats (day, taken_at, total_accounts, max_id, active_1d, active_7d, active_30d,
         signups_prev_day, deleted_total, renamed_accounts, renames_prev_day,
         staff, moderators, boosters, creators, developers, short_names, backfill_done)
       SELECT $1::date, NOW(), COUNT(*), $2::int,
         COUNT(*) FILTER (WHERE last_seen > NOW() - INTERVAL '1 day'),
         COUNT(*) FILTER (WHERE last_seen > NOW() - INTERVAL '7 days'),
         COUNT(*) FILTER (WHERE last_seen > NOW() - INTERVAL '30 days'),
         COUNT(*) FILTER (WHERE (created_at AT TIME ZONE 'UTC')::date = $1::date - 1),
         COUNT(*) FILTER (WHERE is_deleted),
         (SELECT COUNT(DISTINCT user_id) FROM name_history WHERE NOT is_current),
         (SELECT COUNT(*) FROM name_history h JOIN accounts a ON a.id = h.user_id
            WHERE h.source = 'crawl' AND h.first_seen > a.first_crawled_at + INTERVAL '1 second'
              AND (h.first_seen AT TIME ZONE 'UTC')::date = $1::date - 1),
         COUNT(*) FILTER (WHERE is_staff), COUNT(*) FILTER (WHERE is_moderator),
         COUNT(*) FILTER (WHERE is_booster), COUNT(*) FILTER (WHERE is_content_creator),
         COUNT(*) FILTER (WHERE is_developer),
         COUNT(*) FILTER (WHERE LENGTH(username) <= 3 AND NOT is_deleted),
         $3::boolean
       FROM accounts
       ON CONFLICT (day) DO NOTHING`,
      [day, maxId, backfillDone],
    );
    await db.query(
      `INSERT INTO daily_shirts (day, shirt_id, wearers, active_wearers)
       SELECT $1::date, shirt_id, COUNT(*), COUNT(*) FILTER (WHERE last_seen > NOW() - INTERVAL '7 days')
       FROM accounts WHERE shirt_id IS NOT NULL AND NOT is_deleted
       GROUP BY shirt_id
       ON CONFLICT (day, shirt_id) DO NOTHING`,
      [day],
    );
    written.push(`daily ${day}`);
  }
  return written;
}
