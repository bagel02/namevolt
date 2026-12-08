// Saving what the crawler sees, and deciding when to look at each account again.
import type { Db, SaveResult } from "@namevolt/core";
import type { VortexUser } from "./vortex.js";
import { activityFactor, changeRate, importance, intervalMs, priority } from "./scheduler.js";

export type { SaveResult };

const DAY = 86_400_000;

interface Existing {
  username: string;
  is_deleted: boolean;
  bio: string | null;
  shirt_id: number | null;
  badges: string;
  last_crawled_at: Date | string;
  change_count: number;
  observed_days: number;
}

const badgeKey = (u: VortexUser) =>
  [u.is_staff, u.is_moderator, u.is_booster, u.is_content_creator, u.is_developer].map((b) => (b ? 1 : 0)).join("");

// Maps a 5-char badge key (e.g. "10001") back to the named badge fields that are set.
const BADGE_NAMES = ["staff", "moderator", "booster", "content_creator", "developer"] as const;
function parseBadgeKey(key: string): string[] {
  return BADGE_NAMES.filter((_, i) => key[i] === "1");
}

export async function saveUser(db: Db, user: VortexUser, now = new Date()): Promise<SaveResult> {
  const { rows: existingRows } = await db.query<Existing>(
    `SELECT username, is_deleted, bio, shirt_id, last_crawled_at, change_count, observed_days,
            (is_staff::int || '' || is_moderator::int || is_booster::int || is_content_creator::int || is_developer::int) AS badges
     FROM accounts WHERE id = $1`,
    [user.id],
  );
  const existing = existingRows[0];

  // Did anything NameVolt cares about change since our last look? This feeds the per-account change rate.
  let changeCount = existing?.change_count ?? 0;
  let observedDays = existing?.observed_days ?? 0;
  let changed = false;
  if (existing) {
    observedDays += Math.max(0, now.getTime() - new Date(existing.last_crawled_at).getTime()) / DAY;
    changed =
      existing.username !== user.username ||
      existing.is_deleted !== !!user.is_deleted ||
      (existing.shirt_id ?? null) !== (user.shirt_id ?? null) ||
      (existing.bio ?? "") !== (user.bio ?? "") ||
      existing.badges !== badgeKey(user);
    if (changed) changeCount++;
  }
  const prio = priority(importance(user), changeRate(changeCount, observedDays, activityFactor(user, now.getTime())));
  const next = new Date(now.getTime() + intervalMs(prio));

  await db.query(
    `INSERT INTO accounts (
       id, username, username_lower, bio, created_at, last_seen, online_status, is_deleted,
       is_staff, is_moderator, is_booster, is_content_creator, is_developer, shirt_id,
       friend_count, follower_count, following_count, visits, previous_usernames,
       first_crawled_at, last_crawled_at, next_check_at, change_count, observed_days, last_changed_at, priority)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$20,$21,$22,$23,$24,$25)
     ON CONFLICT (id) DO UPDATE SET
       username = EXCLUDED.username, username_lower = EXCLUDED.username_lower, bio = EXCLUDED.bio,
       created_at = EXCLUDED.created_at, last_seen = EXCLUDED.last_seen,
       online_status = EXCLUDED.online_status, is_deleted = EXCLUDED.is_deleted,
       is_staff = EXCLUDED.is_staff, is_moderator = EXCLUDED.is_moderator,
       is_booster = EXCLUDED.is_booster, is_content_creator = EXCLUDED.is_content_creator,
       is_developer = EXCLUDED.is_developer, shirt_id = EXCLUDED.shirt_id,
       friend_count = EXCLUDED.friend_count, follower_count = EXCLUDED.follower_count,
       following_count = EXCLUDED.following_count, visits = EXCLUDED.visits,
       previous_usernames = EXCLUDED.previous_usernames,
       last_crawled_at = EXCLUDED.last_crawled_at, next_check_at = EXCLUDED.next_check_at,
       change_count = EXCLUDED.change_count, observed_days = EXCLUDED.observed_days,
       last_changed_at = COALESCE(EXCLUDED.last_changed_at, accounts.last_changed_at), priority = EXCLUDED.priority`,
    [
      user.id, user.username, user.username.toLowerCase(), user.bio ?? null, user.created_at ?? null,
      user.last_seen ?? null, user.online_status ?? null, !!user.is_deleted,
      !!user.is_staff, !!user.is_moderator, !!user.is_booster, !!user.is_content_creator, !!user.is_developer,
      user.shirt_id ?? null, user.friend_count ?? null, user.follower_count ?? null,
      user.following_count ?? null, user.visits ?? null, JSON.stringify(user.previous_usernames ?? []),
      now, next, changeCount, observedDays, changed ? now : null, prio,
    ],
  );
  await db.query("DELETE FROM missing_ids WHERE id = $1", [user.id]);

  // --- name history ---
  let renamedFrom: string | null = null;
  if (!existing) {
    await insertCurrentName(db, user, now);
  } else if (existing.username !== user.username) {
    renamedFrom = existing.username;
    await db.query("UPDATE name_history SET is_current = FALSE WHERE user_id = $1 AND is_current", [user.id]);
    await insertCurrentName(db, user, now);
  } else {
    await db.query("UPDATE name_history SET last_seen = $2 WHERE user_id = $1 AND is_current", [user.id, now]);
  }

  // Names Vortex lists as previous that we've never recorded for this account (dates unknown).
  for (const old of user.previous_usernames ?? []) {
    const { rows } = await db.query(
      "SELECT 1 FROM name_history WHERE user_id = $1 AND username = $2 LIMIT 1",
      [user.id, old],
    );
    if (rows.length === 0) {
      await db.query(
        `INSERT INTO name_history (user_id, username, username_lower, source, is_current)
         VALUES ($1, $2, $3, 'vortex', FALSE)`,
        [user.id, old, old.toLowerCase()],
      );
    }
  }

  const becameDeleted = !!existing && !existing.is_deleted && !!user.is_deleted;

  // --- events ---
  const evts: Array<[string, Record<string, unknown>]> = [];
  // Only emit new_account for genuine signups: backfill discovers accounts that are
  // weeks or months old — those have old created_at and are not new signups.
  const isRecentSignup =
    !existing &&
    user.created_at != null &&
    now.getTime() - new Date(user.created_at).getTime() < 24 * 60 * 60 * 1000;
  if (isRecentSignup) {
    evts.push(["new_account", { username: user.username }]);
  } else if (existing) {
    if (renamedFrom !== null) evts.push(["renamed", { from: renamedFrom, to: user.username }]);
    if (becameDeleted) evts.push(["deleted", { username: user.username }]);
    if ((existing.shirt_id ?? null) !== (user.shirt_id ?? null)) {
      evts.push(["shirt_changed", { from: existing.shirt_id ?? null, to: user.shirt_id ?? null }]);
    }
    if (existing.badges !== badgeKey(user)) {
      const before = parseBadgeKey(existing.badges);
      const after = parseBadgeKey(badgeKey(user));
      evts.push(["badge_changed", {
        added: after.filter((b) => !before.includes(b)),
        removed: before.filter((b) => !after.includes(b)),
      }]);
    }
  }
  for (const [type, payload] of evts) {
    await db.query(
      `INSERT INTO events (account_id, event_type, occurred_at, payload) VALUES ($1, $2, $3, $4)`,
      [user.id, type, now, JSON.stringify(payload)],
    );
  }

  return { isNew: !existing, renamedFrom, becameDeleted };
}

async function insertCurrentName(db: Db, user: VortexUser, now: Date) {
  await db.query(
    `INSERT INTO name_history (user_id, username, username_lower, source, first_seen, last_seen, is_current)
     VALUES ($1, $2, $3, 'crawl', $4, $4, TRUE)`,
    [user.id, user.username, user.username.toLowerCase(), now],
  );
}

export async function markMissing(db: Db, id: number, now = new Date()): Promise<void> {
  await db.query(
    `INSERT INTO missing_ids (id, checked_at) VALUES ($1, $2)
     ON CONFLICT (id) DO UPDATE SET checked_at = EXCLUDED.checked_at`,
    [id, now],
  );
}
