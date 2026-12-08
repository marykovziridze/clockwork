// onboard source: Live sessions, stack and git facts, installed versions, quotes, allow rules and the estimate. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { syncedRoots, syncedRootOf as syncedRootOfShared, claudeSpawn, shellArgs } from './platform.mjs';
import { DOC_TEXT, MANIFEST, WORKDIR, cut, exists, git, readText, real, redact, refuse, within } from './common.mjs';
import { q } from './migrate.mjs';
import { out } from './cli.mjs';

// ── live sessions + sync ─────────────────────────────────────────────────────
export function liveSessions(project) {
  const { bin, shell } = claudeSpawn();
  const args = ['agents', '--json', '--cwd', project];
  const r = spawnSync(bin, shell ? shellArgs(args) : args, { encoding: 'utf8', timeout: 15000, shell });
  if (r.error || r.status !== 0) return { checked: false, sessions: [], error: r.error ? (r.error.code === 'ETIMEDOUT' ? 'timed out after 15 s' : r.error.message) : `exit ${r.status}: ${cut(r.stderr || r.stdout, 200)}` };
  let list;
  try { list = JSON.parse(r.stdout); } catch { return { checked: false, sessions: [], error: `not JSON: ${cut(r.stdout, 120)}` }; }
  if (!Array.isArray(list)) return { checked: false, sessions: [], error: 'not a JSON array' };
  const self = process.env.CLAUDE_CODE_SESSION_ID, selfPid = process.env.CLAUDE_PID;
  const sessions = list.filter((s) => !(self && s.sessionId === self) && !(selfPid && String(s.pid) === String(selfPid)))
    .map((s) => ({ name: s.name || '', sessionId: s.sessionId || '', pid: s.pid, cwd: s.cwd || '', kind: s.kind || '', status: s.status || '' }));
  return { checked: true, sessions, error: null };
}
export const syncedRootOf = (p) => syncedRootOfShared(p, { roots: syncedRoots() }); // the same roots as install.mjs (platform.mjs)

// ── discover ─────────────────────────────────────────────────────────────────
export function stackOf(dir) {
  const has = (f) => exists(path.join(dir, f));
  const why = [];
  let pkg = null; try { pkg = JSON.parse(readText(path.join(dir, 'package.json'))); } catch { /* none or unreadable */ }
  const deps = pkg ? { ...pkg.dependencies, ...pkg.devDependencies } : {};
  if (deps.next) return { stack: 'nextjs', detail: `next ${deps.next}`, why: 'package.json lists next' };
  const themeHeader = () => { try { return /Theme Name:/i.test(readText(path.join(dir, 'style.css')).slice(0, 2000)); } catch { return false; } };
  if (has('wp-config.php') || has('wp-content') || (has('style.css') && themeHeader()) || (has('theme.json') && has('functions.php')))
    return { stack: 'wordpress', detail: has('wp-content') || has('wp-config.php') ? 'WordPress install' : 'WordPress theme', why: 'wp-config.php / wp-content / theme style.css header / theme.json + functions.php' };
  if (has('app/etc/env.php') || has('bin/magento')) return { stack: 'other', detail: 'magento', why: 'app/etc/env.php or bin/magento' };
  if (has('composer.json')) why.push('composer.json');
  if (['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile'].some(has)) return { stack: 'python', detail: 'python', why: 'python project file' };
  for (const [d, label] of [['astro', 'astro'], ['@sveltejs/kit', 'sveltekit'], ['nuxt', 'nuxt'], ['vite', 'vite'], ['react', 'react'], ['express', 'express']]) if (deps[d]) return { stack: 'other', detail: label, why: `package.json lists ${d}` };
  if (pkg) return { stack: 'other', detail: 'node', why: 'package.json without a known framework' };
  if (why.length) return { stack: 'other', detail: 'php', why: why.join(', ') };
  return null;
}
export function gitFacts(abs, rel) {
  const f = { dir: rel || '.', notChecked: [] };
  const top = git(abs, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel']);
  if (!top.ok) { f.isRepo = false; f.notChecked.push(`git in ${rel || '.'}: ${top.err || 'not a repository'}`); return f; }
  const [gitDir, common, toplevel] = top.out.split('\n');
  f.isRepo = true; f.linkedWorktree = real(gitDir) !== real(common); if (f.linkedWorktree) f.mainGitDir = common;
  f.toplevel = toplevel;
  const run = (label, args, fn) => { const r = git(abs, args); if (r.ok) fn(r.out); else f.notChecked.push(`${label}: ${r.err || `exit ${r.code}`}`); };
  run('remotes', ['remote', '-v'], (o) => { const m = new Map(); for (const l of o.split('\n').filter(Boolean)) { const [n, u] = l.split(/\s+/); m.set(n, redact(u)); } f.remotes = [...m].map(([name, url]) => ({ name, url })); });
  run('current branch', ['branch', '--show-current'], (o) => { f.branch = o || '(detached HEAD)'; });
  run('branches', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], (o) => { const b = o.split('\n').filter(Boolean); f.branchCount = b.length; f.otherBranches = b.filter((x) => x !== f.branch).slice(0, 40); });
  run('worktrees', ['worktree', 'list', '--porcelain'], (o) => { const w = []; let cur = null; for (const l of o.split('\n')) { if (l.startsWith('worktree ')) { cur = { path: l.slice(9) }; w.push(cur); } else if (cur && l.startsWith('branch ')) cur.branch = l.slice(7).replace(/^refs\/heads\//, ''); } f.worktrees = w; });
  run('uncommitted files', ['status', '--porcelain'], (o) => { const d = o.split('\n').filter(Boolean); f.dirtyCount = d.length; f.dirty = d.slice(0, 25); });
  run('commit count', ['rev-list', '--count', 'HEAD'], (o) => { f.commits = Number(o); });
  run('last commit', ['log', '-1', '--format=%cI %h %s'], (o) => { f.lastCommit = cut(o, 120); });
  const ig = git(abs, ['check-ignore', '-q', '--no-index', '.claude/clockwork-probe']);
  if (ig.code === 0) f.claudeIgnored = true; else if (ig.code === 1) f.claudeIgnored = false; else f.notChecked.push(`.claude/ ignore check: ${ig.err || 'failed'}`);
  if (f.claudeIgnored) f.claudeIgnoredNote = '.claude/ is ignored by git here — keep it that way (CONTRACT-ONBOARD §1.5); worktrees then need .worktreeinclude to carry .claude/rules/** and the registry path printed at session start';
  return f;
}
export function gitRefCopies(absGitDir) {
  const out = [], isCopy = (n) => / \d+(\.[^.]+)?$/.test(n);
  try { for (const n of fs.readdirSync(absGitDir)) if (isCopy(n)) out.push(n); } catch { /* unreadable */ }
  const stack = [path.join(absGitDir, 'refs')];
  while (stack.length) {
    const d = stack.pop(); let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) { if (e.isDirectory()) stack.push(path.join(d, e.name)); if (isCopy(e.name)) out.push(path.relative(absGitDir, path.join(d, e.name))); }
  }
  return out;
}

// Semver order of two versions, by their first three numbers ("2.10.0" > "2.9.1"): -1, 0 or 1; null when either is
// not a version (verify-g2 N4: "behind" was "different", so an older kit offered to roll a newer project back).
export const cmpVersions = (a, b) => {
  const parse = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? '').trim()); return m ? m.slice(1).map(Number) : null; };
  const x = parse(a), y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};
// The Clockwork version a project runs (its install record, else clockwork.json) and the version of this kit, so a
// re-run of onboarding on an installed project can say the project is behind and offer the upgrade (E-2, F-4), or that
// it is ahead of this kit, which then must not install anything there.
export function installedVersions(root) {
  const j = (rel) => { try { return JSON.parse(readText(path.join(root, rel))); } catch { return null; } };
  let kitVersion = null;
  try { kitVersion = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'VERSION'), 'utf8').trim() || null; } catch { /* no VERSION beside the kit */ }
  const installedVersion = j('.claude/.clockwork-manifest.json')?.version || j('.claude/clockwork.json')?.clockworkVersion || null;
  // projectMode (cross-check F-17): an installed project's mode, so a sweep run uses it instead of asking again.
  const cfg = j('.claude/clockwork.json');
  const projectMode = cfg ? (cfg.mode === 'solo' ? 'solo' : 'client') : null;
  const c = cmpVersions(installedVersion, kitVersion);
  return { installedVersion, kitVersion, behind: c === -1, ahead: c === 1, projectMode };
}
// ── quotes: the sweep's quote check, in code (cross-check F-15: one agent per unit did a text match) ──
// items.json = [{ id, path, textPath?, from?, to?, quote }]: textPath (or path) relative to the staging copy, lines
// from..to (the whole file without them). A quote counts when it is in those lines after whitespace, quote-mark and
// dash normalisation and is at least 8 characters long; `exact` is the source text it matched, so the row cites the
// source's own words. A PDF cannot be read here: it is listed as not checkable.
const normQ = (t) => String(t || '').normalize('NFC').replace(/[\u200B-\u200D\u2060]/g, '').replace(/[‘’‚‛]/g, "'").replace(/[“”„‟]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/\s+/gu, ' ').trim();
export function quotes(stagingArg, items) {
  const st = real(path.resolve(stagingArg));
  if (!Array.isArray(items)) refuse('items.json must be a JSON array of { id, path, textPath?, from?, to?, quote }');
  const found = [], notFound = [], notCheckable = [];
  const cache = new Map();
  for (const it of items) {
    const rel = it.textPath || it.path;
    const abs = path.resolve(st, String(rel || ''));
    if (!rel || !within(abs, st)) { notFound.push({ id: it.id, why: `source path outside the staging copy: ${rel}` }); continue; }
    if (/\.pdf$/i.test(abs)) { notCheckable.push({ id: it.id, why: 'PDF: not readable as text here' }); continue; }
    let lines = cache.get(abs);
    if (!lines) { try { lines = readText(abs).split('\n'); } catch (e) { notFound.push({ id: it.id, why: `source not readable: ${e.code || e.message}` }); continue; } cache.set(abs, lines); }
    const from = Math.max(1, Number(it.from) || 1), to = Math.min(lines.length, Number(it.to) || lines.length);
    const text = lines.slice(from - 1, to).join('\n'), q = normQ(it.quote);
    if (q.length < 8) { notFound.push({ id: it.id, why: 'quote missing or shorter than 8 characters' }); continue; }
    if (!normQ(text).includes(q)) { notFound.push({ id: it.id, why: `quote not found in ${rel} lines ${from}-${to}` }); continue; }
    found.push({ id: it.id, exact: it.quote });
  }
  return { checked: items.length, found, notFound, notCheckable };
}

// ── allow: the permission rules one onboarding run needs ─────────────────────
// In the default permission mode every agent action the rules do not allow asks the user, and a run waits at each
// prompt (https://code.claude.com/docs/en/workflows: "To avoid prompts on a long run, add the tools the agents need
// to your allow rules before starting"; rule syntax: https://code.claude.com/docs/en/permissions, read 2026-11-17).
// These allow only edits inside this staging copy and the kit commands the workflow runs on it: never `apply`,
// `stage`, `clean` or `rebase`, and nothing in the real project.
const permPath = (abs) => { const x = abs.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (m, d) => `/${d.toLowerCase()}`); return `/${x.startsWith('/') ? x : `/${x}`}`; };
export function allowRules(stagingArg) {
  const st = real(path.resolve(stagingArg));
  if (!exists(path.join(st, MANIFEST))) refuse(`${st} has no ${MANIFEST}; not a staging copy made by "onboard.mjs stage"`);
  const kit = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const ob = `node "${path.join(kit, 'onboard', 'onboard.mjs')}"`;
  const rules = [
    [`Edit(${permPath(st)}/**)`, 'create and edit files inside this staging copy only'],
    [`Bash(${ob} census "${st}" --out "${path.join(st, WORKDIR, 'census-after.json')}")`, 'the after-count, written only to that file'],
    [`Bash(${ob} compare *)`, 'compare two counts (reads only)'],
    ...['migrate', 'sources', 'quotes', 'coverage'].map((c) => [`Bash(${ob} ${c} "${st}" *)`, `onboarding's ${c} step on this staging copy`]),
    [`Bash(node "${path.join(kit, 'install.mjs')}" "${st}" *)`, 'the installer, on this staging copy only'],
    [`Bash(node "${path.join(st, '.claude', 'hooks', 'clockwork-doctor.mjs')}" *)`, "the staging copy's doctor report"],
    [`Bash(node "${path.join(st, '.claude', 'tools', 'registry.mjs')}" --root "${st}" *)`, 'registry rows in the staging copy, one at a time'],
    ['Bash(pandoc * -t plain *)', 'read .docx/.rtf/.odt as text with pandoc, where it is installed'],
    ...(process.platform === 'darwin' ? [['Bash(textutil -convert txt -stdout *)', 'read .docx/.pages/.rtf as text (macOS)']] : []),
  ];
  return { staging: st, rules: rules.map(([rule, why]) => ({ rule, why })) };
}

// ── estimate: what the onboarding workflow will start, before it starts ─────
// Mirrors onboard/workflows/onboard.js: fixed stages, then per sweep unit (≤ 400 lines) an extractor (quotes are
// checked in code by `quotes`, a PDF unit gets a quote-check agent), 1 in 5 units sampled again, a merge and a
// dispatch per 20 sources. Mechanical stages run on sonnet, judgement
// stages on the session's model; agentModel moves every one to that alias. The upper bound adds the re-extraction the
// sample check may start (every unit once more); the workflow never starts more than the number passed as maxAgents,
// and never more than ONBOARD_HARD_MAX (the runtime allows 1,000 per run: https://code.claude.com/docs/en/workflows
// "Behavior and limits", read 2026-11-17).
export const ONBOARD_HARD_MAX = 600;
const SWEPT_KINDS = new Set(['meeting', 'pm', 'docs', 'notes', 'other-doc']);
const TOKENS = { sonnet: 50_000, other: 150_000 }; // assumption per agent, not measured
export const PIN_COST = 'A pin moves every agent to that model. Per token at API list prices fable costs 2x opus, opus 2x sonnet, and haiku a twentieth of sonnet (https://platform.claude.com/docs/en/about-claude/pricing, read 2026-11-17); on a subscription the same ratio comes out of your usage limits.';
export function estimate(d, { only = null, agentModel = null } = {}) {
  const pre = only ? only.replace(/\/+$/, '') + '/' : null;
  const docs = (d.docs || []).filter((x) => SWEPT_KINDS.has(x.kind) && !x.offloaded && (!pre || x.path.startsWith(pre)));
  const units = docs.reduce((n, x) => n + (DOC_TEXT.has(path.posix.extname(x.path).toLowerCase()) ? Math.max(1, x.lines !== undefined ? Math.ceil(x.lines / 400) : Math.ceil(x.bytes / 16_000)) : Math.max(1, Math.ceil(x.bytes / 200_000))), 0);
  const pdfUnits = docs.filter((x) => /\.pdf$/i.test(x.path)).reduce((n, x) => n + Math.max(1, Math.ceil(x.bytes / 200_000)), 0);
  const unitCap = Math.min(units, 300);
  const batches = Math.ceil(docs.length / 20);
  const sweep = d.mode === 'sweep';
  const sonnet = 1 + 6 + 1 + (sweep ? 0 : 2) + 1 + 1 + 2 + 1 + unitCap + Math.min(pdfUnits, unitCap) + Math.ceil(unitCap / 5) + batches;
  const other = 1 + (sweep ? 0 : 3 + 2 + 1) + 1 + 1 + 1 + batches;
  const about = sonnet + other;
  const max = Math.min(ONBOARD_HARD_MAX, about + unitCap + Math.min(pdfUnits, unitCap) + 2);
  const who = agentModel ? `all on ${agentModel} (your pin)` : `${sonnet} on sonnet, ${other} on the session's model`;
  const tokens = agentModel ? about * TOKENS.other : sonnet * TOKENS.sonnet + other * TOKENS.other;
  return { docs: docs.length, units, unitsSwept: unitCap, about, sonnet, other, max, tokens,
    line: `PLAN about ${about} agents: ${who} · at most ${max} (the run never starts more) · about ${(tokens / 1e6).toFixed(1)}M tokens (assumption: ~50k per sonnet agent, ~150k per other agent; not measured) · ${docs.length} document(s) to sweep, about ${units} piece(s)${units > unitCap ? `, of which ${unitCap} fit one run` : ''}` };
}

