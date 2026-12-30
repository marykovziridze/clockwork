// guard-bash source: Git helpers (parsing git arguments, the main checkout and its peers) and the rule texts. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// ---------------------------------------------------------------- git helpers
export function parseGit(args) {
  const g = { dirs: [], cfgs: [], sub: null, rest: [] };
  let i = 0;
  const longArg = new Set(['--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source']);
  while (i < args.length) {
    const s = args[i];
    if (s === '-C') { g.dirs.push(args[i + 1] || ''); i += 2; continue; }
    if (s === '-c') { g.cfgs.push(args[i + 1] || ''); i += 2; continue; }
    if (s.startsWith('-c') && s.includes('=') && !s.startsWith('--')) { g.cfgs.push(s.slice(2)); i++; continue; }
    if (longArg.has(s)) { i += 2; continue; }
    if (s.startsWith('-')) { i++; continue; }
    break;
  }
  g.sub = args[i] === undefined ? null : args[i];
  g.rest = args.slice(i + 1);
  return g;
}

export function scanOpts(rest, { shortArg = '', shortOptional = '', longArg = new Set() } = {}) {
  const flags = []; const pos = [];
  let dd = false;
  for (let i = 0; i < rest.length; i++) {
    const s = rest[i];
    if (dd) { pos.push(s); continue; }
    if (s === '--') { dd = true; continue; }
    if (s.startsWith('--')) {
      const eq = s.indexOf('=');
      const name = eq < 0 ? s : s.slice(0, eq);
      flags.push(name);
      if (eq < 0 && longArg.has(name)) i++;
      continue;
    }
    if (s.length > 1 && s[0] === '-' && !/^-\d/.test(s)) {
      for (let k = 1; k < s.length; k++) {
        const ch = s[k];
        flags.push('-' + ch);
        if (shortArg.includes(ch)) { if (k === s.length - 1) i++; break; }
        if (shortOptional.includes(ch)) break;
      }
      continue;
    }
    pos.push(s);
  }
  return { flags, pos };
}

export const isLong = (f, full, min) => f.length >= min && full.startsWith(f);
export const isNoVerify = (f) => isLong(f, '--no-verify', 7);
export const SWEEP = /^(\.{1,2}\/*|\*|:\/|:\(top\))$/;
export const EXCLUDE_ONLY = /^:(\(exclude\)|!|\^)/;

export function git(dir, args, timeout = 3000) {
  try {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', timeout, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } });
    if (r.error || r.status !== 0) return null;
    return r.stdout.trim();
  } catch { return null; }
}

export function realp(p) { try { return fs.realpathSync(p); } catch { return path.resolve(p); } }

export function mainCheckoutWithPeers(dir) {
  const top = git(dir, ['rev-parse', '--show-toplevel']);
  const list = git(dir, ['worktree', 'list', '--porcelain']);
  if (!top || !list) return null;
  const entries = list.split(/\n\s*\n/).map((b) => {
    const lines = b.split('\n');
    const wt = lines.find((l) => l.startsWith('worktree '));
    return wt ? { path: wt.slice(9), prunable: lines.some((l) => l.startsWith('prunable')) } : null;
  }).filter(Boolean);
  if (!entries.length) return null;
  const others = entries.slice(1).filter((e) => !e.prunable).length;
  if (others < 1) return null;
  return realp(top) === realp(entries[0].path) ? { others } : null;
}

export function effectiveDir(e, g, ctx) {
  let d = e.vdir || ctx.cwd;
  for (const x of g.dirs) d = path.resolve(d, x);
  return d;
}

// ---------------------------------------------------------------- rules
export const REGTOOL = 'node .claude/tools/registry.mjs';
// What only the user can decide, by day. The hooks open no permission window (emit in main.mjs), so a yes in chat is
// followed by the user running the command: in their own terminal, where no hook stands in between. (The docs do not say
// whether a command typed after "! " in Claude Code passes the PreToolUse hooks; read 2026-12-30.) The overnight texts
// say nothing of the chat: nobody is there.
const USERS_CALL = 'Only the user decides that: ask them in chat, and after their yes give them the exact command to run themselves in their own terminal.';
const lower = (t) => t[0].toLowerCase() + t.slice(1);
export const R = {
  addSweep: (what) => `Blocked: "git add ${what}" stages every file in the checkout, including other sessions' unfinished work. Stage exact paths instead: git add <file> <file> && git commit -m "…".`,
  commitAll: 'Blocked: "git commit -a" stages every tracked change, including other sessions\' work. Stage exact paths first: git add <file> <file> && git commit -m "…".',
  unsaved: (t, list, unread, dark) => `${dark ? 'Blocked during an overnight run: ' : ''}"${t.length > 160 ? `${t.slice(0, 160)}…` : t}" ${unread ? 'takes files whose names cannot be read from the command line, so it could commit' : 'would commit'} ${list}: uncommitted already when this session started, so another session's or the user's own unfinished work. Commit only what this session changed, by path (git commit -m "…" -- <file>), and name the rest to the user${dark ? ' in the handover.' : `. If those changes belong in this commit too: ${lower(USERS_CALL)}`}`,
  noVerify: 'Blocked: git hooks must not be skipped (--no-verify, -n, core.hooksPath, HUSKY=0). Fix what the hook reports, then commit again. If the gate itself is broken, tell the user; do not bypass it.',
  stash: 'Blocked: "git stash" is shared by every worktree and has swallowed other sessions\' files. Commit on your own branch (git add <file> && git commit) or work in your own worktree (claude -w <task>).',
  forceMain: 'Blocked: this push rewrites, overwrites or deletes main, which every session builds on. Push your own branch (git push -u origin <branch>) and open a pull request. If main really needs a rewrite, the user runs it themselves.',
  checkout: (n, dark) => `You are in the main checkout and ${n} other worktree(s) exist. Switching branches or restoring the whole folder here changes the files under every session using this checkout. Work in your own worktree instead: claude -w <task> (or git worktree add .claude/worktrees/<task> -b <new branch>; for a branch that exists: git worktree add .claude/worktrees/<task> <branch>). To undo your own file: git restore -- <exact path>.${dark ? '' : ` If this checkout itself must change branch: ${lower(USERS_CALL)}`}`,
  discard: (t, n, dark) => `"${t}" throws away uncommitted changes in the main checkout, which ${n} other worktree session(s) share, and they cannot be got back. Undo only your own file: git restore -- <exact path>. Work in your own worktree (claude -w <task>).${dark ? '' : ` To throw all of it away: ${lower(USERS_CALL)}`}`,
  chain: (t, ps) => (ps
    ? `Blocked: "${t}" runs after ";", a newline, "||" or "&", so it still runs when the step before it failed. In PowerShell run it only when the step before succeeded: <previous step>; if ($?) { ${t} }.`
    : `Blocked: "${t}" runs after ";", a newline, "||" or "&", so it still runs when the step before it failed. Join the steps with &&, e.g. <previous step> && ${t}.`),
  offloadedScript: (t, p) => `Blocked during an overnight run: "${t}" runs ${p}, which iCloud has offloaded, so it could not be checked for uploads to a live server (reading it here could wait forever). Download it first: brctl download "${p}" (or open it in Finder), then run the command again.`,
  overnight: (t, why) => `Blocked during an overnight run: "${t}" changes production or main${why ? ` (${why})` : ''}, and the user is not here to approve it. Queue it instead: ${REGTOOL} mint A --title "<exact one-line change, and why it waits for the user>" (OPEN-ASKS, as the overnight skill says), then carry on with other work. A preview is allowed: push your own branch by name (git push -u origin <branch>), or run exactly clockwork.json commands.previewDeploy.`,
  prodAsk: (t, why) => `"${t}" changes production (${why}), which needs the user's go (AGENTS.md hard rule 1). ${USERS_CALL} A preview is allowed: commands.previewDeploy in .claude/clockwork.json, or a push of your own branch. See why a command counts: node .claude/hooks/guard-bash.mjs --explain "<command>". If the user wants sessions to run production commands themselves by day, they set "productionByDay": false in .claude/clockwork.json (overnight they are still refused).`,
  unreadable: (why) => `Blocked during an overnight run: this command could not be read (${why}), so it cannot be cleared of a production change and nobody is here to ask. Write the command out in full, with the program named.`,
  cleanup: (t, dark) => `"${t}" deletes finished worktree folders and stops the dev servers running in them. ${dark ? 'Only the user decides when that happens (AGENTS.md): approve only if the user asked for it in this session. Without --apply it only reports.' : `Run it without --apply (it only reports) and show the user its lines. ${USERS_CALL}`}`,
  stopped: (t) => `Blocked: the overnight stop time has passed (.claude/.state/overnight-stop), so "${t}" does not start. Start no new work: save what you have (git add <file> && git commit), update the registry rows with registry.mjs, and run the handover skill. Reading, \`date\`, git status/log/diff/add/commit/fetch, registry.mjs and the doctor still run.`,
  launchCap: (cap, n, cost = 1) => `Blocked during an overnight run: this night's launch cap of ${cap} agents is used up or this launch would pass it (${n} counted so far${cost > 1 ? `; this workflow starts up to ${cost}, its maxAgents` : ''}; counted by the guard from the plan's "Launch cap:"). Start no new agents or workflows: finish the slice in this session or queue the rest for the user (${REGTOOL} mint A --title "…"), then write the handover.`,
  nightVar: (t) => `Blocked during an overnight run: "${t}" changes or removes OVERNIGHT, which marks the night for Clockwork's rules (registry.mjs refuses a move outside its table overnight). Run the command without it; a move the table refuses is left for the user in the handover.`,
  selfKill: (why) => `Blocked during an overnight run: this command would end ${why}, which the overnight launcher runs to enforce the stop time and keep the machine awake. The night's own helpers are not the night's to stop. If something is wrong with them, queue it for the user: ${REGTOOL} mint A --title "…".`,
  hidden: (why) => `The guard cannot read what this will run: ${why}, which is not written on the command line. So it could not be checked (deploys, pushes, git sweeps, registry writes). Run the command itself, written out in full. A script from the web: download it to a file, read it, then run that file. If it cannot be written out, it is the user's to run: leave them the exact command.`,
  isolate: (why) => `This runs a command through isolate.mjs in a form the guard cannot read (${why}), so the command behind it could not be checked. Write it as: node .claude/tools/isolate.mjs run [--in <folder>] -- <command>, with the folder written out.`,
  worktreeForce: (t, dark) => `"${t}" deletes a worktree folder with its uncommitted work, without any of cleanup.mjs's checks (merged, idle, no live process). ${dark ? 'Only the user decides when a worktree goes (AGENTS.md): approve only if the user asked for it in this session. Otherwise run node .claude/tools/cleanup.mjs (it only reports) and show the user its lines.' : `Run node .claude/tools/cleanup.mjs (it only reports) and show the user its lines. ${USERS_CALL}`}`,
  viaScript: (label, inner) => `${label} runs ${inner}`,
  stoppedLaunch: () => 'Blocked: the overnight stop time has passed (.claude/.state/overnight-stop), so no new agent or workflow starts. Save what you have, update the registry rows, and run the handover skill.',
  guardFile: (f) => `Blocked during an overnight run: "${f}" is one of Clockwork's own guard files or something they depend on (.claude/hooks/, .claude/tools/, a settings file, clockwork.json, .codex/hooks.json). Changing it overnight could switch the guards off with nobody there to notice. Queue the change for the user: ${REGTOOL} mint A --title "<exact change to ${f}, and why>", then carry on with other work.`,
  brokenConfig: (f, why, shape) => `Blocked during an overnight run: ${f} ${shape ? 'holds a wrong value' : 'is not valid JSON'} (${why}), so this project's own production rules cannot be read and no command can be cleared. Overnight nobody can fix it, so every command is blocked. Stop the run; the user fixes the file (one stray comma is enough) and starts the night again.`,
  registry: (f, dark) => `"${f}" is a registry file; registries are written only with registry.mjs, under its lock, so parallel sessions never overwrite each other's rows (AGENTS.md hard rule 3). Use it instead: rows ${REGTOOL} mint/append/status, other lines ${REGTOOL} line <FILE> --section "## …" --text "…" [--replace "<old line>"], a duplicate ${REGTOOL} dedupe <ID>. ${dark ? 'Approve only a hand edit the user asked for.' : 'A hand edit the user wants is theirs to make, in their own editor.'}`,
};

