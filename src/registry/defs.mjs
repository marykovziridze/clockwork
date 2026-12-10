// registry source: Shared definitions: errors, defaults, registry names, status markers and the row rule. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import { execFileSync, spawnSync } from 'node:child_process';

export class Refusal extends Error {}
export class Conflict extends Error {}
export const refuse = (m) => { throw new Refusal(m); };
// Refusals with their own exit code: 3 = only the user can unblock it; 4 = busy, run it again in a moment.
export class NeedsHuman extends Refusal {}
export class Busy extends Refusal {}
export const say = (m) => console.log(m);

export const DEFAULTS = {
  registryDir: '.claude', siteDir: '.', rowBudget: 1500, headerBudget: 1500,
  backupDir: 'PM/archive/registry-backups',
  idPrefixes: { T: 'TASKS.md', C: 'CLIENT.md', CD: 'CLIENT.md', A: 'OPEN-ASKS.md', Q: 'APPROVAL-QUEUE.md' },
};
// Limits per task (clockwork.json "tasks"): [default, lowest, highest]; a value that is not a whole number in that
// range is replaced by the default. failLimit and partialLimit are read from the step that counts checks.
export const TASK_LIMITS = { failLimit: [2, 1, 10], partialLimit: [2, 1, 10], takeoverLimit: [1, 1, 10], quietMinutes: [30, 10, 120] };
export const REGISTRIES = ['TASKS.md', 'CLIENT.md', 'FACTS.md', 'MEETING-LOG.md', 'OPEN-ASKS.md', 'APPROVAL-QUEUE.md', 'DOC-MAP.md', 'ROUTING.md'];
export const FILE_SECTION = { 'TASKS.md': '## Open', 'CLIENT.md': '## Client asks', 'OPEN-ASKS.md': '## Open', 'APPROVAL-QUEUE.md': '## Queue', 'DECISIONS.md': '## Decisions' };
export const PREFIX_SECTION = { CD: '## Confirmed Decisions' };
export const MARKERS = ['⬜ OPEN', '🔎 VERIFYING', '🔧 BUILT', '✅ VERIFIED', '🚀 LIVE-UNVERIFIED', '⏸ PARKED', '✖ VOID'];
export const EMOJI_CLASS = { '⬜': 'OPEN', '🔎': 'VERIFYING', '🔧': 'BUILT', '✅': 'VERIFIED', '🚀': 'LIVE-UNVERIFIED', '⏸': 'PARKED', '✖': 'VOID' };
export const LEAD_RE = /^(\p{Extended_Pictographic})️?(?: (?:LIVE-UNVERIFIED|VERIFYING|VERIFIED|OPEN|BUILT|PARKED|VOID)(?![\w-]))?/u;
// A ✅ that still carries open work stays live (lesson L116: an owed look or open sub-item is open).
// A person's look is open work too: "the user's look", or a name ("Sam's look") in rows written before 2.2.0.
export const LIVE_SIGNAL = /\b(owed|pending|blocked|not merged|awaiting|depends on|still open|not yet)\b|⏳|the user's look/i;
export const NAMED_LOOK = /\b\p{Lu}\p{Ll}+['’]s look\b/u;
// Rows are written as `| T-12 |`; a legacy bold ID `| **T-12** |` is still read, so it counts as taken.
export const ROW_RE = /^\|\s*(?:\*\*)?([A-Z]+)-(\d+)(?:\*\*)?\s*\|/;
export const COUNTER_RE = /next free: `([A-Z]+)-(\d+)`/g;
// THE row rule, shared with clockwork-doctor.mjs (test/registry.test.mjs runs both on one fixture):
// 1. A line is a row of ID X when its first cell (cells split on unescaped `|`), with every * ~ _ removed, is exactly X:
//    `| T-12 |`, `| **T-12** |`, `| *T-12* |`, `| ~~T-12~~ |`. A first cell of IDs only, joined by / · , & + (a
//    combined key, `| ~~T-7 / T-8~~ |`, `| T-61 · T-89 · T-133 |`) keeps every one of them taken, but it is not a full
//    row of any (never a duplicate, never edited). `| T-12a |` and `| T-5 · update 2026-08-25 |` are NOT rows of
//    T-12 / T-5 (sub-items and notes). The doctor imports rowIdsOf, so both read rows the same way.
// 2. A pointer row (≤ 2 cells, or a cell saying "→ archived" / "archived →" / "→ X-ARCHIVE.md") keeps its ID taken,
//    but it is not a second row, and it is never the row append/status edit.
// 3. A row whose status opens with "✖ VOID — duplicate of …" (what onboarding writes, CONTRACT-ONBOARD §3) is the
//    same: taken, not a second row, not edited.
export const ID_TOKEN_RE = /(?<![A-Za-z0-9])([A-Z]+)-(\d+)(?!\d)/g;
// A pointer cell STARTS with the arrow (rotate writes "→ archived <date> (<FILE>)"): a title that merely mentions
// "→ archived" somewhere ("Move 2019 news → archived section") is a row like any other (cross-check B-12).
// A title that starts with the arrow ("→ archived pages get a redirect") is still a row (verify-g5): the arrow must be
// followed by nothing, a date or "(": the shapes rotate and older onboarding wrote.
export const POINTER_RE = /^\s*(?:→\s*archived(?:\s*$|\s+\d{4}-\d{2}-\d{2}\b|\s*\()|archived\s*→|→\s*`?[A-Z-]*ARCHIVE\.md)/i;
export const VOID_DUP_RE = /^✖️?\s*VOID\s*[—–-]+\s*duplicate of\b/i;
// Old counter lines onboarding has not converted yet ("> **Next free: T-31**", "Next free IDs: C-9 · CD-3",
// "> Next free: **C-9**"). next and check read them; mint refuses until the line is in the format above.
export const LEGACY_HEAD_RE = /next[ -]?free(?:\s+IDs?)?(?:\s+[A-Z]+-#+)?[\s*:`]*/gi;
export const LEGACY_TOKEN_RE = /^`?([A-Z]+)-(\d+)`?(?![\w#-])[\s*`]*/;
export const LEGACY_SEP_RE = /^(?:·|,|\/|&|\+|\band\b)[\s*`]*(?:next[ -]?free(?:\s+IDs?)?(?:\s+[A-Z]+-#+)?[\s*:`]*)?/i;
export const LOCK_STALE_MS = 60_000;
// No registry command holds the lock this long (rotate refreshes it as it goes): a holder that is "alive" past this is
// almost surely a reused PID from a crashed run (verify-g5 N-12).
export const LOCK_LIVE_MAX_MS = 10 * 60_000;
// When did process <pid> start? macOS and Linux: ps. Elsewhere, or if ps fails: null (the age rule above decides).
export function processStart(pid) {
  if (process.platform === 'win32') return null;
  try { const t = Date.parse(execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim()); return Number.isFinite(t) ? t : null; } catch { return null; }
}
// ✅ VERIFIED on a task needs a fresh verifier's evidence: a report path, a commit sha or a URL (AGENTS.md hard rule 8).
export const EVIDENCE_RE = /https?:\/\/\S+|\b[0-9a-f]{7,40}\b|[\w.-]+\/[\w./-]+\.(?:md|json|png|jpe?g|txt|log|html)\b/i;

