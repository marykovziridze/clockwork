// guard-bash source: evaluate(): one command line in, the decision out. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import path from 'node:path';
import { parseShell } from './parse-shell.mjs';
import { PS_NET_WRITE, PS_OPAQUE_TEXT, opaque } from './powershell.mjs';
import { POSITIONAL, flatten } from './flatten.mjs';
import { R, effectiveDir, parseGit } from './git.mjs';
import { posOf } from './production-helpers.mjs';
import { TABLE_PROGS } from './production-table.mjs';
import { INTERP, directUpload, effectWord, inlineDeploy, isDeployScript, offloadedScript, tableVerdict, unknownEffect, uploadingScript } from './production-verdict.mjs';
import { REG_NAME_IN_CODE, readSmall, registryWrite } from './guard-paths.mjs';
import { cmdText, commandTexts, compilePatterns, guardFileWrite, guardTaint, psTextGuardWrite } from './guard-writes.mjs';
import { afterStopOK, checkGit, isErrexit, isPure, prodBranchSet, pushInfo } from './git-checks.mjs';
import { unsavedCommit } from './unsaved.mjs';
import { maskedCheck } from './piped-checks.mjs';
import { killsNightHelper, prodEnvMigrate, viaScript, worktreeForce } from './scripts.mjs';
import { escRe } from './config.mjs';

// A command that changes or removes OVERNIGHT: an assignment to anything but 1 (inline, on its own, through env; env -u,
// -uNAME and -i included, see unwrap), unset or export -n naming it, or declare / typeset / local / readonly / export
// giving it another value. Other routes (node -e, a script, exec -c, read, printf -v, PowerShell) are not read: main.mjs.
const changedNight = (x) => /^OVERNIGHT\+=/.test(x) || (/^OVERNIGHT=/.test(x) && x !== 'OVERNIGHT=1');
const changesNight = (e) => (e.assigns || []).some(changedNight)
  || (e.prog === 'unset' && e.args.includes('OVERNIGHT'))
  || (e.prog === 'export' && e.args.includes('-n') && e.args.includes('OVERNIGHT'))
  || (['export', 'declare', 'typeset', 'local', 'readonly'].includes(e.prog) && e.args.some(changedNight));
export function evaluate(command, ctx) {
  const res = [];
  const state = { vdir: null, values: [] };
  flatten(parseShell(command), ctx, res, state, 0);
  const warnings = [];
  const findings = [];
  let errexit = false;
  if (ctx.powershell) { // .NET file writes and script blocks inside the text (not shell words)
    const extra = ctx.regNames ? ctx.regNames() : new Set();
    if (PS_NET_WRITE.test(command)) {
      const m = REG_NAME_IN_CODE.exec(command) || [...extra].map((n) => new RegExp(`[\\w./~-]*\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).exec(command)).find(Boolean);
      if (m) findings.push(ctx.overnight ? { deny: R.registry(m[0]) } : { ask: R.registry(m[0]) });
    }
    const gm = ctx.overnight && psTextGuardWrite(command, ctx);
    if (gm) findings.push({ deny: R.guardFile(gm) });
    if (PS_OPAQUE_TEXT.test(command)) findings.push(ctx.overnight ? { deny: opaque('[scriptblock]::Create') } : { ask: opaque('[scriptblock]::Create') });
  }
  const taint = !!ctx.overnight && guardTaint(res, state, ctx);
  // Project lists, compiled once per command line (only when a command needs them).
  let lists = null;
  const L = () => {
    if (lists) return lists;
    const prodCmds = (ctx.productionCommands ? ctx.productionCommands() : []).flatMap(commandTexts).map((t) => escRe(t) + '(?: |$)');
    const previews = ctx.previewTexts ? ctx.previewTexts() : (ctx.previewCommands ? ctx.previewCommands() : []).flatMap(commandTexts);
    lists = {
      prod: compilePatterns([...(ctx.productionPatterns ? ctx.productionPatterns() : []), ...prodCmds], warnings),
      not: compilePatterns(ctx.notProduction ? ctx.notProduction() : [], warnings, 'notProduction'),
      previews,
    };
    return lists;
  };
  let wpSsh; // wp-cli.yml / wp-cli.local.yml with an ssh: key (read once, only for a wp command)
  const env = (e) => ({
    cwd: ctx.cwd,
    isProdBranch: (b) => prodBranchSet(e.vdir || ctx.cwd, ctx).has(b),
    wpConfigSsh: () => {
      if (wpSsh === undefined) {
        wpSsh = false;
        for (const d of new Set([e.vdir || ctx.cwd, ctx.projectDir || ctx.cwd])) for (const nm of ['wp-cli.yml', 'wp-cli.local.yml']) {
          const t = readSmall(path.join(d, nm));
          if (t === false || (t && /^\s*ssh\s*:/m.test(t))) wpSsh = true; // unreadable counts as remote (fail closed)
        }
      }
      return wpSsh;
    },
  });
  const byDay = ctx.productionByDay !== false;
  const rules = [], index = new Map();
  res.forEach((e, k) => {
    if (e.opaque) {
      const why = e.opaque.hard ? `Blocked: "${e.opaque.why}" hides the command as base64, so no guard can read it. Run the command itself, written out in full.` : e.opaque.text || opaque(e.opaque.why);
      findings.push(e.opaque.hard || ctx.overnight ? { deny: why } : { ask: why });
      return;
    }
    if (e.unreadable && ctx.overnight && ctx.stopped) { findings.push({ deny: R.stopped('this command') }); return; }
    if (e.unreadable) {
      if (ctx.overnight) { findings.push({ deny: R.unreadable(e.unreadable) }); rules.push(`unreadable: ${e.unreadable} (overnight only)`); }
      return;
    }
    const g = e.prog === 'git' ? parseGit(e.args) : null;
    if (ctx.overnight && ctx.stopped && !afterStopOK(e, g, ctx)) findings.push({ deny: R.stopped(cmdText(e, g)) });
    if (g && g.sub === 'push') e.push = pushInfo(g, effectiveDir(e, g, ctx), ctx);
    if (g) findings.push(...checkGit(e, g, ctx));
    const unsaved = g && unsavedCommit(e, g, ctx, index);
    if (unsaved) findings.push(unsaved);
    const masked = g && g.sub === 'commit' && !e.args.includes('--dry-run') && maskedCheck(res, k, command, ctx);
    if (masked) { const why = R.masked(cmdText(e, g), masked, !!ctx.powershell); findings.push(ctx.overnight ? { deny: `Blocked during an overnight run: ${why}` } : { ask: why }); }
    const text = cmdText(e, g);
    // Order (deploy-guard-design.md section 2): notProduction and the exact previewDeploy first, then the table, then
    // the project's patterns, then effect words.
    const cleared = L().previews.includes(text) || L().not.some((re) => re.test(text));
    let certain = '', nightOnly = '';
    if (cleared) rules.push(`cleared by clockwork.json (notProduction or commands.previewDeploy): ${text}`);
    else {
      const t = tableVerdict(e, env(e));
      if (t && t.cls === 'prod') {
        if (t.nightOnly) nightOnly = `${t.row.tool}: ${t.why}`; else certain = `${t.row.tool}: ${t.why}`;
        rules.push(`built-in table, ${t.row.tool}${t.nightOnly ? ' (overnight only)' : ''}: ${t.why}. Source: ${t.row.src}, read ${t.row.read}`);
      } else if (t && t.cls === 'unknown') {
        // verify-g4 N1: a table tool's sub-command the row does not know is not cleared. Overnight it is refused; by
        // day it asks only when its words hold an effect word.
        const what = `"${[e.prog, ...posOf(e.args).slice(0, 2)].join(' ')}" is not a sub-command Clockwork's table knows as a read, preview or dry run`;
        const w = unknownEffect(e);
        if (ctx.overnight) nightOnly = `${t.row.tool}: ${what}`;
        else if (w) certain = `${t.row.tool}: ${w}`;
        rules.push(`built-in table, ${t.row.tool}: ${what} (overnight: refused; by day: ${w ? 'asked, effect word' : 'no question'})`);
      } else if (t) rules.push(`built-in table, ${t.row.tool}: a preview, dry run or read`);
      if (t && e.viaXargs && ctx.overnight && !certain && !nightOnly) { nightOnly = `${e.prog} takes more arguments from a pipe (xargs), which cannot be read`; rules.push(`xargs (overnight only): ${nightOnly}`); }
      // By day the same, when no sub-command is written out: xargs's input picks what the tool does (cat list | xargs vercel).
      if (t && e.viaXargs && !ctx.overnight && !certain && !(e.argw || []).some((w) => !w.dyn && !w.s.startsWith('-') && !POSITIONAL.test(w.s))) { certain = `${e.prog} takes its sub-command from xargs's input, which cannot be read`; rules.push(`xargs: ${certain}`); }
      if (g && e.viaXargs && !certain && (g.sub === 'push' || !g.sub || (e.argw || []).some((w) => w.dyn && w.s === g.sub))) { certain = `git ${g.sub === 'push' ? 'push takes what it pushes' : 'takes its sub-command'} from xargs's input, which cannot be read`; rules.push(`xargs: ${certain}`); }
      const pat = L().prod.find((re) => re.test(text));
      if (pat && !certain) { certain = `matches clockwork.json productionPatterns or commands.productionDeploy`; rules.push(`clockwork.json: ${pat.source.slice(4, -1)}`); }
      if (e.push && e.push.targetsMain && !certain) { certain = e.push.why; rules.push(`git: ${e.push.why}`); }
      if (e.push && e.push.night && !certain && !nightOnly) { nightOnly = e.push.night; rules.push(`git (overnight only): ${e.push.night}`); }
      if (!certain && !nightOnly && ctx.overnight) {
        const w = (!t && effectWord(e)) || (isDeployScript(e) ? 'a script named for deploying' : null) || inlineDeploy(e, ctx, ctx.inlineDepth || 0);
        if (w) { nightOnly = w; rules.push(`effect word (overnight only): ${w}`); }
      }
      if (!certain && !nightOnly && ctx.overnight) {
        const m = prodEnvMigrate(e);
        if (m) { nightOnly = m; rules.push(`production environment (overnight only): ${m}`); }
      }
      // verify-g4 N6: npm run <x>, make <target>, bash <file>, ./file.sh run what is written elsewhere. Overnight that
      // text is read (one level, then recursively up to SCRIPT_DEPTH) and judged by the same rules.
      if (!certain && !nightOnly && ctx.overnight && !(!TABLE_PROGS.has(e.prog) && (directUpload(e) || uploadingScript(e, ctx.cwd)))) { // an upload sign is reported below, by name
        const v = viaScript(e, ctx);
        if (v) { nightOnly = v.why; rules.push(`script (overnight only): ${v.rule}`); }
      }
    }
    const merge = !!g && g.sub === 'merge' && !g.rest.some((w) => ['--abort', '--quit', '--continue'].includes(w));
    const chained = !!e.sep && e.sep !== '&&' && e.sep !== '|';
    if (ctx.overnight && (certain || nightOnly)) findings.push({ deny: R.overnight(text, certain || nightOnly) });
    else if (ctx.overnight && !cleared && !TABLE_PROGS.has(e.prog)) {
      // Overnight a script that cannot be read cannot be cleared, and nobody is there to ask: denied (fail closed), with
      // the one command that fixes it. In the day this check does not run at all.
      const off = offloadedScript(e, ctx.cwd);
      const why = off ? null : directUpload(e) || uploadingScript(e, ctx.cwd);
      if (off) findings.push({ deny: R.offloadedScript(text, off) });
      else if (why) { findings.push({ deny: R.overnight(`${text} [${why}]`) }); rules.push(`upload check (overnight only): ${why}`); }
    } else if (!ctx.overnight && certain && byDay) findings.push({ ask: R.prodAsk(text, certain) });
    const reg = registryWrite(e, ctx.cwd, ctx.registryDir ? ctx.registryDir() : '.claude', ctx.regNames ? ctx.regNames() : undefined);
    if (reg) findings.push(ctx.overnight ? { deny: R.registry(reg) } : { ask: R.registry(reg) });
    // Fix 18 (cross-check B-5): cleanup.mjs --apply removes folders and stops processes: the user's go by day, never overnight
    if (INTERP.has(e.prog.replace(/[\d.]+$/, '')) && /(^|[\\/])cleanup\.mjs$/.test(e.args.find((a) => !a.startsWith('-')) || '') && e.args.includes('--apply')) {
      findings.push(ctx.overnight ? { deny: `Blocked during an overnight run: ${R.cleanup(text)}` } : { ask: R.cleanup(text) });
    }
    // The night is marked by OVERNIGHT=1; the night may not change or remove it (registry.mjs and the guards read it).
    if (ctx.overnight && changesNight(e)) findings.push({ deny: R.nightVar(text) });
    // Fix 10b follow-up (verify-g4 N12): the night's own stop clock and caffeinate are not the night's to end
    const kp = ctx.overnight && killsNightHelper(e, ctx, command);
    if (kp) findings.push({ deny: R.selfKill(kp) });
    const wf = worktreeForce(e, g, ctx);
    if (wf) findings.push(ctx.overnight ? { deny: `Blocked during an overnight run: ${R.worktreeForce(wf)}` } : { ask: R.worktreeForce(wf) });
    const gf = ctx.overnight && guardFileWrite(e, ctx.cwd, ctx, k, res, taint);
    if (gf) findings.push({ deny: R.guardFile(gf) });
    // A deploy/merge must be chained with && (never ; newline || &), unless nothing that can fail ran before it
    // or the script started with `set -e`.
    if (chained && (certain || merge) && !errexit && !res.slice(0, k).every(isPure)) findings.push({ deny: R.chain(text, !!ctx.powershell) });
    if (isErrexit(e)) errexit = true;
  });
  return { findings, warnings, rules };
}

