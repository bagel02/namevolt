// Stop hook for Claude Code: runs when Claude finishes a turn in this project.
// 1. Typecheck (npm run typecheck).
// 2. History-safety check: looks at lines added since the last commit (and new untracked files)
//    for SQL that could destroy data NameVolt can't recreate.
// If either check fails, it exits with code 2, so Claude sees the problem and fixes it before stopping.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const PROTECTED = ["accounts", "name_history", "hourly_stats", "daily_stats", "daily_shirts"];
const T = `(?:${PROTECTED.join("|")})\\b`;
const DANGEROUS = [
  [new RegExp(`\\bDELETE\\s+FROM\\s+${T}`, "i"), "DELETE from a protected table"],
  [new RegExp(`\\bTRUNCATE\\b`, "i"), "TRUNCATE"],
  [/\bDROP\s+TABLE\b/i, "DROP TABLE"],
  [/\bDROP\s+COLUMN\b/i, "DROP COLUMN"],
  [/\bALTER\s+TABLE\s+\w+\s+DROP\b/i, "ALTER TABLE ... DROP"],
];
// UPDATE name_history may only change is_current and last_seen. Look only at the SET part (before WHERE).
const NAME_HISTORY_SET = /\bUPDATE\s+name_history\s+SET\s+([\s\S]*?)(?:\bWHERE\b|$)/i;
const ALLOWED_COLS = new Set(["is_current", "last_seen"]);
function badNameHistoryUpdate(line) {
  const m = line.match(NAME_HISTORY_SET);
  if (!m) return false;
  const cols = [...m[1].matchAll(/(\w+)\s*=/g)].map((x) => x[1].toLowerCase());
  return cols.some((c) => !ALLOWED_COLS.has(c));
}
const SKIP = (file) => /\.(md|txt)$/i.test(file) || file.includes(".claude/hooks/");

// Read the hook input so we don't block forever if Claude already tried to fix things once.
let input = {};
try { input = JSON.parse(readFileSync(0, "utf8") || "{}"); } catch {}

const run = (cmd) => execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const problems = [];

// --- 1. typecheck ---
try {
  run("npm run typecheck --silent");
} catch (err) {
  const out = `${err.stdout ?? ""}${err.stderr ?? ""}`.trim().split("\n").slice(0, 30).join("\n");
  problems.push(`Typecheck failed (npm run typecheck):\n${out}`);
}

// --- 2. history safety ---
const added = []; // [file, line]
try {
  let file = "";
  for (const line of run("git diff HEAD -U0 --no-color").split("\n")) {
    if (line.startsWith("+++ ")) file = line.replace(/^\+\+\+ (b\/)?/, "");
    else if (line.startsWith("+") && !line.startsWith("+++")) added.push([file, line.slice(1)]);
  }
  for (const f of run("git ls-files --others --exclude-standard").split("\n").filter(Boolean)) {
    if (SKIP(f)) continue;
    try { for (const l of readFileSync(f, "utf8").split("\n")) added.push([f, l]); } catch {}
  }
} catch {
  // Not a git repo or git missing: skip this check rather than blocking.
}
for (const [file, line] of added) {
  if (!file || SKIP(file)) continue;
  for (const [re, what] of DANGEROUS) {
    if (re.test(line)) problems.push(`History-safety: ${what} in ${file}:\n  ${line.trim()}`);
  }
  if (badNameHistoryUpdate(line)) {
    problems.push(`History-safety: overwriting a past name in name_history (only is_current and last_seen may change) in ${file}:\n  ${line.trim()}`);
  }
}

if (problems.length === 0) process.exit(0);

const msg =
  "NameVolt stop-checks found problems:\n\n" + problems.join("\n\n") +
  "\n\nFix these before finishing. History tables must never lose or rewrite data (see CLAUDE.md rules). " +
  "If a flagged line is genuinely safe, explain why to the owner instead of working around the check.";

if (input.stop_hook_active) {
  // Already blocked once this turn: don't loop forever, but still show the problems.
  console.log(JSON.stringify({ systemMessage: msg }));
  process.exit(0);
}
console.error(msg);
process.exit(2);
