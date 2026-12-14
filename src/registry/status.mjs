// registry source: append and status, with the verdict gate for VERIFIED. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { LEAD_RE, refuse } from './defs.mjs';
import { cellText, exists, git, mustBeLocal, real, today } from './helpers.mjs';
import { regPath } from './config.mjs';
import { classify } from './parse.mjs';
import { normStatus, parseId } from './shared.mjs';
import { editStatus } from './mint.mjs';
import { judgeTaskMove } from './moves.mjs';
import { openAttempt, readTask } from './attempts.mjs';
import { passProof, textHash } from './written.mjs';
import { passed } from './verdict.mjs';

export function cmdAppend(ctx, a) {
  // `append T-3 "…"` without --text: sessions write it that way often enough that refusing only costs a retry.
  const text = a.text ?? a._.slice(2).join(' ');
  if (!text || !text.trim()) refuse('usage: append <ID> --text "…"');
  return editStatus(ctx, a, (s) => `${s} · ${cellText(text)}`, 'append');
}
// The task registry, by resolved path: `--file ./.claude/TASKS.md`, `--file TASKS.md` and a symlink are the same file.
export function isTaskFile(ctx, f) {
  const t = ctx.cfg.idPrefixes.T;
  return !!t && !!f && real(regPath(ctx, f)) === real(regPath(ctx, t));
}
// ✅ VERIFIED on a task (cross-check B-3, C-12): the evidence is the verifier's verdict file and nothing else.
// It must be <registryDir>/reports/<this ID>-verify-<sha7>.md (resolved: no other folder, no registry, no history
// file), exist, and hold a line "VERDICT: PASS … <sha7>" (the first line of the verifier's return format); in a git
// repository the sha must be a commit. A URL, a bare sha or any other file is refused. Who wrote the file is checked by
// the hooks: guard-edit and guard-bash refuse a subagent other than the verifier writing a *-verify-*.md report or
// running this command, and the report-written hook records each file a verifier agent wrote. A close that rests on
// the file alone (a legacy record, a row with no attempt, not a git project) asks for that record, or by day the
// user's word (--reason): written.mjs, passProof. A close on a PASS `verdict` put on record was asked there.
// The verifier's return format, exactly (verify-g5 N-9): "VERDICT: PASS · <url> · <sha> · <date>", PASS optionally
// followed by a parenthesis (verify-change writes "PASS (scoped to …)"). "PASS | BLOCK | PARTIAL" or "PASS not reached"
// is not a PASS. Group 1 is the sha field.
export const VERDICT_LINE_RE = /^\s*`?VERDICT:\s*PASS(?:\s*\([^)]*\))?\s*·[^·]+·\s*([0-9a-f]{7,40})\b/i; // the second field: a URL, or the checks in words ("npm test, lint")
// A report's name may end in a label of 1 to 12 letters or digits (T-12-verify-abc1234-refuter.md, …-r2.md): two
// verifiers on one commit, or a second run of one, each keep their own file.
export const VERDICT_PATH_RE = /(?:^|[\s(`'"])((?:[\w.~-]+\/)*reports\/([A-Z]+-\d+)-verify-([0-9a-f]{7,40})(?:-[A-Za-z0-9]{1,12})?\.md)\b/gi;
export function verdictFound(ctx, id, text) {
  const reports = real(path.join(ctx.root, ctx.cfg.registryDir, 'reports'));
  const tried = [];
  for (const m of String(text).matchAll(VERDICT_PATH_RE)) {
    const [, rel, rid, sha7] = m;
    if (rid.toUpperCase() !== id.toUpperCase()) { tried.push(`${rel} (names ${rid}, not ${id})`); continue; }
    const cands = [ctx.root, path.join(ctx.root, ctx.cfg.registryDir), process.cwd()].map((b) => path.resolve(b, rel));
    const file = cands.find((c) => exists(c) && path.dirname(real(c)) === reports);
    const elsewhere = !file && cands.find((c) => exists(c));
    if (elsewhere) { tried.push(`${rel} (found at ${elsewhere}, but a verdict lives in ${path.relative(ctx.root, reports)}/: copy it with registry.mjs report ${path.basename(rel)} --from "${elsewhere}")`); continue; }
    if (!file) { tried.push(`${rel} (no such file in ${path.relative(ctx.root, reports) || '.'}/)`); continue; }
    const body = fs.readFileSync(mustBeLocal(file), 'utf8');
    const short = sha7.slice(0, 7).toLowerCase();
    const line = body.split(/\r?\n/).find((l) => { const v = VERDICT_LINE_RE.exec(l); return v && (v[1].toLowerCase().startsWith(short) || short.startsWith(v[1].toLowerCase())); });
    if (!line) { tried.push(`${rel} (no "VERDICT: PASS · <url> · ${short}… · <date>" line)`); continue; }
    let repo = true; try { git(ctx.root, ['rev-parse', '--git-dir']); } catch { repo = false; }
    if (repo) { try { git(ctx.root, ['cat-file', '-e', `${sha7}^{commit}`]); } catch { tried.push(`${rel} (${sha7} is not a commit here)`); continue; } }
    return { ok: true, name: path.basename(real(file)), rel: path.relative(ctx.root, file), hash: textHash(body) };
  }
  return { ok: false, tried };
}
// A T-prefixed ID, or any row in the task file however --file spells it.
const isTaskRow = (ctx, a) => { const id = parseId(a._[1]); return !!ctx.cfg.idPrefixes.T && (id.prefix === 'T' || isTaskFile(ctx, a.file || ctx.cfg.idPrefixes[id.prefix])); };
export function cmdStatus(ctx, a) {
  const next = normStatus(a._[2] || '');
  const id = parseId(a._[1]);
  const task = isTaskRow(ctx, a);
  const gated = next.startsWith('✅') && task;
  const how = `the verifier's report: registry.mjs verdict ${a._[1]} ${ctx.cfg.registryDir}/reports/${a._[1]}-verify-<sha7>.md reads it and closes the task (that file, written by a verifier agent, holds the line "VERDICT: PASS · <url> · <sha> · <date>"). Closing visual work after the user's look (verdict … --look-owed first): status ${a._[1]} "✅ VERIFIED the user's look ${today()} · verifier PASS reports/${a._[1]}-verify-<sha7>.md"`;
  // The evidence is judged in THIS call's text, not the row: every BUILT row already carries the builder's own sha.
  if (gated && !VERDICT_PATH_RE.test(next)) { VERDICT_PATH_RE.lastIndex = 0; refuse(`✅ VERIFIED needs ${how}`); }
  VERDICT_PATH_RE.lastIndex = 0;
  return editStatus(ctx, a, (s) => {
    const cls = classify(s);
    if (gated && !['BUILT', 'VERIFYING', 'VERIFIED', 'LIVE-UNVERIFIED'].includes(cls)) refuse(`${a._[1]} is ${cls}, not 🔧 BUILT, 🔎 VERIFYING or 🚀 LIVE-UNVERIFIED: the builder sets BUILT, then a fresh verifier closes it`);
    const ev = gated ? verdictFound(ctx, a._[1], next) : { ok: true };
    if (!ev.ok) refuse(`✅ VERIFIED evidence refused: ${ev.tried.join('; ')}. It needs ${how}. A URL, a commit sha or any other file is not a verdict; the builder never closes its own task (hard rule 8).`);
    // The text that followed the old marker stays behind the new status. Text the tool wrote itself there (`verdict`,
    // `reopen`) is set apart with the separator, so "… by the builder" does not run on into "verifier BLOCK …".
    const m = LEAD_RE.exec(s), tail = m ? s.slice(m[0].length) : '';
    const built = !m ? `${next} · ${s}` : /^ (?:verifier (?:PASS|BLOCK)\b|passed on the user's word|not measured \(|needs the user: |reopened \d{4}-)/.test(tail) ? `${next} ·${tail}` : next + tail;
    if (gated && cls !== 'VERIFIED') {
      const st = readTask(ctx, id.key);
      if ((!st || st.legacy || !openAttempt(st)) && st?.pass?.report !== ev.name && passProof(ctx, a, a._[1], [ev], `registry.mjs status ${a._[1]} "${next}"`).by === 'user') return judgeTaskMove(ctx, a, a._[1], s, `${built} · passed on the user's word`);
    }
    if (task) return judgeTaskMove(ctx, a, a._[1], s, built);
    return a.reason !== undefined && String(a.reason).trim() ? `${built} · ${cellText(a.reason)}` : built;
  });
}

