// Decides when each account should be re-checked.
//
// Ideas from modern crawl scheduling (search engines, research on "freshness crawling"):
//  1. Learn each account's own change rate from what we've actually observed, instead of
//     guessing from activity alone. (Bayesian estimate: changes seen / time watched, with a prior.)
//  2. Use cheap, noisy side signals: an account can only change while its owner is online,
//     so recent activity (last_seen / online_status) multiplies the expected change rate.
//  3. Weight by importance: short names and badge holders matter more to NameVolt users.
//  4. Spend a fixed request budget well: re-check intervals are scaled by one number K, which
//     is re-tuned every few minutes so the refresh work fills its share of the budget and no more.
//     Intervals use a square-root rule, a common compromise: fast-changing accounts get checked
//     more often, but can't starve everything else.
import type { Db } from "@namevolt/core";
import type { VortexUser } from "./vortex.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// Prior belief before we've watched an account: about 1 change per 30 days of watching.
const PRIOR_CHANGES = 1;
const PRIOR_DAYS = 30;

export const MIN_INTERVAL_MS = 10 * 60_000; // never more often than every 10 minutes
export const MAX_INTERVAL_MS = 7 * DAY; // never less often than weekly (so deletions get noticed)

/** How much more (or less) likely an account is to change right now, based on activity. */
export function activityFactor(u: Pick<VortexUser, "online_status" | "last_seen" | "is_deleted">, now: number): number {
  if (u.is_deleted) return 0.002;
  if (u.online_status && u.online_status !== "offline") return 6;
  if (!u.last_seen) return 0.003;
  const idle = now - Date.parse(u.last_seen);
  if (idle < HOUR) return 4;
  if (idle < DAY) return 2;
  if (idle < 7 * DAY) return 0.6;
  if (idle < 30 * DAY) return 0.1;
  return 0.003; // gone a month+: can't rename or change shirts unless they come back
}

/** How much NameVolt users care about this account being up to date. */
export function importance(u: VortexUser): number {
  let w = 1;
  const len = u.username.length;
  if (len <= 3) w *= 4;
  else if (len <= 4) w *= 2.5;
  else if (len <= 5) w *= 1.5;
  if (u.is_staff || u.is_moderator || u.is_booster || u.is_content_creator || u.is_developer) w *= 2;
  if (u.is_deleted) w *= 0.5;
  return w;
}

/** Expected changes per day, from this account's history and current activity. */
export function changeRate(changeCount: number, observedDays: number, activity: number): number {
  return ((changeCount + PRIOR_CHANGES) / (observedDays + PRIOR_DAYS)) * activity;
}

/** "Priority" = sqrt(importance x change rate). Stored per account so K can be tuned in SQL. */
export function priority(weight: number, rate: number): number {
  return Math.sqrt(weight * rate);
}

let K = 0.05; // days; tuned by tuneK()

export function intervalMs(prio: number): number {
  const days = K / Math.max(prio, 1e-9);
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, days * DAY));
}

/**
 * Pick K so the expected number of re-checks per day matches the refresh budget.
 * Binary search: bigger K -> longer intervals -> fewer checks.
 */
export async function tuneK(db: Db, refreshPerDay: number): Promise<{ K: number; expectedPerDay: number }> {
  const minD = MIN_INTERVAL_MS / DAY;
  const maxD = MAX_INTERVAL_MS / DAY;
  const checksPerDay = async (k: number) => {
    const { rows } = await db.query<{ n: number }>(
      `SELECT COALESCE(SUM(1.0 / GREATEST($2::float8, LEAST($3::float8, $1::float8 / GREATEST(priority, 1e-9)))), 0)::float8 AS n
       FROM accounts`,
      [k, minD, maxD],
    );
    return Number(rows[0].n);
  };
  let lo = 1e-4;
  let hi = 100;
  for (let i = 0; i < 30; i++) {
    const mid = Math.sqrt(lo * hi); // search in log space
    if ((await checksPerDay(mid)) > refreshPerDay) lo = mid;
    else hi = mid;
  }
  K = hi;
  return { K, expectedPerDay: await checksPerDay(K) };
}

export function currentK(): number {
  return K;
}
