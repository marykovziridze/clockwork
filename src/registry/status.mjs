// registry source: append and status, with the verdict gate for VERIFIED. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { LEAD_RE, refuse } from './defs.mjs';
import { cellText, exists, git, mustBeLocal, real, today } from './helpers.mjs';
import { regPath } from './config.mjs';
import { classify } from './parse.mjs';
import { normStatus, parseId } from './shared.mjs';
import { editStatus } from './mint.mjs';
import { attemptOf, judgeTaskMove } from './moves.mjs';

export function cmdAppend(ctx, a) {
  // `append T-3 "…"` without --text: sessions write it that way often enough that refusing only costs a retry.
  const text = a.text ?? a._.slice(2).join(' ');
  if (!text || !text.trim()) refuse('usage: append <ID> --text "…"');
  return editStatus(ctx, a, (s) => {
    if (a.attempt !== undefined && Number(a.attempt) !== attemptOf(s)) refuse(`${a._[1]} is at attempt ${attemptOf(s)}; this write names attempt ${a.attempt}, so another attempt owns the task now. Nothing was written`);
    return `${s} · ${cellText(text)}`;
  });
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
// the hooks, not here: guard-edit and guard-bash refuse a subagent other than the verifier writing a *-verify-*.md
// report or running this command; the main session is not checked, and a shell can still write a file the hooks do
// not read (AGENTS.md rule 8 says so).
// The verifier's return format, exactly (verify-g5 N-9): "VERDICT: PASS · <url> · <sha> · <date>", PASS optionally
// followed by a parenthesis (verify-change writes "PASS (scoped to …)"). "PASS | BLOCK | PARTIAL" or "PASS not reached"
// is not a PASS. Group 1 is the sha field.
export const VERDICT_LINE_RE = /^\s*`?VERDICT:\s*PASS(?:\s*\([^)]*\))?\s*·\s*\S+\s*·\s*([0-9a-f]{7,40})\b/i;
export const VERDICT_PATH_RE = /(?:^|[\s(`'"])((?:[\w.~-]+\/)*reports\/([A-Z]+-\d+)-verify-([0-9a-f]{7,40})\.md)\b/gi;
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
    return { ok: true };
  }
  return { ok: false, tried };
}
export function cmdStatus(ctx, a) {
  const next = normStatus(a._[2] || '');
  const id = parseId(a._[1]);
  // A T-prefixed ID, or any row in the task file however --file spells it.
  const task = !!ctx.cfg.idPrefixes.T && (id.prefix === 'T' || isTaskFile(ctx, a.file || ctx.cfg.idPrefixes[id.prefix]));
  const gated = next.startsWith('✅') && task;
  const how = `the verifier's report: status ${a._[1]} "✅ VERIFIED verifier PASS sha <sha7> · ${ctx.cfg.registryDir}/reports/${a._[1]}-verify-<sha7>.md", where that file (written by the verifier, or by the main session from verify-change's verdict_file) holds the line "VERDICT: PASS · <url> · <sha> · <date>". Closing visual work after the user's look: status ${a._[1]} "✅ VERIFIED the user's look ${today()} · verifier PASS reports/${a._[1]}-verify-<sha7>.md"`;
  // The evidence is judged in THIS call's text, not the row: every BUILT row already carries the builder's own sha.
  if (gated && !VERDICT_PATH_RE.test(next)) { VERDICT_PATH_RE.lastIndex = 0; refuse(`✅ VERIFIED needs ${how}`); }
  VERDICT_PATH_RE.lastIndex = 0;
  return editStatus(ctx, a, (s) => {
    const cls = classify(s);
    if (gated && !['BUILT', 'VERIFYING', 'VERIFIED'].includes(cls)) refuse(`${a._[1]} is ${cls}, not 🔧 BUILT or 🔎 VERIFYING: the builder sets BUILT, then a fresh verifier closes it`);
    const ev = gated ? verdictFound(ctx, a._[1], next) : { ok: true };
    if (!ev.ok) refuse(`✅ VERIFIED evidence refused: ${ev.tried.join('; ')}. It needs ${how}. A URL, a commit sha or any other file is not a verdict; the builder never closes its own task (hard rule 8).`);
    const m = LEAD_RE.exec(s); const built = m ? next + s.slice(m[0].length) : `${next} · ${s}`;
    return task ? judgeTaskMove(ctx, a, a._[1], s, built) : built;
  });
}

