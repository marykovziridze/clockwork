#!/usr/bin/env node
// Clockwork onboarding CLI (build contract §3, kept with the kit history). Deterministic: no model calls, no network.
// Brings an existing project under Clockwork 2.0 without losing anything, whatever it has today:
//   A = Clockwork v1 · B = other documentation · C = no documentation.
// Usage:
//   node onboard.mjs discover <project> [--json] [--save]               read-only inventory + case/stack guess (--save: JSON to a new temp folder)
//   node onboard.mjs stage <project> [--to <dir>] [--discover <file>] [--yes] [--json]   without --yes: where, how big, what is left out; copies nothing
//   node onboard.mjs clean [<staging>] [--yes] [--json]                 list staging copies with their size; --yes removes them
//   node onboard.mjs estimate <discover.json> [--only <subfolder>] [--agent-model <alias>] [--json]   agents, models, tokens of the workflow run
//   node onboard.mjs census <dir> [--out f.json] [--json]               IDs + a hash of every doc line
//   node onboard.mjs migrate <staging> [--dry-run] [--reports-dir <rel>] [--json]   mechanical fixes only
//   node onboard.mjs compare <before.json> <after.json> [--plan <ONBOARDING-PLAN.md>] [--json]
//   node onboard.mjs sources <staging> [--json]                         every Source citation resolves to a real line
//   node onboard.mjs quotes <staging> <items.json> [--json]             each swept item's quote is in its source lines
//   node onboard.mjs allow <staging> [--json]                           allow rules for the run, so agents do not prompt
//   node onboard.mjs rebase <staging> <project> [--taken <file,file>] [--json]   take in what changed in the project since stage
//   node onboard.mjs coverage <staging> [--json]                        every line of the old design file has a destination
//   node onboard.mjs apply <staging> <project> [--yes] [--allow-live] [--resume] [--json]
//   node onboard.mjs restore <project> <backup>                       undo an apply from its backup folder (any shell)
//   node onboard.mjs version [<project>]                              this kit's version (and the project's), refuses Node < 22
// Exit 0 ok · 1 refused (compare: something LOST) · 2 crash. Last stdout line: "OK …" or "ERR …".
// Env: CLOCKWORK_ONBOARD_HOME  staging root (default ~/dev/.clockwork-onboard)
//      CLOCKWORK_CLAUDE_BIN    the `claude` binary used for `claude agents --json --cwd <project>` (tests use a stub)
//      CLOCKWORK_SYNCED_ROOTS  synced roots, path.delimiter-separated (same meaning as in install.mjs)
//      CLOCKWORK_ONBOARD_NOW   fixed ISO time (tests only)
// `claude agents --json --cwd <path>` prints active sessions (interactive and background) started under <path>
// as a JSON array: https://code.claude.com/docs/en/cli-reference.md (checked 2026-09-30, CLI 2.1.285).
// Our own session is excluded via CLAUDE_CODE_SESSION_ID / CLAUDE_PID: https://code.claude.com/docs/en/env-vars.md
// onboard source: The command line: parses a command, runs it and prints the result. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { syncedRoots, syncedRootOf as syncedRootOfShared, claudeSpawn, shellArgs } from './platform.mjs';
import { MANIFEST, PLAN, Refusal, WORKDIR, cut, exists, kb, parseArgs, readText, real, refuse, within, writeAtomic } from './common.mjs';
import { PIN_COST, allowRules, estimate, quotes } from './sessions.mjs';
import { discover, printDiscover } from './discover.mjs';
import { clean, stage, track } from './stage.mjs';
import { census } from './census.mjs';
import { compare } from './compare.mjs';
import { OB_SELF, migrate } from './migrate.mjs';
import { apply, restoreBackup } from './apply.mjs';
import { designCoverage } from './coverage.mjs';
import { sources } from './sources.mjs';
import { rebase } from './rebase.mjs';
export { Refusal } from './common.mjs';
export { SECRET, isDesignDoc, normLine, parseCounterLine, parseRegistry, registryInfo } from './registries.mjs';
export { ONBOARD_HARD_MAX, PIN_COST, allowRules, cmpVersions, estimate, liveSessions, quotes } from './sessions.mjs';
export { discover, duplicatesOf } from './discover.mjs';
export { clean, spaceCheck, stage } from './stage.mjs';
export { census } from './census.mjs';
export { compare } from './compare.mjs';
export { migrate, transformRegistry } from './migrate.mjs';
export { apply, restoreBackup } from './apply.mjs';
export { contentLines, designCoverage } from './coverage.mjs';
export { sources } from './sources.mjs';
export { rebase } from './rebase.mjs';

// ── CLI ──────────────────────────────────────────────────────────────────────
const out = (s) => console.log(s);
function printCompare(r) {
  const c = r.counts;
  out(`compare: ${c.beforeFiles} doc files / ${c.beforeIds} IDs before · ${c.afterFiles} / ${c.afterIds} after · ${r.moved} lines moved to another live file · ${r.migrated} rewritten by migrate (originals in migrate-originals.md)`);
  out(`ONLY IN THE ONBOARDING ARCHIVE: ${c.archiveOnlyLines} line(s) no agent will read any more — ${c.archiveOnlyNamedByPlan} named in the plan's "Archived verbatim", ${c.archiveOnlyLines - c.archiveOnlyNamedByPlan} NOT named (counted as LOST)`);
  const show = (label, xs, n = 60) => { if (!xs.length) return; out(`${label} (${xs.length}):`); for (const x of xs.slice(0, n)) out(`  ${/^line/.test(x.type) ? `${x.where}${x.to ? ` → ${x.to}` : ''}  "${x.text}"` : x.text}`); if (xs.length > n) out(`  … ${xs.length - n} more (use --json)`); };
  const T = (...t) => r.lost.filter((x) => t.includes(x.type));
  show('LOST', T('line', 'id-row', 'id-mention', 'counter', 'file'), 200);
  show('NOT LIVE ANY MORE (counted as LOST: the only row left is in an onboarding archive or backup; restore it, or name the ID in "Archived verbatim")', T('id-not-live'), 200);
  show('ONLY IN THE ARCHIVE, NOT NAMED BY THE PLAN (counted as LOST: restore it to its live file, or name the range in "Archived verbatim")', T('line-archive-only'), 200);
  show('ONLY IN BACKUPS / CONFLICT COPIES (kept verbatim, not live — check these)', r.backupOnly);
  show('ONLY IN THE ARCHIVE, named by the plan (kept verbatim — check these)', r.reportOnly);
  show('ACCOUNTED FOR BY THE PLAN ("Archived verbatim")', r.planned, 30);
  if (r.notChecked?.length) { out(`NOT CHECKED (${r.notChecked.length}; ${offloadedWords()}, never read — download each, run census again, then compare):`); for (const x of r.notChecked.slice(0, 60)) out(`  – ${x}`); }
}
function main(argv) {
  const cmd = argv[0];
  const a = parseArgs(argv.slice(1), ['dry-run', 'yes', 'allow-live', 'resume', 'save']);
  const json = (o) => out(JSON.stringify(o, null, 1));
  switch (cmd) {
    case 'discover': {
      if (!a._[0]) refuse('usage: discover <project> [--json] [--save]');
      const d = discover(a._[0]);
      // --save: the JSON goes to a temp folder of its own (mkdtemp: a unique name, readable by this user only), never
      // to a fixed name in a shared temp folder (cross-check E-20, F-19). stage --discover moves it into staging.
      let saved = null;
      if (a.save) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clockwork-discover-'));
        saved = path.join(dir, 'discover.json');
        try { track('discover', dir); } catch { /* clean will not list it; stage --discover still removes it */ }
        writeAtomic(saved, JSON.stringify(d, null, 1) + '\n');
      }
      if (a.json) json(d); else out(printDiscover(d));
      if (saved) out(`  saved: ${saved}`);
      return `${saved ? `saved ${saved} · ` : ''}discover case ${d.case}${d.mode === 'sweep' ? ' (sweep mode: Clockwork 2 already installed)' : ''} · stack ${d.stack.guess} · ${d.docs.length} docs · ${d.registries.length} registries · ${d.notChecked.length} not checked`;
    }
    case 'estimate': {
      if (!a._[0]) refuse('usage: estimate <discover.json> [--only <subfolder>] [--agent-model <alias>] [--json]');
      let d; try { d = JSON.parse(readText(path.resolve(a._[0]))); } catch (e) { refuse(`${a._[0]}: not readable JSON (${e.message})`); }
      const e = estimate(d, { only: a.only || null, agentModel: a['agent-model'] || null });
      if (a.json) json(e); else { out(e.line); if (a['agent-model']) out(PIN_COST); }
      return `estimate: pass maxAgents ${e.max} to the workflow after the user's yes`;
    }
    case 'stage': {
      if (!a._[0]) refuse('usage: stage <project> [--to <dir>] [--discover <file>] [--yes] [--json]');
      const m = stage(a._[0], a.to, { yes: !!a.yes, discoverFile: a.discover || null });
      if (m.plan) {
        if (a.json) json(m);
        else {
          out(`Would copy ${m.files} files (${kb(m.bytes)}) from ${m.project}: about ${kb(m.diskBytes)} on disk, with the read-only before-copy`);
          out(`  to ${m.staging}`);
          if (m.excluded.secrets.length) out(`  left out as possible secrets (${m.excluded.secrets.length}): ${m.excluded.secrets.slice(0, 12).map((x) => x.path).join(', ')}${m.excluded.secrets.length > 12 ? ' …' : ''}`);
          if (m.excluded.big.length) out(`  left out, over 5 MB: ${m.excluded.big.length} file(s)`);
          if (m.gitRepos) out(`  git history is not copied: staging gets an empty repository in its place`);
        }
        return `plan only, nothing copied: ${m.files} files, ${kb(m.bytes)}, about ${kb(m.diskBytes)} on disk → ${m.staging}. Tell the user where and how big; on their yes, run stage again with --yes`;
      }
      if (a.json) json({ ...m, files: undefined });
      else {
        out(`Staged ${m.fileCount} files (${kb(m.bytes)}) → ${m.staging}`);
        for (const g of m.git) out(`  git ${g.repo}: ${g.why}`);
        if (m.excluded.symlinks.length) out(`  not copied (symlinks pointing outside the project): ${m.excluded.symlinks.map((x) => `${x.path} → ${x.target}`).join(', ')}`);
        if (m.symlinks.some((x) => x.stagedAs !== x.target)) out(`  symlinks re-pointed inside staging: ${m.symlinks.filter((x) => x.stagedAs !== x.target).map((x) => x.path).join(', ')}`);
        out(`  before-copy (read-only): ${path.join(m.staging, m.pristine)}`);
        if (m.excluded.secrets.length) out(`  not copied (secrets): ${m.excluded.secrets.map((s) => s.path).join(', ')}`);
        if (m.excluded.big.length) out(`  not copied (over 5 MB): ${m.excluded.big.map((s) => `${s.path} ${kb(s.bytes)}`).join(', ')}`);
        if (m.excluded.offloaded.length) out(`  not copied (${offloadedWords()}, so never read — download each, then re-stage if it matters): ${m.excluded.offloaded.map((s) => s.path).join(', ')}`);
        if (m.excluded.folders.length) out(`  folders skipped: ${m.excluded.folders.slice(0, 20).map((s) => s.rel).join(', ')}${m.excluded.folders.length > 20 ? ' …' : ''}`);
        out(`  manifest: ${path.join(m.staging, MANIFEST)}`);
      }
      return `staged ${m.staging}`;
    }
    case 'clean': {
      const r = clean(a._[0], { yes: !!a.yes });
      if (a.json) json(r);
      else {
        if (!r.copies.length) out(`no staging copies in ${r.base}`);
        for (const c of r.copies) out(`  ${r.removed ? (c.removed ? 'removed' : 'NOT removed') : c.kind === 'discover' ? 'temp' : 'copy'}  ${c.path}  ${kb(c.bytes)}  ${c.kind === 'discover' ? 'discover --save output, never staged' : `of ${c.project}`}  made ${c.createdAt}`);
      }
      const total = kb(r.copies.reduce((n, c) => n + c.bytes, 0));
      if (r.removed && r.copies.some((c) => !c.removed)) refuse(`${r.copies.filter((c) => !c.removed).length} staging copy(ies) could not be removed; see above`);
      return r.removed ? `removed ${r.copies.length} staging copy(ies), ${total}` : `${r.copies.length} staging copy(ies), ${total}, nothing removed; add --yes to remove ${r.copies.length === 1 ? 'it' : 'them'}`;
    }
    case 'census': {
      if (!a._[0]) refuse('usage: census <dir> [--out f.json] [--json]');
      // --out is the census JSON and nothing else (verify-g3 N4, N5): for a staging copy it goes only into its
      // .clockwork-onboard/ folder; census-before.json is written once (the fresh copy's count, skill step 4), so a
      // second count after staging changed cannot become the baseline; an existing file that is not a census is never
      // overwritten.
      if (a.out) {
        const outAbs = path.resolve(a.out), dirAbs = real(path.resolve(a._[0]));
        if (exists(path.join(dirAbs, MANIFEST)) && !within(path.resolve(real(path.dirname(outAbs)), path.basename(outAbs)), path.join(dirAbs, WORKDIR))) refuse(`--out for a staging copy must be inside ${path.join(dirAbs, WORKDIR)}; nothing written`);
        if (path.basename(outAbs) === 'census-before.json' && exists(outAbs)) refuse(`${outAbs} exists: the before-count is taken once, on the fresh staging copy. Re-stage (or onboard.mjs rebase) to take a new one; nothing written`);
        if (exists(outAbs)) { let old = null; try { old = JSON.parse(readText(outAbs)); } catch { /* not JSON */ } if (!old || old.version !== 1 || !old.files) refuse(`${outAbs} exists and is not a census; nothing written`); }
      }
      const c = census(a._[0]);
      if (a.out) writeAtomic(path.resolve(a.out), JSON.stringify(c) + '\n');
      if (a.json) json(c);
      else {
        out(`census ${c.root}: ${c.summary.files} doc files, ${c.summary.lines} lines, ${c.summary.registries} registry files`);
        for (const [p, s] of Object.entries(c.summary.prefixes)) out(`  ${p}: ${s.withRows} IDs with rows (${s.struck} struck), ${s.counterOrMentionOnly} mentioned only (counter / notes), counter next free ${s.counter ? `${p}-${s.counter}` : 'none'}`);
        for (const n of c.notChecked) out(`  NOT CHECKED: ${n}`);
      }
      return `census ${c.summary.files} files${a.out ? ` → ${path.resolve(a.out)}` : ''}`;
    }
    case 'migrate': {
      if (!a._[0]) refuse('usage: migrate <staging> [--dry-run] [--json]');
      const r = migrate(a._[0], { dryRun: !!a['dry-run'], reportsDir: a['reports-dir'] || null });
      if (a.json) json(r);
      else {
        const tail = (x) => { const t = x.replace(/\s+/g, ' ').trim(); return t.length > 200 ? `…${t.slice(-199)}` : t; };
        for (const c of r.changes) {
          out(`CHANGE ${c.file}:${c.line} ${c.kind} — ${c.why}`);
          const show = c.kind === 'duplicate' ? tail : (x) => cut(x, 200); // the VOID marker sits in the last cell
          if (c.before) out(`  - ${show(c.before)}`); for (const x of c.after) out(`  + ${show(x)}`);
        }
        for (const m of r.moves) out(`MOVE ${m.from} → ${m.to} (conflict copy of ${m.copyOf}; not merged)`);
        for (const d of r.sectionDefaults) out(`SECTION ${d.file}: rows meant for "${d.want}" → ${d.use ? `--section "${d.use}"` : 'no section yet (wait for the user)'}`);
        for (const q of r.questions) out(`QUESTION ${q}`);
        if (r.originals) out(`originals of every rewritten line ${r.dryRun ? 'would go' : 'went'} to ${r.originals}`);
      }
      return `migrate ${r.changes.length} change(s), ${r.moves.length} move(s), ${r.questions.length} question(s)${r.dryRun ? ' — dry run, nothing written' : ''}`;
    }
    case 'compare': {
      if (a._.length < 2) refuse('usage: compare <before.json> <after.json> [--plan <ONBOARDING-PLAN.md>] [--json]');
      const load = (p) => { try { return JSON.parse(readText(path.resolve(p))); } catch (e) { refuse(`${p}: not readable JSON (${e.message})`); } };
      if (a.plan && !exists(path.resolve(a.plan))) refuse(`plan not found: ${path.resolve(a.plan)} (write ONBOARDING-PLAN.md first, or run compare without --plan)`);
      const r = compare(load(a._[0]), load(a._[1]), a.plan ? readText(path.resolve(a.plan)) : null);
      if (a.json) json(r); else printCompare(r);
      if (r.lost.length) { process.exitCode = 1; return { err: `${r.lost.length} item(s) LOST` }; }
      return `nothing lost (${r.counts.archiveOnlyLines} line(s) only in the onboarding archive, all named by the plan · ${r.backupOnly.length} only in backups · ${r.planned.length} by the plan)`;
    }
    case 'allow': {
      if (!a._[0]) refuse('usage: allow <staging> [--json]');
      const r = allowRules(a._[0]);
      if (a.json) json(r); else for (const x of r.rules) out(`ALLOW ${x.rule}    · ${x.why}`);
      return `allow: ${r.rules.length} rule(s) for this run. Add them with /permissions (Allow, user settings, so the project is not written) before the workflow; remove them after apply. Nothing here allows apply, stage, clean, rebase, a before-count, or a write outside this staging copy`;
    }
    case 'quotes': {
      if (a._.length < 2) refuse('usage: quotes <staging> <items.json> [--json]');
      let items; try { items = JSON.parse(readText(path.resolve(a._[1]))); } catch (e) { refuse(`${a._[1]}: not readable JSON (${e.message})`); }
      const r = quotes(a._[0], items);
      if (a.json) json(r); else for (const x of r.notFound) out(`NOT FOUND ${x.id}: ${x.why}`);
      return `quotes: ${r.checked} checked, ${r.found.length} found, ${r.notFound.length} not found${r.notCheckable.length ? `, ${r.notCheckable.length} not checkable (PDF)` : ''}`;
    }
    case 'sources': {
      if (!a._[0]) refuse('usage: sources <staging> [--json]');
      const r = sources(a._[0]);
      if (a.json) json(r);
      else {
        out(`sources: ${r.checked} citation(s) in ${r.files.join(', ') || 'no onboarding files yet'}${r.beforeCopy ? '' : ' — NO before-copy in this staging folder: checked against staging and the archived originals only'}`);
        for (const x of [...r.failures, ...r.noCite, ...r.missingPaths]) out(`  ✗ ${x}`);
        if (r.unfilled.length) out(`${r.unfilled.length} design row(s) still unfilled — held to their Baseline row where one backs them, otherwise not measurable (the plan asks the user): ${r.unfilled.slice(0, 12).map((x) => x.split(': ')[0]).join(', ')}${r.unfilled.length > 12 ? ' …' : ''}`);
        if (r.pointers.length) { out(`${r.pointers.length} line(s) in old documents point at a file onboarding rewrote (${r.rewritten.join(', ')}); check each pointer still holds:`); for (const x of r.pointers.slice(0, 40)) out(`  → ${x}`); if (r.pointers.length > 40) out(`  … ${r.pointers.length - 40} more in ${r.pairsFile}`); }
        out(`every row next to its cited line: ${r.pairsFile}`);
      }
      const bad = r.failures.length + r.noCite.length + r.missingPaths.length;
      if (bad) { process.exitCode = 1; return { err: `${bad} source problem(s): citations that do not resolve, rows with no file:line, or paths that do not exist` }; }
      return `sources: ${r.checked} citation(s) resolve · ${r.unfilled.length} unfilled row(s) · ${r.pointers.length} pointer(s) to rewritten files listed`;
    }
    case 'coverage': {
      if (!a._[0]) refuse('usage: coverage <staging> [--json]');
      const r = designCoverage(a._[0]);
      if (a.json) json(r);
      else {
        out(`design coverage: ${r.why}${r.required ? '' : ' — not required'}`);
        for (const f of r.oldFiles) out(`  ${f.path}: ${f.mapped} of ${f.contentLines} line(s) mapped`);
        for (const x of r.problems) out(`  ✗ ${x}`);
        for (const x of r.unmapped.slice(0, 60)) out(`  UNMAPPED ${x}`);
        if (r.unmapped.length > 60) out(`  … ${r.unmapped.length - 60} more`);
      }
      const bad = r.unmapped.length + r.problems.length;
      if (r.cannotRun) { process.exitCode = 1; return { err: `design coverage could not run: ${r.cannotRun}; apply refuses until it can` }; }
      if (r.required && bad) { process.exitCode = 1; return { err: `design coverage: ${r.unmapped.length} unmapped line(s), ${r.problems.length} problem(s); apply refuses until both are 0` }; }
      return r.required ? `design coverage: all ${r.mapped} line(s) of ${r.oldFiles.map((f) => f.path).join(', ')} have a checked destination` : `design coverage: not required (${r.why})`;
    }
    case 'rebase': {
      if (a._.length < 2) refuse('usage: rebase <staging> <project> [--taken <file,file>] [--json]');
      const r = rebase(a._[0], a._[1], { taken: a.taken ? String(a.taken).split(',').map((x) => x.trim()).filter(Boolean) : [] });
      if (a.json) json(r);
      else { for (const x of r.files) out(`  ${x}`); for (const c of r.conflicts) out(`CONFLICT ${c}`); for (const n of r.notChecked) out(`NOT CHECKED ${n}`); }
      if (r.conflicts.length) { process.exitCode = 1; return { err: `rebase: ${r.conflicts.length} file(s) changed on both sides and could not be merged; nothing written. Merge each into staging by hand (the project's change goes where onboarding put that content), then run rebase again with --taken "<file>,<file>"; or re-stage` }; }
      if (!r.files.length) return 'rebase: the project has not changed since stage — nothing to do';
      return `rebase: ${r.recopied} re-copied, ${r.merged} merged, ${r.added} added, ${r.removed} removed${r.taken ? `, ${r.taken} taken in by hand` : ''} · census-before rebuilt (${r.censusBefore}) · re-run census after + compare + sources before apply`;
    }
    case 'apply': {
      if (a._.length < 2) refuse('usage: apply <staging> <project> [--yes] [--allow-live] [--resume] [--json]');
      const r = apply(a._[0], a._[1], { yes: !!a.yes, allowLive: !!a['allow-live'], resume: !!a.resume });
      if (a.json) json(r);
      else {
        for (const n of r.notices) out(n);
        for (const x of r.writes) out(`WRITE ${x.path}${x.new ? ' (new)' : ''}`);
        out(`${r.unchanged} file(s) already identical — not touched`);
        for (const x of r.notRemoved) out(`NOT REMOVED ${x} — gone from staging, but apply never deletes; remove it by hand after checking`);
        for (const x of r.symlinksNotApplied) out(`NOT APPLIED ${x} — symlink or non-file; do it by hand`);
        for (const x of r.notCopiedOffloaded) out(`NOT COPIED ${x} — ${offloadedWords()} at stage time, never read; left as it is in the project`);
        for (const x of r.notCheckedOffloaded) out(`NOT CHECKED ${x} — ${offloadedWords()} now; staging did not change it, so it was not written`);
        if (r.backup) out(`backup: ${r.backup}/ (SHA256SUMS, CREATED.txt${exists(path.join(r.project, r.backup, PLAN)) ? `, ${PLAN}` : ''})`);
        if (r.doctor?.ran) out(`doctor (exit ${r.doctor.exit}; full report: ${r.doctor.full}):\n${r.doctor.errors.length ? `${r.doctor.errors.join('\n')}\n…\n` : ''}${r.doctor.tail}`); else if (r.doctor) out(`doctor NOT RUN: ${r.doctor.why}`);
      }
      if (!r.writes.length) return 'apply: nothing differs — nothing written';
      return `applied ${r.writes.length} file(s) · backup ${r.backup} · doctor ${r.doctor.ran ? `exit ${r.doctor.exit}` : 'not run'}`;
    }
    case 'restore': {
      if (a._.length < 2) refuse('usage: restore <project> <backup folder>');
      const r = restoreBackup(a._[0], a._[1]);
      return `restored ${r.restored} file(s) from the backup, removed ${r.removed} file(s) apply had created; every restored file matches SHA256SUMS`;
    }
    case 'version': {
      const kitDir = path.dirname(path.dirname(OB_SELF));
      if (Number(process.versions.node.split('.')[0]) < 22) refuse(`Node ${process.versions.node} is older than 22; install Node 22 or newer`);
      let v = 'unknown'; try { v = readText(path.join(kitDir, 'VERSION')).trim(); } catch { /* stays unknown */ }
      let pv = '';
      if (a._[0]) { const m = path.join(path.resolve(a._[0]), '.claude', '.clockwork-manifest.json'); try { pv = ` · project ${JSON.parse(readText(m)).version || 'unknown'}`; } catch { pv = ' · project: no Clockwork manifest (not installed)'; } }
      return `${v} · node ${process.versions.node}${pv}`;
    }
    default:
      refuse('usage: onboard.mjs discover|stage|clean|estimate|census|migrate|compare|sources|quotes|allow|rebase|coverage|apply|restore|version … (see the top of this file)');
  }
}

const isMain = (() => { try { return process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  try {
    const r = main(process.argv.slice(2));
    if (r && typeof r === 'object' && r.err) out(`ERR ${r.err}`);
    else { out(`OK ${r}`); process.exitCode = 0; }
  } catch (e) {
    if (e instanceof Refusal) { out(`ERR ${e.message}`); process.exitCode = 1; }
    else if (e?.halfApplied) { out(`ERR ${e.message}`); process.exitCode = 2; }
    else { console.error(e?.stack || e); out(`ERR crash: ${e?.message || e}`); process.exitCode = 2; }
  }
}
