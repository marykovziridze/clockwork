// registry source: who wrote a verdict file: the record the report-written hook makes, and the question `verdict` asks. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { cellText, offloadState, real, sha } from './helpers.mjs';
import { loadConfig } from './config.mjs';
import { isNightRun, stop } from './attempts.mjs';

// ---------- a session does not pass its own work ----------
// What holds after every command (test/task-verdict-walk.mjs checks it on every route; test/report-written.test.mjs
// one by one):
//   1. A PASS is put on record, and a row reaches ✅ VERIFIED or "PASS · the user's look owed", only with a proof for
//      every PASS report of the call, as the file is now: a line in .claude/.state/tasks/.written.jsonl that says a
//      verifier agent's tool call left exactly these bytes under this name. Else, by day only, the user's word
//      (--reason): then the record says by "user" and the row "passed on the user's word", never "verifier PASS".
//   2. Overnight there is no second way: exit 3, reason `unproven`.
//   3. BLOCK and PARTIAL need no proof: anyone may report bad news.
//   4. A row that is ✅ VERIFIED, and a PASS already on record, stay as they are: nothing is asked again.
//   5. Lines are only added, by the hook, as code: one line per file a verifier's Write, Edit or shell command left.
// The rule goes by what a command would put on record, never by the status it comes from. It is a lock on the door,
// not a wall: a session with a shell can add a line itself by day, or run the hook by hand (AGENTS.md rule 8).
const VERDICT_FILE = String.raw`[A-Z]+-\d+-verify-[0-9a-f]{7,40}(?:-[A-Za-z0-9]{1,12})?\.md`;
const logOf = (root) => path.join(root, '.claude', '.state', 'tasks', '.written.jsonl');
const usable = (f, since) => { try { const s = fs.statSync(f); return s.isFile() && offloadState(f, s) === 'local' && s.mtimeMs >= since; } catch { return false; } };

// The hook's one writer (hooks/report-written.mjs, PostToolUse): `input` is the hook input as Claude Code sent it.
// Inside the kit's verifier agent only (agent_id set: a subagent; a main session started with --agent verifier has
// none). Write and Edit name their file. A shell command is read for verdict file names; a file it names counts when
// it was written while the command ran (duration_ms), so reading a report records nothing. Each line is one append
// of under 512 bytes, so parallel hooks need no lock. Never throws; returns the number of lines added.
export function reportWritten(root, input) {
  try {
    if (!input || typeof input.agent_id !== 'string' || !input.agent_id || !/^(?:clockwork-sessions:)?verifier$/.test(String(input.agent_type || ''))) return 0;
    const ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}, cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
    const shell = typeof ti.command === 'string', one = typeof ti.file_path === 'string' && new RegExp(`(^|[\\\\/])${VERDICT_FILE}$`, 'i').test(ti.file_path) ? [ti.file_path] : [];
    const named = shell ? ti.command.match(new RegExp(`[^\\s'"<>|;&()=]*${VERDICT_FILE}`, 'gi')) || [] : one;
    if (!named.length) return 0;
    const reports = path.join(root, loadConfig(root).registryDir, 'reports'), since = shell ? Date.now() - (Number(input.duration_ms) || 0) - 5000 : 0;
    const files = new Set(named.flatMap((f) => (shell ? [path.resolve(cwd, f), path.join(reports, path.basename(f))] : [path.resolve(cwd, f)])).filter((f) => usable(f, since)).map(real));
    for (const f of files) {
      fs.mkdirSync(path.dirname(logOf(root)), { recursive: true });
      fs.appendFileSync(logOf(root), `${JSON.stringify({ name: path.basename(f), hash: sha(fs.readFileSync(f, 'utf8')), agent: input.agent_id.slice(0, 80), type: String(input.agent_type), tool: String(input.tool_name || '').slice(0, 20), at: new Date().toISOString() })}\n`);
    }
    return files.size;
  } catch { return 0; }
}
// Is a verifier on record as the writer of this report, as it is now (its name and the hash of its text)?
function writtenBy(root, name, hash) {
  try {
    if (offloadState(logOf(root)) !== 'local') return null;
    for (const l of fs.readFileSync(logOf(root), 'utf8').split('\n').reverse()) { if (!l) continue; let j = null; try { j = JSON.parse(l); } catch { /* a torn line */ } if (j && j.name === name && j.hash === hash) return j; }
  } catch { /* no record */ }
  return null;
}
// The question both closing commands ask before a PASS goes on record (`reports`: [{ name, rel, hash }]). Returns
// { by: 'verifier' } or, by day with --reason, { by: 'user', reason }; else stops with `unproven`. `again`: the same
// command, which NEXT repeats with --reason.
export function passProof(ctx, a, key, reports, again) {
  const bare = reports.filter((r) => !writtenBy(ctx.root, r.name, r.hash));
  if (!bare.length) return { by: 'verifier' };
  const reason = a.reason !== undefined && String(a.reason).trim() ? cellText(a.reason) : '';
  const what = `${key}: no verifier agent is on record as the writer of ${bare.map((r) => r.rel).join(', ')} as it is now (written or changed by the session itself, by a tool without Clockwork's hooks, or before the upgrade), so its PASS closes nothing: a session does not pass its own work`;
  if (isNightRun()) { ctx.next = `a fresh verifier agent checks the commit and writes its own report under a new name (a label such as -r2); that one is handed in`; stop('unproven', `${what}. Overnight no exception is made`, 3); }
  if (!reason) { ctx.next = `${again} --reason "<what the user said>"   (only on the user's word; else a fresh verifier agent writes a new report, under a new name)`; stop('unproven', `${what}. By day the user can pass it: --reason "<what the user said>", kept on record as passed on the user's word`); }
  return { by: 'user', reason };
}
