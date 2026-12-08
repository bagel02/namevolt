// Shared types used by the crawler, website, and any future apps.

export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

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

export interface SaveResult {
  isNew: boolean;
  renamedFrom: string | null;
  becameDeleted: boolean;
}

export type EventType = "new_account" | "renamed" | "deleted" | "shirt_changed" | "badge_changed";
