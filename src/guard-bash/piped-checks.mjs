// guard-bash source: A commit that also happens when the check before it failed, because a pipe hid the result. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import path from 'node:path';
import { INTERP, RUNNERS, runnerScript } from './production-verdict.mjs';
import { cmdText } from './guard-writes.mjs';

// "npm test | tail -5; git commit …" and "npm test | tail -5 && git commit …" commit red tests: a pipe reports only its
// last command. Asked by day, refused overnight. Fine: "set -o pipefail" with a commit that waits for the pipe (joined
// by &&, in the "then" of an if, after "|| exit" or a look at $?, or under set -e), PIPESTATUS (PowerShell:
// LASTEXITCODE) read on the line, and a pipe that ends in grep -q, which is itself the test. Not read: a check without
// a pipe ("npm test; git commit": its result is in plain view), one written to a file, and a check named for nothing
// ("node run.mjs") unless it is clockwork.json commands.test, lint or build.
// Asked though it is fine: a check inside a function called with &&, a commit in the "else" of the if that holds the
// check, a "case" inside "( … )", and a line of over 200 commands. Not asked though it commits: a test of $? that only
// prints, and a pipe in "$( … )", behind "!" or before "&" under set -e. The test compares random scripts with real bash.
const CHECK_WORD = /(?:^|[-_.:])(?:tests?|checks?|lint|typecheck|tsc|build|verify|validate|spec|e2e)(?:[-_.:]|$)/i;
const CHECK_TOOLS = new Set(['jest', 'vitest', 'mocha', 'ava', 'tap', 'playwright', 'cypress', 'tsc', 'vue-tsc', 'svelte-check', 'eslint', 'oxlint', 'stylelint', 'biome', 'pytest', 'unittest', 'tox', 'nox',
  'ruff', 'mypy', 'pyright', 'flake8', 'pylint', 'phpunit', 'phpstan', 'rspec', 'rubocop', 'shellcheck', 'golangci-lint', 'ctest', 'xcodebuild']);
const BUILD_TOOLS = new Set(['make', 'gmake', 'just', 'task', 'cargo', 'go', 'gradle', 'gradlew', 'mvn', 'mvnw', 'dotnet', 'swift', 'rake', 'rails', 'composer', 'turbo', 'nx', 'next', 'vite', 'astro', 'ng', 'mix', 'sbt', 'flutter', 'dart', 'deno']);
const TAKES_A_WORD = /^(manage\.py|artisan|isolate\.mjs)$/; // python manage.py test, php artisan test, isolate.mjs check
// What such a tool does without checking anything: it shows, lists, sets up or adds something.
const SHOWS = /^(--version|--help|-h|--list|--listTests|-list|-version|-showBuildSettings|--init|--showConfig|--print-config|--clearCache|--dry-run)$/;
const SETS_UP = /^(install|init|list|add|get|remove|new|generate|g|create|update|codegen|show-report|open|help|version)$/;
const TEXT_CODE = /^(-[a-z]*[epc]|--eval|--print)$/; // node -p "…scripts.build": code, not a file
function isCheck(e, ctx) {
  if (!e.prog || e.args.some((a) => SHOWS.test(a))) return false;
  if (/^(vue-)?tsc$|^eslint$/.test(e.prog) && e.args.includes('-v')) return false;
  const text = cmdText(e, null), named = e.args.filter((a) => !a.startsWith('-')), pos = named.filter((a) => a !== 'clean'), has = (re) => e.args.some((a) => re.test(a));
  if ((ctx.checkTexts ? ctx.checkTexts() : []).some((t) => t && (text === t || text.startsWith(`${t} `)))) return true;
  if (named.length && !pos.length) return false; // make clean; "clean test" is judged as "test"
  if (e.prog === 'prettier' || (pos[0] === 'format' && CHECK_TOOLS.has(e.prog))) return has(/^(--check|-c|--list-different|-l|--diff)$/) || (e.prog === 'biome' && !e.args.includes('--write') && !e.args.includes('--fix'));
  if ((CHECK_TOOLS.has(e.prog) || BUILD_TOOLS.has(e.prog)) && SETS_UP.test(pos[0] || '')) return /^mvnw?$/.test(e.prog) && pos[0] === 'install'; // which runs the tests
  if (CHECK_TOOLS.has(e.prog)) return true;
  if (RUNNERS.has(e.prog)) return (['bun', 'yarn'].includes(e.prog) && /^(test|build|check|lint)$/.test(pos[0] || '')) || CHECK_WORD.test(runnerScript(e) || '');
  if (BUILD_TOOLS.has(e.prog)) return (/make$/.test(e.prog) && !pos.length && !has(/^-n$/)) || pos.slice(0, 2).some((w) => CHECK_WORD.test(w) || /^(clippy|vet)$/.test(w));
  if (INTERP.has(e.prog.replace(/[\d.]+$/, ''))) {
    const file = path.basename(pos[0] || '');
    if (e.args.includes('--test')) return true;
    if (file === 'verify-plan.mjs' || TEXT_CODE.test(e.args[e.args.indexOf(pos[0]) - 1] || '')) return false; // the kit's own planner; code as text
    return TAKES_A_WORD.test(file) ? CHECK_WORD.test(pos[1] || '') : CHECK_WORD.test(file);
  }
  return /[\\/]/.test(e.raw || '') && CHECK_WORD.test(path.basename(e.raw)); // ./scripts/test.sh
}
// "set -o pipefail" ("-") or "set +o pipefail" ("+"), the same for errexit and its letter e, and zsh's setopt.
const turns = (e, sign, name) => (e.prog === 'set' && e.args.some((a, i) => (a === name && new RegExp(`^\\${sign}[A-Za-z]*o$`).test(e.args[i - 1] || '')) || (name === 'errexit' && new RegExp(`^\\${sign}[A-Za-z]*e[A-Za-z]*$`).test(a))))
  || (e.prog === (sign === '-' ? 'setopt' : 'unsetopt') && e.args.some((a) => a.toLowerCase().replace(/_/g, '') === name));
const ownShell = (g) => !!(g.bracket || g.fresh); // what is set in it, and its exit, end with it
// Is the option on where res[j] runs, in the shell that the groups of "within" lead to?
function optionOn(res, j, within, name) {
  const F = within.findLast((g) => g.fresh);
  let on = !!F?.fresh[name === 'errexit' ? 'e' : name];
  for (const e of res.slice(0, j)) {
    const groups = e.groups || [];
    if ((F && !groups.includes(F)) || groups.some((g) => ownShell(g) && !within.includes(g))) continue;
    if (turns(e, '-', name)) on = true; else if (turns(e, '+', name)) on = false;
  }
  return on;
}
const EXITS = new Set(['exit', 'return']), LOOPS = new Set(['for', 'while', 'until', 'select']);
// Do these commands leave the shell they stand in, d groups deep? An exit inside "( … )" only ends the brackets.
const leaves = (list, d) => list.some((e) => EXITS.has(e.prog) && !(e.groups || []).slice(d).some(ownShell));
// The operator after the item that res[i] belongs to, d groups deep.
function opAfter(res, i, d) {
  const own = res[i].groups?.[d] || res[i], G = d ? res[i].groups[d - 1] : null;
  for (const e of res.slice(i + 1)) { if (G && e.groups?.[d - 1] !== G) return null; const item = e.groups?.[d] || e; if (item !== own) return item.sep; }
  return null;
}
const JOINS = new Set(['&&', '||']);
// Does res[i] act on the value "$?" or "$name": a test joined by && or ||, one in the condition of an if, an exit?
function acts(res, i, name) {
  const e = res[i], d = e.groups?.length || 0, bare = name.slice(1);
  const sums = (e.unreadable || '').includes(name) || (e.prog === bare && (!e.args.length || /^[=!]=$/.test(e.args[0]))); // (( $? == 0 )), (( rc == 0 ))
  if (!sums && !(/^(\[\[?|test|exit|return|case)$/.test(e.prog) && e.args.some((a) => a.includes(name) || (name !== '$?' && a.includes('${…}'))))) return false;
  return EXITS.has(e.prog) || e.prog === 'case' || !!e.conds?.length || JOINS.has(opAfter(res, i, sums ? Math.max(0, d - 2) : d));
}
// Does -e end the shell when the pipe fails, d groups deep? Not when a group around it is followed by && or ||.
function endsShell(res, j, d) {
  const from = res[j].groups || [], fresh = from.slice(0, d).findLastIndex((g) => g.fresh);
  for (let l = d - 1; l > fresh; l--) if (JOINS.has(opAfter(res, j, l))) return false;
  return !res[j].conds?.some((g) => from.indexOf(g) > fresh && from.indexOf(g) < d) && optionOn(res, j, from.slice(0, d), 'errexit');
}
// Does the commit res[k] wait for the result of the pipe that res[j] stands in, when that pipe reports a failure? Read
// from the pipe outwards, one group at a time: inside a group that ends before the commit, everything after the pipe
// must be joined by && for the group to report the failure too.
function waits(res, j, k) {
  const from = res[j].groups || [], to = res[k].groups || [];
  let shared = 0;
  while (shared < from.length && from[shared] === to[shared]) shared++;
  for (let d = from.length; d >= shared; d--) {
    const G = from[d - 1], inCond = G && res[j].conds?.includes(G), seen = new Set([from[d]]);
    let joined = false, on = true;
    for (let i = j + 1; i <= k; i++) {
      const e = res[i], groups = e.groups || [];
      if (G && groups[d - 1] !== G) break; // the group has ended
      const item = groups[d] || e;
      if (seen.has(item)) continue;
      seen.add(item);
      const inside = (g) => res.slice(i, k).filter((x) => x === g || x.groups?.includes(g));
      if (inCond && !e.conds?.includes(G)) { // the "then" of its if: the commit is in it, or it leaves
        if (d === shared || (G.word === 'until' && !inside(G).some((x) => x.prog === 'break'))) return true;
        if (!leaves(inside(G), d)) return false;
      } else {
        if (item.sep === '|') continue;
        const kept = e.saved && e.saved.groups.length === d && (!G || e.saved.groups[d - 1] === G) ? `$${e.saved.name}` : null;
        if (kept ? res.slice(i, k).some((x, n) => acts(res, i + n, kept)) : acts(res, i, '$?')) { if (d === shared) return true; continue; }
        if (item.sep === '&&') { joined = true; continue; }
        const quits = item.sep === '||' ? leaves(inside(item), d) : !joined && endsShell(res, j, d);
        if (!quits && item.sep === '||' && inside(item).some((x) => EXITS.has(x.prog))) continue; // || (…; exit 1): still a failure
        if (!quits) return false;
      }
      on = false; break;
    }
    // The end of a loop reports its last round only, so a failure in an earlier one has to end the shell.
    if (on && d > shared && !inCond && LOOPS.has(G.word)) { if (joined || !endsShell(res, j, d)) return false; on = false; }
    if (on) continue;
    const sub = from.slice(shared, d).findLastIndex(ownShell); // what is left is the nearest shell of its own
    if (sub < 0) return true;
    d = shared + sub + 1;
  }
  return true;
}
// The check whose failure would not stop the commit res[k], as text, or null.
export function maskedCheck(res, k, command, ctx) {
  if (/pipestatus|lastexitcode/i.test(command)) return null;
  for (let j = 0; j < k; j++) {
    if (!res[j].piped || !isCheck(res[j], ctx)) continue;
    if (res.length > 200) return cmdText(res[j], null); // too long a line to be read this closely in time
    let end = j + 1; // the first command after the pipe
    while (end < k && (res[end].sep === '|' || res[end - 1].piped)) end++;
    const last = res[end - 1];
    if (/^(e|f|z)?grep$|^rg$/.test(last.prog) && last.args.some((a) => /^-[A-Za-z]*q|^--quiet$/.test(a))) continue;
    if (optionOn(res, j, res[j].groups || [], 'pipefail') && waits(res, j, k)) continue;
    return cmdText(res[j], null);
  }
  return null;
}
