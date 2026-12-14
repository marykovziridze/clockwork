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
//      every PASS report of the call, as the file is now: the NEWEST line for its name in
//      .claude/.state/tasks/.written.jsonl says a verifier agent's tool call left this text. An earlier line never
//      counts: a PASS the verifier itself replaced cannot be put back. Else, by day only, the user's word
//      (--reason): then the record says by "user" and the row "passed on the user's word", never "verifier PASS".
//   2. Overnight there is no second way: exit 3, reason `unproven`. It is no dead end: NEXT names the one route that
//      works by day and overnight (ROUTE): one verifier agent on that commit, whose own report closes the task.
//   3. BLOCK and PARTIAL need no proof: anyone may report bad news.
//   4. A row that is ✅ VERIFIED, and a PASS already on record, stay as they are: nothing is asked again.
//   5. Lines are only added, by the hook, as code: one line per file a verifier's Write, Edit or shell write left.
//   6. The text is compared as the report reader takes it (textHash): a formatter hook that changes line endings,
//      trailing spaces or blank lines after the verifier wrote undoes nothing; a change inside any line does.
// The rule goes by what a command would put on record, never by the status it comes from. It is a lock on the door,
// not a wall: a session with a shell can add a line itself by day, or have a verifier agent write what it dictates
// (AGENTS.md rule 8). Overnight the guards refuse a write to the file and running the hook or this writer by hand.
const VERDICT_FILE = String.raw`[A-Z]+-\d+-verify-[0-9a-f]{7,40}(?:-[A-Za-z0-9]{1,12})?\.md`, PATH_OF = String.raw`[^\s'"<>|;&()=]*` + VERDICT_FILE;
const logOf = (root) => path.join(root, '.claude', '.state', 'tasks', '.written.jsonl');
const usable = (f, since) => { try { const s = fs.statSync(f); return s.isFile() && offloadState(f, s) === 'local' && s.mtimeMs >= since; } catch { return false; } };
// \r\n counts as \n; spaces and tabs at a line's end and empty lines are left out. Nothing inside a line is touched
// (a bare \r stays), so no word of a VERDICT line, and no line break the reader would see, can hide in what is ignored.
export const textHash = (text) => sha(String(text).replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/, '')).filter(Boolean).join('\n'));
// The files a shell command names as written to: after > or >>, tee, Set-Content, Out-File, Add-Content, or as the
// last word of cp, mv, install, Copy-Item, Move-Item, or as the name `registry.mjs report <NAME> --from <draft>` files
// a draft under. A file it only reads (cat, grep, cp FROM it, report --from it, verdict) is none.
const TARGETS = [new RegExp(String.raw`(?:>>?|\btee\b(?:\s+-a)?|\b(?:Set-Content|Out-File|Add-Content)\b(?:\s+-(?:Path|FilePath|LiteralPath))?)\s*["']?(${PATH_OF})`, 'gi'),
  new RegExp(String.raw`\b(?:cp|mv|install|Copy-Item|Move-Item)\b[^|;&\n]*\s["']?(${PATH_OF})["']?\s*(?=$|[|;&\n])`, 'gi'),
  new RegExp(String.raw`\bregistry\.mjs["']?\s+report\s+(?:--from\s+\S+\s+)?["']?(${PATH_OF})`, 'gi')];
const MAX_LOG = 256 * 1024;

// The hook's one writer (hooks/report-written.mjs, PostToolUse): `input` is the hook input as Claude Code sent it.
// Inside the kit's verifier agent only (agent_id set: a subagent; a main session started with --agent verifier has
// none). Write and Edit name their file. A shell command counts for the files it names as written to (TARGETS) that
// changed while it ran (duration_ms, and 5 s for the hook's own start). A name built at run time, a write by a script
// and one that outlives the command leave no line: verifier.md says to write the report with the Write tool. Each
// line is one append of under 512 bytes, so parallel hooks need no lock. Past MAX_LOG the file is cut to the newest
// line per name (the only one that counts); a line appended in that very moment can be lost, which costs one more
// check and never gives a PASS. Never throws; returns the number of lines added.
export function reportWritten(root, input) {
  try {
    if (!input || typeof input.agent_id !== 'string' || !input.agent_id || input.agent_type !== 'verifier') return 0;
    const ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}, cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
    const shell = typeof ti.command === 'string', one = typeof ti.file_path === 'string' && new RegExp(`(^|[\\\\/])${VERDICT_FILE}$`, 'i').test(ti.file_path) ? [ti.file_path] : [];
    const named = shell ? TARGETS.flatMap((re) => [...ti.command.matchAll(re)].map((m) => m[1])) : one;
    if (!named.length) return 0;
    const reports = path.join(root, loadConfig(root).registryDir, 'reports'), since = shell ? Date.now() - (Number(input.duration_ms) || 0) - 5000 : 0;
    const files = new Set(named.flatMap((f) => (shell ? [path.resolve(cwd, f), path.join(reports, path.basename(f))] : [path.resolve(cwd, f)])).filter((f) => usable(f, since)).map(real));
    const log = logOf(root);
    for (const f of files) {
      fs.mkdirSync(path.dirname(log), { recursive: true });
      fs.appendFileSync(log, `${JSON.stringify({ name: path.basename(f), hash: textHash(fs.readFileSync(f, 'utf8')), agent: input.agent_id.slice(0, 80), type: 'verifier', tool: String(input.tool_name || '').slice(0, 20), at: new Date().toISOString() })}\n`);
    }
    if (files.size && fs.statSync(log).size > MAX_LOG) {
      const newest = new Map();
      for (const l of fs.readFileSync(log, 'utf8').split('\n')) { try { const j = JSON.parse(l); if (j && typeof j.name === 'string') { newest.delete(j.name); newest.set(j.name, l); } } catch { /* a torn or empty line */ } }
      const tmp = `${log}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${[...newest.values()].join('\n')}\n`); fs.renameSync(tmp, log);
    }
    return files.size;
  } catch { return 0; }
}
// Is a verifier on record as the writer of this report as it is now? Only the newest line for the name is asked.
function writtenBy(root, name, hash) {
  try {
    if (offloadState(logOf(root)) !== 'local') return null;
    for (const l of fs.readFileSync(logOf(root), 'utf8').split('\n').reverse()) { if (!l) continue; let j = null; try { j = JSON.parse(l); } catch { /* a torn line */ } if (j && j.name === name) return j.hash === hash ? j : null; }
  } catch { /* no record */ }
  return null;
}
// The one route out of `unproven` that works by day and overnight, whether or not an agent's calls reached the hooks
// (agents a workflow starts: not known). The same words stand in verify-change's result (verdict_file.if_unproven)
// and in the verify-task skill §4; test/report-written.test.mjs holds the three together.
const ROUTE = 'start one verifier agent (Agent tool) on';
// The question both closing commands ask before a PASS goes on record (`reports`: [{ name, rel, hash }], hash from
// textHash). Returns { by: 'verifier' } or, by day with --reason, { by: 'user', reason }; else stops with `unproven`.
// `again`: the same command, which NEXT repeats with --reason by day, after the route.
export function passProof(ctx, a, key, reports, again) {
  const bare = reports.filter((r) => !writtenBy(ctx.root, r.name, r.hash)), atNight = isNightRun();
  if (!bare.length) return { by: 'verifier' };
  const reason = a.reason !== undefined && String(a.reason).trim() ? cellText(a.reason) : '';
  if (reason && !atNight) return { by: 'user', reason };
  const [, stem, sha7] = /^([A-Z]+-\d+-verify-([0-9a-f]{7}))/i.exec(bare[0].name);
  ctx.next = `${ROUTE} ${sha7}: its own report, written with the Write tool as ${stem}-r2.md (or another new label), closes the task: registry.mjs verdict ${key} <that report>${atNight ? '' : `   ·   or, only on the user's word: ${again} --reason "<what the user said>"`}`;
  stop('unproven', `${key}: no verifier agent is on record as the writer of ${bare.map((r) => r.rel).join(', ')} as it is now (written or changed by the session itself or after the verifier's last write, by an agent whose calls reached no hook, by a tool without Clockwork's hooks, or before the upgrade), so its PASS closes nothing: a session does not pass its own work. ${atNight ? 'Overnight no exception is made' : 'By day the user can also pass it: --reason "<what the user said>", kept on record as passed on the user\'s word'}`, atNight ? 3 : 1);
}
