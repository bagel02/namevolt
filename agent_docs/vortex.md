# Vortex: API, game facts, history

## API
`GET https://playvortex.io/api/users/{id}` works logged out and returns JSON with these fields:
id, username, previous_usernames[], bio, friend_count, follower_count, following_count, visits, friendship_status, follow_status, online_status ("offline" | "online" | "in_studio" ...), created_at, is_deleted, is_staff, is_moderator, is_booster, is_content_creator, is_developer, shirt_id, and last_seen (null while online).

- Unused IDs return 404. About 2.4% of IDs do, which is normal; they're tracked in missing_ids.
- IDs are sequential and in creation order. Gaps exist.
- Deleted accounts still return 200 with `is_deleted: true`.
- Some bios are all `#` characters (Vortex's chat filter).

All requests go through src/vortex.ts. See the rate-limit rules in CLAUDE.md.

## Game facts
- Renaming costs 500 Volts (~$4.99), so renames are rare and deliberate.
- 3-character names are still being claimed.

## Open questions
These are unknown so far:
- Are old names released after a rename?
- Is there a batch endpoint or an "online players" endpoint? Either would make re-checks much cheaper.
- Will the devs give us an API key?

## History and eras
Account #1 belongs to the main dev and was created Apr 23, 2026.
- Pre-devlog: ~22k accounts, Apr 23 – Jun 27.
- Devlog boom: ~69k accounts, Jun 27 – Aug 6 (the YouTube devlogs went viral).
- Slowdown: ~29k accounts, Aug – Dec.

For current numbers (total IDs, signups per day, active accounts), run `npm run stats` rather than relying on any figure written down here.
