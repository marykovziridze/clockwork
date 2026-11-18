#!/usr/bin/env node
// Clockwork installer — seeds or upgrades a project from templates/ (CONTRACT §1, §3, §4).
// Usage: node install.mjs <projectDir> [--stack nextjs|wordpress|python|other] [--project "Name"]
//        [--registry-dir <rel>] [--site-dir <rel>] [--mode client|solo] [--agent-model opus|sonnet|haiku|fable]
//        [--apply] [--adopt] [--allow-synced] [--force-managed] [--codex] [--worktree-env] [--allow-downgrade]
//        node install.mjs --global-skill [--apply]   (installs /clockwork-onboard for every project on this Mac)
//        node install.mjs <projectDir> --remove [--include-data] [--yes]   (takes Clockwork out of a project)
// Default is a DRY RUN: prints the plan, writes nothing. Exit 0 ok · 1 refused / conflicts left · 2 crashed.
// Env (tests): CLOCKWORK_TEMPLATES = templates dir; CLOCKWORK_SYNCED_ROOTS = synced roots (path.delimiter-separated; replaces the defaults).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const STACKS = ['nextjs', 'wordpress', 'python', 'other'];
const MODES = ['client', 'solo'];
const AGENT_MODELS = ['opus', 'sonnet', 'haiku', 'fable'];
// Solo mode (decision D17): a project with no client. templates/solo/ holds the files that replace their client
// version (same path below templates/) plus solo-only files (registries/DECISIONS.md); these are never installed solo.
const SOLO_SKIP = new Set(['registries/CLIENT.md', 'registries/MEETING-LOG.md', 'registries/APPROVAL-QUEUE.md', 'claude/skills/pre-send/SKILL.md']);
const GITIGNORE = ['.claude/.state/', '.claude/worktrees/', '.claude/.clockwork-backups/', 'PM/.scratch/'];
// --worktree-env (kept as "worktreeEnv": true in clockwork.json): the only way env files reach .worktreeinclude, which
// copies them into every worktree Claude Code makes, subagent and overnight ones included (decision D13, cross-check
// B-4, E-10, F-14). .env.local is the local-development file; .env.production and the rest stay out even then.
const WORKTREE_ENV = ['.env', '.env.local'];
const LEGACY_ENV = ['.env', '.env.*']; // what kits up to 2.5.0 put in every project's .worktreeinclude
const MANIFEST = '.claude/.clockwork-manifest.json';
// The lines a kit wrote before the manifest recorded them (2.5.0 and earlier): today's template lines, and for
// .worktreeinclude the two env lines those kits added (verify-g2 N2). Used by --remove and to seed the record on upgrade.
const tplLinesOf = (TPL, rel) => { try { return fs.readFileSync(path.join(TPL, rel), 'utf8').split(/\r?\n/).filter((l) => l.trim()); } catch { return []; } };
const legacyLines = (TPL) => ({ '.gitignore': ['# Clockwork', ...GITIGNORE], '.worktreeinclude': [...tplLinesOf(TPL, 'worktreeinclude'), ...LEGACY_ENV], '.gitattributes': tplLinesOf(TPL, 'gitattributes') });
// Kit files an earlier kit wrote and this one no longer ships. An upgrade removes each one the manifest says the kit
// wrote and nobody changed. An edited one: 'move' = backed up first, then removed (it must go: a project skill named
// verify is run by Claude Code before every commit, https://code.claude.com/docs/en/skills "Run your checks before
// each commit", read 2026-11-17); 'keep' = left in place and named. A file the manifest does not list is never touched.
// Permission rules an earlier kit build added and this one does not ship. An upgrade removes each one the manifest
// says the kit added (the user's own rules with the same text stay). The Read(.env) denies were on the branch only:
// they blocked the user's own reads and edits of env files and overrode their hooks (verify-g3 N6); the extractor's
// protection is its own tool list.
const RETIRED_PERMS = { '.claude/settings.json': { deny: ['Read(.env)', 'Read(.env.*)', 'Read(!.env.example)', 'Read(!.env.sample)', 'Read(!.env.template)'] } };
const RETIRED = {
  '.claude/skills/verify/SKILL.md': { why: 'renamed to .claude/skills/verify-task/ (Claude Code runs a project skill named verify before every commit)', edited: 'move' },
  '.claude/skills/verify/craft-audit.md': { why: 'moved to .claude/skills/verify-task/', edited: 'move' },
  '.claude/agents/checker.md': { why: 'removed: no skill, workflow or step ever started it (decision D5, agents by role)', edited: 'keep' },
};
const USAGE = 'Usage: node install.mjs <projectDir> [--stack nextjs|wordpress|python|other] [--project "Name"] [--registry-dir <rel>] [--site-dir <rel>] [--mode client|solo] [--agent-model opus|sonnet|haiku|fable] [--apply] [--adopt] [--allow-synced] [--force-managed] [--codex] [--worktree-env] [--allow-downgrade]  ·  node install.mjs <projectDir> --remove [--include-data] [--yes]  ·  node install.mjs --global-skill [--apply]';
const REG_NAMES = ['TASKS.md', 'CLIENT.md', 'MEETING-LOG.md'];
const RECORD_FILE = /^(tasks|client|client-requests|facts|meeting-log|open-asks|approval-queue|decisions)\.md$/i;

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
// The hash a manifest records and compares: a text file's with CRLF read as LF, so the same file checked out with
// Windows line endings is not "edited locally" (cross-check E-6). A file with a NUL byte is binary and hashed as is.
const textHash = (buf) => (buf.subarray(0, 8000).includes(0) ? sha(buf) : sha(Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'))));
// Does the file still match the hash the manifest recorded? 2.5.0 and earlier recorded the raw bytes' hash, and a
// kit cloned with CRLF (Git for Windows) wrote CRLF files, so a recorded hash may be the file's LF form, its raw
// bytes, or its CRLF form (the file converted to LF since). verify-g2 N3.
const crlfHash = (buf) => sha(Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n')));
const recMatches = (buf, rec) => !!rec && (rec === textHash(buf) || rec === sha(buf) || (!buf.subarray(0, 8000).includes(0) && rec === crlfHash(buf)));
// Semver order by the first three numbers: -1, 0, 1, or null when either is not a version (same as onboard.mjs
// cmpVersions, verify-g2 N4).
const cmpVersions = (a, b) => {
  const parse = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? '').trim()); return m ? m.slice(1).map(Number) : null; };
  const x = parse(a), y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};
const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const fail = (msg, code = 1) => { console.log(`ERR ${msg}`); process.exit(code); };

function parseArgs(argv) {
  const o = { allowDowngrade: false, apply: false, adopt: false, allowSynced: false, forceManaged: false, globalSkill: false, codex: false, worktreeEnv: false, remove: false, yes: false, includeData: false, dir: null, stack: null, project: null, registryDir: null, siteDir: null, mode: null, agentModel: null };
  const flags = { '--apply': 'apply', '--adopt': 'adopt', '--allow-synced': 'allowSynced', '--force-managed': 'forceManaged', '--global-skill': 'globalSkill', '--codex': 'codex', '--worktree-env': 'worktreeEnv', '--remove': 'remove', '--yes': 'yes', '--include-data': 'includeData', '--allow-downgrade': 'allowDowngrade' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (flags[a]) o[flags[a]] = true;
    else if (['--stack', '--project', '--registry-dir', '--site-dir', '--mode', '--agent-model'].includes(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) fail(`${a} needs a value. ${USAGE}`);
      o[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
    } else if (a === '-h' || a === '--help') { console.log(USAGE); process.exit(0); }
    else if (a.startsWith('-')) fail(`unknown option ${a}. ${USAGE}`);
    else if (o.dir) fail(`only one project directory allowed. ${USAGE}`);
    else o.dir = a;
  }
  if (o.globalSkill) {
    const extra = o.dir ? `a project directory (${o.dir})` : ['allowDowngrade', 'adopt', 'allowSynced', 'forceManaged', 'codex', 'worktreeEnv', 'remove', 'yes', 'includeData', 'stack', 'project', 'registryDir', 'siteDir', 'mode', 'agentModel'].filter((k) => o[k]).map((k) => `--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`).join(', ');
    if (extra) fail(`--global-skill takes only --apply, not ${extra}. ${USAGE}`);
    return o;
  }
  if (!o.dir) fail(`no project directory given. ${USAGE}`);
  if (o.remove) {
    const extra = ['allowDowngrade', 'apply', 'adopt', 'allowSynced', 'forceManaged', 'codex', 'worktreeEnv', 'stack', 'project', 'registryDir', 'siteDir', 'mode', 'agentModel'].filter((k) => o[k]).map((k) => `--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    if (extra.length) fail(`--remove takes only --include-data and --yes, not ${extra.join(', ')} (--yes, not --apply, carries out a removal). ${USAGE}`);
    return o;
  }
  if (o.yes || o.includeData) fail(`--yes and --include-data belong to --remove. ${USAGE}`);
  if (o.stack && !STACKS.includes(o.stack)) fail(`--stack must be one of ${STACKS.join('|')}`);
  if (o.mode && !MODES.includes(o.mode)) fail(`--mode must be one of ${MODES.join('|')}`);
  if (o.agentModel && !AGENT_MODELS.includes(o.agentModel)) fail(`--agent-model must be one of ${AGENT_MODELS.join('|')} (an alias, never a dated ID)`);
  return o;
}

// Synced folders: iCloud Drive, CloudStorage (OneDrive, Dropbox, Google Drive), and Desktop/Documents when
// iCloud "Desktop & Documents" sync is on (its Desktop/Documents folders exist under com~apple~CloudDocs).
function syncedRoots() {
  const env = process.env.CLOCKWORK_SYNCED_ROOTS;
  if (env !== undefined) return env.split(path.delimiter).filter(Boolean);
  const h = os.homedir();
  const docs = path.join(h, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
  const roots = [path.join(h, 'Library', 'Mobile Documents'), path.join(h, 'Library', 'CloudStorage')];
  if (exists(path.join(docs, 'Desktop')) || exists(path.join(docs, 'Documents'))) roots.push(path.join(h, 'Desktop'), path.join(h, 'Documents'));
  return roots;
}
function syncedRootOf(real) {
  const norm = (p) => (process.platform === 'darwin' ? p.toLowerCase() : p);
  for (const r of syncedRoots()) {
    let rr = path.resolve(r);
    try { rr = fs.realpathSync(rr); } catch { /* root missing: compare as written */ }
    if (norm(real) === norm(rr) || norm(real).startsWith(norm(rr + path.sep))) return r;
  }
  return null;
}

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out.sort();
}
// "TASKS 2.md" next to "TASKS.md" = an iCloud conflict copy.
const dupOf = (name) => { const m = /^(.+) \d+(\.[^.]+)?$/.exec(name); return m ? m[1] + (m[2] || '') : null; };

function detectStack(dir) {
  try {
    const pkg = readJson(path.join(dir, 'package.json'));
    if ({ ...pkg.dependencies, ...pkg.devDependencies }.next) return ['nextjs', 'package.json lists next'];
  } catch { /* no package.json */ }
  if (exists(path.join(dir, 'wp-config.php')) || exists(path.join(dir, 'wp-content'))) return ['wordpress', 'wp-config.php / wp-content found'];
  if (['pyproject.toml', 'requirements.txt', 'setup.py'].some((f) => exists(path.join(dir, f)))) return ['python', 'python project file found'];
  return ['other', 'nothing detected — pass --stack to choose'];
}

// Classify one template path (relative to templates/) per CONTRACT §1. Returns null for unmapped files.
function classify(rel, stack, registryDir) {
  if (rel === 'AGENTS.md' || rel === 'CLAUDE.md') return { kind: 'owned', dest: rel };
  if (rel === 'clockwork.json') return { kind: 'config', dest: '.claude/clockwork.json' };
  if (rel === 'worktreeinclude') return { kind: 'lines', dest: '.worktreeinclude' };
  if (rel === 'gitattributes') return { kind: 'lines', dest: '.gitattributes' };
  if (rel.startsWith('registries/')) return { kind: 'owned', dest: path.posix.join(registryDir, rel.slice('registries/'.length)) };
  // Codex hook wiring: same handler shape as settings.json (docs learn.chatgpt.com/docs/hooks), merged the same way.
  // Installed with --codex, or kept current once the project has the file.
  if (rel === 'codex/hooks.json') return { kind: 'settings', dest: '.codex/hooks.json', codex: true };
  if (!rel.startsWith('claude/')) return null;
  const sub = rel.slice('claude/'.length);
  const dest = `.claude/${sub}`;
  if (sub === 'settings.json') return { kind: 'settings', dest };
  if (sub === 'rules/design-system.md' || sub === 'skills/intake/routing.md') return { kind: 'owned', dest };
  const m = /^rules\/stack-([^/]+)\.md$/.exec(sub);
  if (m && m[1] !== stack) return { kind: 'skip', dest, note: `stack profile for ${m[1]}, project is ${stack}` };
  return { kind: 'managed', dest };
}

// settings.json merge: add hook handlers whose script is missing; update a kit handler the user never changed; never
// remove anything else or reorder. Hook shape (https://code.claude.com/docs/en/hooks#configuration, read 2026-11-17):
// hooks.<Event>[] = { matcher?, hooks: [{ type, command, args?, timeout?, onFailure?, ... }] }.
// A handler is the kit's when it runs a .claude/hooks/<file> (in `command`, or in `args` for exec form).
// - same matcher and same handler as the template: nothing to do.
// - same script, and (matcher, handler) equal an earlier kit default from hook-history.json: the user never touched
//   it, so it is brought to the template (matcher, command form and new fields such as onFailure; E-9, A-18).
// - same script, anything else: the user's own; kept, and reported with what the kit uses (no double run).
const script = (h) => (/\.claude\/hooks\/([\w.-]+)/.exec([h?.command || '', ...(Array.isArray(h?.args) ? h.args : [])].join(' ')) || [])[1] || null;
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const matcherOf = (g) => g?.matcher ?? '';
// Was (matcher, handler) for this event and script ever a kit default?
// hook-history.json next to the templates (verify-g1 N14): missing is a visible warning (every kit entry an earlier
// version wrote then counts as the user's own and is kept); there but unreadable is an error, before anything is written.
function loadHookHistory(TPL) {
  const f = path.join(path.dirname(TPL), 'hook-history.json');
  if (!exists(f)) {
    console.log(`WARN  hook-history.json not found next to the kit's templates (${f}): every kit hook entry an earlier version wrote counts as your own and is kept, not updated. Reinstall or update the kit to get the file back`);
    return {};
  }
  let h;
  try { h = readJson(f); } catch (e) { fail(`${f}: hook-history.json is not valid JSON (${e.message}); nothing was changed. Reinstall or update the kit`); }
  if (!h || typeof h !== 'object' || Array.isArray(h)) fail(`${f}: hook-history.json is not a JSON object; nothing was changed. Reinstall or update the kit`);
  return h;
}
// Was this handler (any matcher) ever a kit default for this event and script?
const pastHandler = (history, ev, h) => history.some((entry) => (entry.hooks?.[ev] || []).some((g) => (g.hooks || []).some((x) => script(x) === script(h) && same(x, h))));
const pastDefault = (history, ev, matcher, h) => history.some((entry) => (entry.hooks?.[ev] || []).some((g) => matcherOf(g) === matcher
  && (g.hooks || []).some((x) => script(x) === script(h) && same(x, h))));
function mergeSettings(cur, tpl, history = []) {
  const out = structuredClone(cur);
  const added = []; const updated = []; const differs = []; const perms = []; // perms: [key, rule] the kit added, for --remove
  for (const [k, v] of Object.entries(tpl)) {
    if (k === 'hooks') continue;
    if (!(k in out)) { out[k] = structuredClone(v); added.push(`setting ${k}`); if (k === 'permissions') for (const [pk, pv] of Object.entries(v || {})) if (Array.isArray(pv)) perms.push(...pv.map((r) => [pk, r])); continue; }
    if (k === 'permissions' && v && typeof v === 'object') {
      for (const [pk, pv] of Object.entries(v)) {
        if (!Array.isArray(pv)) continue;
        if (!Array.isArray(out.permissions[pk])) { if (!(pk in out.permissions)) { out.permissions[pk] = [...pv]; added.push(`permissions.${pk}`); perms.push(...pv.map((r) => [pk, r])); } continue; }
        for (const rule of pv) if (!out.permissions[pk].includes(rule)) { out.permissions[pk].push(rule); added.push(`permissions.${pk} ${rule}`); perms.push([pk, rule]); }
      }
    }
  }
  // Put handler h into the event's group with matcher m (the first such group, else a new group at the end).
  const place = (ev, g, h) => {
    out.hooks ??= {};
    out.hooks[ev] ??= [];
    let target = out.hooks[ev].find((x) => matcherOf(x) === matcherOf(g));
    if (!target) { target = { ...structuredClone(g), hooks: [] }; out.hooks[ev].push(target); }
    target.hooks.push(structuredClone(h));
  };
  for (const [ev, groups] of Object.entries(tpl.hooks || {})) {
    for (const g of groups) {
      for (const h of g.hooks || []) {
        const have = (out.hooks?.[ev] || []).flatMap((grp) => (grp.hooks || []).map((x, i) => ({ grp, x, i })));
        if (have.some(({ grp, x }) => same(x, h) && matcherOf(grp) === matcherOf(g))) continue;
        const name = script(h);
        if (!name) { if (!have.some(({ x }) => x.command === h.command)) { place(ev, g, h); added.push(`${ev} ${h.command}`); } continue; }
        // Every place this script is wired (verify-g1 N13: a script wired twice was updated once and then ran twice).
        const all = have.filter(({ x }) => script(x) === name);
        if (!all.length) { place(ev, g, h); added.push(`${ev} ${name}`); continue; }
        const isCur = ({ grp, x }) => same(x, h) && matcherOf(grp) === matcherOf(g);
        const olds = all.filter((m) => !isCur(m) && pastDefault(history, ev, matcherOf(m.grp), m.x));
        // A kit handler (current or earlier default) under a matcher the kit never used: the user wired it a second time.
        // Its handler is brought up to date, its matcher kept, and the double run named.
        const extra = all.filter((m) => !isCur(m) && !olds.includes(m) && (same(m.x, h) || pastHandler(history, ev, m.x)));
        const users = all.filter((m) => !isCur(m) && !olds.includes(m) && !extra.includes(m));
        for (const m of extra) {
          if (!same(m.x, h)) { m.grp.hooks[m.grp.hooks.indexOf(m.x)] = structuredClone(h); if (!updated.includes(`${ev} ${name}`)) updated.push(`${ev} ${name}`); }
          differs.push(`${ev} runs ${name} a second time under your matcher ${JSON.stringify(matcherOf(m.grp) || '(none)')} (kit: ${JSON.stringify(g.matcher ?? '(none)')}), so it runs twice where both match; its handler was brought up to date. Remove one group if that is not on purpose`);
        }
        for (const m of users) differs.push(`${ev} runs ${name} with your own settings — kept yours; kit uses: matcher ${JSON.stringify(g.matcher ?? '(none)')}, ${JSON.stringify(h)}`);
        if (!olds.length) continue;
        // The first old kit default becomes the current one (in place when it can be), unless the script already runs
        // as the current default or as the user's own; every other old copy goes.
        const keepOne = !all.some(isCur) && !users.length; // (an extra copy under the user's matcher does not replace the kit's)
        const emptied = new Set();
        olds.forEach((m, k) => {
          if (k === 0 && keepOne && (matcherOf(m.grp) === matcherOf(g) || m.grp.hooks.length === 1)) {
            m.grp.hooks[m.grp.hooks.indexOf(m.x)] = structuredClone(h);
            if (g.matcher === undefined) delete m.grp.matcher; else m.grp.matcher = g.matcher;
            return;
          }
          m.grp.hooks.splice(m.grp.hooks.indexOf(m.x), 1); // the group may also hold the user's own handlers: they stay
          if (!m.grp.hooks.length) emptied.add(m.grp);
          if (k === 0 && keepOne) place(ev, g, h);
        });
        out.hooks[ev] = out.hooks[ev].filter((grp) => !emptied.has(grp)); // a group this left empty goes
        if (!updated.includes(`${ev} ${name}`)) updated.push(`${ev} ${name}`);
      }
    }
  }
  return { out, added, updated, differs, perms };
}

function linesMerge(curText, tplLines) {
  const norm = (l) => l.trim().replace(/^\//, '').replace(/\/$/, '');
  const have = new Set(curText.split(/\r?\n/).map(norm));
  return tplLines.filter((l) => l.trim() && !l.trim().startsWith('#') && !have.has(norm(l)));
}

// --remove: takes Clockwork out of a project (E-1). Uninstalling the plugin never touches a project it onboarded: the
// hooks, rules and tools were copied into the project, so this is the only way out. Dry run unless --yes.
// What goes: every kit-managed file whose bytes still equal the manifest (an edited one is kept and named), every
// project-owned file the kit created and nobody changed since, the kit's hook handlers (a handler equal to the current
// template or to an earlier kit default from hook-history.json; one the user changed is kept and named), the permission
// rules and the .gitignore / .worktreeinclude lines the manifest says the kit added, and the manifest itself.
// What stays unless --include-data: the registries (the project's records). With --include-data they go too.
// Every file changed or deleted is copied first to <project>/.clockwork-removed-<time>/ (delete it when satisfied).
// Left alone and named: .claude/.state/ (claims, baseline), .claude/.clockwork-backups/, .claude/reports/.
function removeKit(o) {
  const KIT = path.dirname(fileURLToPath(import.meta.url));
  const TPL = path.resolve(process.env.CLOCKWORK_TEMPLATES || path.join(KIT, 'templates'));
  const dir = path.resolve(o.dir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) fail(`project directory does not exist: ${dir}`);
  const P = (rel) => path.join(dir, rel);
  const history = loadHookHistory(TPL);
  if (!exists(P(MANIFEST))) fail(`${MANIFEST} not found in ${dir}: without it nothing tells kit files from the project's own, so nothing was removed. If Clockwork was installed here, remove .claude/hooks/, .claude/tools/ and the Clockwork entries in .claude/settings.json by hand`);
  let manifest;
  try { manifest = readJson(P(MANIFEST)); if (!manifest.files) throw new Error('no "files" key'); } catch (e) { fail(`${MANIFEST} is unreadable (${e.message}); nothing removed`); }
  // verify-g2 N7: a damaged or crafted manifest must not reach outside the project. Every path it names is relative,
  // has no "..", and every folder on the way resolves (symlinks followed) inside the project; else nothing is removed.
  const realDir = fs.realpathSync(dir);
  const within = (p) => { const r = path.relative(realDir, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
  const outside = (rel) => {
    if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || /^[a-zA-Z]:|^[\\/]/.test(rel) || rel.split(/[\\/]/).includes('..')) return true;
    let d = path.dirname(P(rel));
    while (!exists(d)) d = path.dirname(d);
    try { return !within(fs.realpathSync(d)); } catch { return true; }
  };
  const bad = [...Object.keys(manifest.files), ...Object.keys(manifest.owned || {})].filter(outside);
  if (bad.length) fail(`${MANIFEST} names ${bad.length} path(s) outside the project (${bad.slice(0, 5).map((b) => JSON.stringify(b)).join(', ')}): the manifest is damaged, so nothing was removed. Delete those entries from it, then re-run`);
  const tplOf = (rel) => { try { return readJson(path.join(TPL, rel)); } catch { return {}; } };
  const plan = []; // { action: remove|keep|edit, dest, note, write? }
  const sameAs = (rel, rec) => recMatches(fs.readFileSync(P(rel)), rec);
  // verify-g2 N8: the kit installs plain files only; a folder or a link where the manifest names a file is kept, named.
  const notFile = (dest) => { const st = fs.lstatSync(P(dest)); return st.isSymbolicLink() ? 'a symbolic link where the kit installed a file: kept' : !st.isFile() ? 'a folder where the kit installed a file: kept' : null; };
  for (const [dest, h] of Object.entries(manifest.files)) {
    if (!exists(P(dest))) continue;
    const odd = notFile(dest);
    if (odd) plan.push({ action: 'keep', dest, note: odd });
    else if (sameAs(dest, h)) plan.push({ action: 'remove', dest, note: 'kit file, unchanged' });
    else plan.push({ action: 'keep', dest, note: 'kit file you edited since install: kept' });
  }
  for (const [dest, rec] of Object.entries(manifest.owned || {})) {
    if (!exists(P(dest))) continue;
    const odd = notFile(dest);
    if (odd) plan.push({ action: 'keep', dest, note: odd });
    else if (rec.registry) {
      if (o.includeData) plan.push({ action: 'remove', dest, note: 'registry (--include-data); a copy is kept in the backup folder', data: true });
      else plan.push({ action: 'keep', dest, note: 'registry: your records, kept (--include-data removes them)' });
    } else if (sameAs(dest, rec.hash)) plan.push({ action: 'remove', dest, note: 'created by the kit, unchanged' });
    else plan.push({ action: 'keep', dest, note: 'created by the kit, edited since: kept' });
  }
  if (!manifest.owned) {
    // Installed before the record of created files (2.5.0 and earlier): every project-owned path the kit seeds is named.
    for (const f of ['AGENTS.md', 'CLAUDE.md', '.claude/clockwork.json', '.claude/rules/design-system.md', '.claude/skills/intake/routing.md']) if (exists(P(f))) plan.push({ action: 'keep', dest: f, note: 'installed before the kit recorded what it created: kept; delete by hand if it is the kit\'s' });
    let regDir = '.claude'; try { regDir = (readJson(P('.claude/clockwork.json')).registryDir || regDir).replace(/\/+$/, ''); } catch { /* default */ }
    const names = [...new Set(['registries', 'solo/registries'].flatMap((d) => { try { return fs.readdirSync(path.join(TPL, d)); } catch { return []; } }))].sort();
    for (const n of names) {
      const dest = path.posix.join(regDir, n);
      if (outside(dest) || !exists(P(dest)) || notFile(dest)) continue;
      if (o.includeData) plan.push({ action: 'remove', dest, note: 'registry (--include-data); a copy is kept in the backup folder', data: true });
      else plan.push({ action: 'keep', dest, note: 'registry: your records, kept (--include-data removes them)' });
    }
  }
  // Hook wiring: drop the kit's handlers, then empty groups, events and the hooks key; a file left as {} goes.
  const goneScripts = new Set(plan.filter((x) => x.action === 'remove').map((x) => /^\.claude\/hooks\/([\w.-]+)$/.exec(x.dest)?.[1]).filter(Boolean));
  for (const [dest, tplRel, histKey] of [['.claude/settings.json', 'claude/settings.json', 'settings'], ['.codex/hooks.json', 'codex/hooks.json', 'codex']]) {
    if (!exists(P(dest))) continue;
    let cur; try { cur = readJson(P(dest)); } catch (e) { plan.push({ action: 'keep', dest, note: `not valid JSON (${e.message}): remove the Clockwork hook entries by hand` }); continue; }
    const tpl = tplOf(tplRel), known = [tpl, ...(history[histKey] || [])];
    const kitScripts = new Set(Object.values(tpl.hooks || {}).flat().flatMap((g) => (g.hooks || []).map(script)).filter(Boolean));
    const out = structuredClone(cur); const gone = [], mine = [], orphans = [];
    for (const [ev, groups] of Object.entries(out.hooks || {})) {
      if (!Array.isArray(groups)) continue;
      for (const g of groups) {
        g.hooks = (g.hooks || []).filter((h) => {
          const name = script(h);
          if (!name) return true;
          if (kitScripts.has(name) && pastDefault(known, ev, matcherOf(g), h)) { gone.push(`${ev} ${name}`); return false; }
          // verify-g2 N1: an entry (changed by the user, or not the kit's) that runs a script this removal deletes would
          // fail to start, and with "onFailure": "block" block every matching action. It goes too; the backup keeps it.
          if (goneScripts.has(name)) { orphans.push(`${ev} ${name}`); return false; }
          if (kitScripts.has(name)) mine.push(`${ev} ${name}`);
          return true;
        });
      }
      out.hooks[ev] = groups.filter((g) => g.hooks.length);
      if (!out.hooks[ev].length) delete out.hooks[ev];
    }
    if (out.hooks && !Object.keys(out.hooks).length) delete out.hooks;
    const rules = manifest.permissions?.[dest] || {}; const droppedRules = [];
    for (const [pk, list] of Object.entries(rules)) {
      if (!Array.isArray(out.permissions?.[pk])) continue;
      out.permissions[pk] = out.permissions[pk].filter((r) => (list.includes(r) ? (droppedRules.push(`${pk} ${r}`), false) : true));
      if (!out.permissions[pk].length) delete out.permissions[pk];
    }
    if (out.permissions && !Object.keys(out.permissions).length && Object.keys(rules).length) delete out.permissions;
    const what = [gone.length ? `removes ${gone.join(', ')}` : '', orphans.length ? `removes ${orphans.join(', ')} (your changed entry: it runs a script this removal deletes, so it could only fail, and a failing hook with "onFailure": "block" blocks the action; the backup keeps it)` : '', droppedRules.length ? `removes permissions ${droppedRules.join(', ')}` : ''].filter(Boolean).join('; ');
    if (mine.length) plan.push({ action: 'keep', dest, note: `${mine.join(', ')}: a kit hook you changed, kept; remove it by hand if you want it gone` });
    if (!what) continue;
    if (!Object.keys(out).length) plan.push({ action: 'remove', dest, note: `${what}; nothing else is left in it` });
    else plan.push({ action: 'edit', dest, note: what, write: Buffer.from(JSON.stringify(out, null, 2) + '\n') });
  }
  // Lines the kit added (an install from before the record: the kit's own lines).
  const fallback = legacyLines(TPL);
  // verify-g2 N9: a .gitignore line for a folder that stays (.claude/.state/, backups, live worktrees) stays too, so
  // the next `git add` does not pick the folder up; the NOTE below says to delete the folder, then the line.
  const stillIgnoring = [];
  for (const dest of ['.gitignore', '.worktreeinclude', '.gitattributes']) {
    if (!exists(P(dest))) continue;
    const kitLines = [...(manifest.lines?.[dest] || fallback[dest])];
    if (dest === '.gitignore') for (const l of kitLines.filter((x) => !x.startsWith('#') && exists(P(x)))) { kitLines.splice(kitLines.indexOf(l), 1); stillIgnoring.push(l); }
    if (dest === '.gitignore' && stillIgnoring.length && kitLines.includes('# Clockwork')) kitLines.splice(kitLines.indexOf('# Clockwork'), 1);
    const text = fs.readFileSync(P(dest), 'utf8'), eol = text.includes('\r\n') ? '\r\n' : '\n';
    const left = [...kitLines]; const dropped = [];
    const kept = text.split(/\r?\n/).filter((l) => { const i = left.indexOf(l.trim()); if (i >= 0 && l.trim()) { left.splice(i, 1); dropped.push(l.trim()); return false; } return true; });
    if (!dropped.length) continue;
    const env = dest === '.worktreeinclude' && dropped.includes('.env.*') ? LEGACY_ENV.filter((l) => dropped.includes(l)) : [];
    const why = env.length ? ` (${env.join(' and ')}: put there by Clockwork 2.5.0 and earlier, they copy env files into every worktree)` : '';
    const rest = kept.join(eol).replace(/^\s+|\s+$/g, '');
    if (!rest) plan.push({ action: 'remove', dest, note: `removes ${dropped.length} kit line(s)${why}; nothing else is left in it` });
    else plan.push({ action: 'edit', dest, note: `removes ${dropped.join(' ')}${why}`, write: Buffer.from(rest + eol) });
  }
  plan.push({ action: 'remove', dest: MANIFEST, note: 'the install record' });
  const leftAlone = ['.claude/.state', '.claude/.clockwork-backups', '.claude/reports'].filter((d) => exists(P(d)));

  console.log(`Remove Clockwork ${manifest.version || ''} from ${dir} · ${o.yes ? 'REMOVING' : 'DRY RUN (nothing is changed)'}`);
  const w = Math.max(4, ...plan.map((x) => x.dest.length));
  console.log(`\n${'ACTION'.padEnd(9)}${'PATH'.padEnd(w + 2)}NOTE`);
  for (const x of plan) console.log(`${x.action.padEnd(9)}${x.dest.padEnd(w + 2)}${x.note || ''}`.trimEnd());
  for (const d of leftAlone) console.log(`NOTE  ${d}/ is left in place (session state, backups or reports); delete it by hand if you no longer need it`);
  if (stillIgnoring.length) console.log(`NOTE  .gitignore keeps ${stillIgnoring.join(' ')}: those folders are still here, and without the line the next git add would commit them. Delete the folder, then its line`);
  const kept = plan.filter((x) => x.action === 'keep');
  const keptKit = kept.filter((x) => !/^registry:/.test(x.note));
  if (keptKit.length) console.log(`NOTE  ${keptKit.length} kit path(s) kept because they changed since install: compare each with the kit and delete it by hand if it is no longer yours`);
  if (kept.length > keptKit.length) console.log(`NOTE  ${kept.length - keptKit.length} registry file(s) kept: they hold the project's records`);
  const changes = plan.filter((x) => x.action !== 'keep');
  console.log(`\n${['remove', 'edit', 'keep'].map((a) => `${plan.filter((x) => x.action === a).length} ${a}`).join(' · ')}`);
  if (!o.yes) { console.log('OK dry run — nothing changed. Re-run with --remove --yes to do this.'); return 0; }

  // Tracked paths, read before anything is deleted: only they belong in the commit (git add refuses an ignored path
  // and a deleted path it never tracked).
  const ls = spawnSync('git', ['-C', dir, 'ls-files', '-z', '--', ...changes.map((x) => x.dest)], { encoding: 'utf8', timeout: 5000 });
  const tracked = new Set(ls.status === 0 ? ls.stdout.split('\0').filter(Boolean) : []);
  const ts = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  let backup = P(`.clockwork-removed-${ts}`);
  for (let i = 2; exists(backup); i++) backup = P(`.clockwork-removed-${ts}-${i}`);
  for (const x of changes) {
    const b = path.join(backup, x.dest);
    fs.mkdirSync(path.dirname(b), { recursive: true });
    fs.copyFileSync(P(x.dest), b);
    if (sha(fs.readFileSync(b)) !== sha(fs.readFileSync(P(x.dest)))) fail(`backup of ${x.dest} did not verify; stopped before changing anything else`, 2);
  }
  const dirs = new Set();
  for (const x of changes) {
    if (x.action === 'edit') { const tmp = `${P(x.dest)}.clockwork-tmp-${process.pid}`; fs.writeFileSync(tmp, x.write); fs.renameSync(tmp, P(x.dest)); continue; }
    fs.rmSync(P(x.dest), { force: true });
    for (let d = path.dirname(x.dest); d && d !== '.' && d !== path.dirname(d); d = path.dirname(d)) dirs.add(d);
  }
  // Folders the kit's files left empty (deepest first); never the project itself.
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) { try { fs.rmdirSync(P(d)); } catch { /* not empty: stays */ } }
  // verify-g2 N9: the backup folder exists only in this checkout, so git ignores it here through .git/info/exclude
  // (never committed, touches no project file); without that, the next `git add -A` would commit it.
  let excluded = false;
  const gp = spawnSync('git', ['-C', dir, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8', timeout: 5000 });
  if (gp.status === 0 && gp.stdout.trim()) {
    try {
      const f = path.resolve(dir, gp.stdout.trim()), line = '/.clockwork-removed-*/';
      const cur = exists(f) ? fs.readFileSync(f, 'utf8') : '';
      if (!cur.split(/\r?\n/).includes(line)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, `${cur && !cur.endsWith('\n') ? '\n' : ''}# Clockwork --remove backups (this checkout only)\n${line}\n`); }
      excluded = true;
    } catch { /* not excluded: the line below says so */ }
  }
  console.log(`backup: ${path.relative(dir, backup)}/ (every file changed or removed, as it was; delete it when you are satisfied)${excluded ? '; git ignores it through .git/info/exclude' : ''}`);
  // The commit names each changed path (never add -A).
  const toCommit = changes.map((x) => x.dest).filter((d) => tracked.has(d));
  if (toCommit.length) console.log(`NEXT  commit the removal: git -C "${dir}" add -- ${toCommit.map((d) => `"${d}"`).join(' ')} && git -C "${dir}" commit -m "Remove Clockwork"`);
  console.log(`OK removed Clockwork: ${changes.length} change(s)${kept.length ? `, ${kept.length} path(s) kept` : ''}`);
  return 0;
}

// --global-skill: installs the onboarding skill for every project on this Mac (decision D16). Personal skills live at
// ~/.claude/skills/<name>/SKILL.md (https://code.claude.com/docs/en/skills.md, read 2026-09-30). The copied SKILL.md
// records this kit's absolute path as its default KIT ($CLOCKWORK_KIT still wins); clockwork-kit.json is the version
// stamp. A changed copy is backed up to ~/.claude/clockwork-backups/ first: a backup inside ~/.claude/skills/ would
// load as a second skill with the same frontmatter name.
const SKILL_FILES = ['SKILL.md', 'mapping.md', 'plan-template.md', 'slow-path.md', 'workflows'];
function listFiles(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, r)); else if (e.isFile()) out.push(r);
  }
  return out;
}
function globalSkill(apply) {
  const KIT = path.dirname(fileURLToPath(import.meta.url));
  const SRC = path.join(KIT, 'onboard');
  const dest = path.join(os.homedir(), '.claude', 'skills', 'clockwork-onboard');
  let version = 'unknown';
  try { version = fs.readFileSync(path.join(KIT, 'VERSION'), 'utf8').trim() || version; } catch { /* stays unknown */ }
  for (const f of SKILL_FILES) if (!exists(path.join(SRC, f))) fail(`${path.join(SRC, f)} is missing; nothing written`);
  if (/["}$`\\\n]/.test(KIT)) fail(`the kit path ${KIT} holds a character the skill's shell lines cannot carry; move the kit`);
  // What the skill folder must hold: every source file, SKILL.md with this kit as its default KIT.
  const want = new Map();
  for (const f of SKILL_FILES) {
    const rels = fs.statSync(path.join(SRC, f)).isDirectory() ? listFiles(SRC, f) : [f];
    for (const r of rels) want.set(r, fs.readFileSync(path.join(SRC, r)));
  }
  const skill = want.get('SKILL.md').toString('utf8');
  const recorded = /KIT="\$\{CLOCKWORK_KIT:-([^}"]+)\}"/.exec(skill)?.[1];
  if (!recorded) fail(`onboard/SKILL.md has no KIT="\${CLOCKWORK_KIT:-…}" line, so the copy could not find the kit; nothing written`);
  // Its step 0 compares this stamp with "$KIT/VERSION", so a copy older than its kit says so (E-24).
  want.set('SKILL.md', Buffer.from(skill.split(recorded).join(KIT).replaceAll('0.0.0-unstamped', version)));
  const stamp = { skill: 'clockwork-onboard', clockworkVersion: version, kit: KIT, installedAt: new Date().toISOString(), files: Object.fromEntries([...want].map(([r, b]) => [r, sha(b)])) };
  // Up to date = same files, same bytes, same kit and version (the date does not count).
  let current = false, had = [];
  if (exists(dest)) {
    had = listFiles(dest);
    let old = null; try { old = readJson(path.join(dest, 'clockwork-kit.json')); } catch { /* no stamp: treat as changed */ }
    current = old?.kit === KIT && old?.clockworkVersion === version && had.filter((r) => r !== 'clockwork-kit.json').sort().join('\n') === [...want.keys()].sort().join('\n')
      && [...want].every(([r, b]) => sha(fs.readFileSync(path.join(dest, r))) === sha(b));
  }
  console.log(`Global skill: /clockwork-onboard ${version} → ${dest}`);
  console.log(`  kit recorded in SKILL.md: ${KIT} (a set $CLOCKWORK_KIT still wins)`);
  if (current) { console.log('OK global skill already current; nothing to do'); return 0; }
  const backup = had.length ? path.join(os.homedir(), '.claude', 'clockwork-backups', `clockwork-onboard-${new Date().toISOString().replace(/[:.]/g, '-')}`) : '';
  if (backup) console.log(`  existing copy (${had.length} file(s)) → backup ${backup}, then replaced`);
  for (const r of want.keys()) console.log(`  write ${r}`);
  console.log('  write clockwork-kit.json (version stamp)');
  if (!apply) { console.log('OK dry run: nothing written; add --apply'); return 0; }
  if (backup) { fs.mkdirSync(path.dirname(backup), { recursive: true }); fs.cpSync(dest, backup, { recursive: true, errorOnExist: true, force: false }); }
  // Write the new copy beside the old one, then swap, so a crash never leaves half a skill.
  const tmp = `${dest}.installing-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [r, b] of want) { fs.mkdirSync(path.dirname(path.join(tmp, r)), { recursive: true }); fs.writeFileSync(path.join(tmp, r), b); }
  fs.writeFileSync(path.join(tmp, 'clockwork-kit.json'), `${JSON.stringify(stamp, null, 2)}\n`);
  if (exists(dest)) fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
  console.log(`OK installed /clockwork-onboard ${version}${backup ? `; old copy in ${backup}` : ''}`);
  return 0;
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.globalSkill) return globalSkill(o.apply);
  if (o.remove) return removeKit(o);
  const KIT = path.dirname(fileURLToPath(import.meta.url));
  const TPL = path.resolve(process.env.CLOCKWORK_TEMPLATES || path.join(KIT, 'templates'));
  if (!fs.existsSync(TPL)) fail(`templates folder not found: ${TPL}`);
  const dir = path.resolve(o.dir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) fail(`project directory does not exist: ${dir}`);
  const real = fs.realpathSync(dir);
  const P = (rel) => path.join(dir, rel);
  const notices = []; const fixes = [];

  let cfg = null;
  if (exists(P('.claude/clockwork.json'))) {
    try { cfg = readJson(P('.claude/clockwork.json')); } catch (e) { notices.push(`.claude/clockwork.json is not valid JSON (${e.message}) — using defaults; fix it by hand`); }
  }
  let stack = o.stack || cfg?.stack; let stackWhy = o.stack ? '--stack' : 'clockwork.json';
  if (!stack) [stack, stackWhy] = detectStack(dir);
  if (!STACKS.includes(stack)) fail(`stack "${stack}" in clockwork.json is not one of ${STACKS.join('|')}; pass --stack`);
  const project = o.project || cfg?.project || path.basename(dir);
  for (const k of ['registryDir', 'siteDir']) if (o[k] && (path.isAbsolute(o[k]) || o[k].split(/[\\/]/).includes('..'))) fail(`--${k === 'siteDir' ? 'site' : 'registry'}-dir must be a path inside the project`);
  // Fix 10a: the 2.5 default is built into guard-bash's production table; clockwork.json is project-owned, so no rewrite.
  if (cfg && JSON.stringify(cfg.productionPatterns) === JSON.stringify(['vercel --prod', 'vercel deploy --prod', 'gh pr merge', 'git push [^ ]+ [^ ]*:main'])) notices.push('productionPatterns still holds the 2.5 default; it is built in now and can be set to []');
  if (cfg && (o.registryDir || o.siteDir)) notices.push('--registry-dir/--site-dir ignored: .claude/clockwork.json exists and is project-owned — edit it by hand');
  const registryDir = (cfg?.registryDir || o.registryDir || '.claude').replace(/\/+$/, '');
  // Registries that already live somewhere else (e.g. a sub-repo's .claude/): creating empty skeletons at
  // registryDir would make a second, empty copy that sessions then mint into (CONTRACT §3: one copy).
  const elsewhere = [];
  if (!cfg && !o.registryDir && !REG_NAMES.some((f) => exists(path.join(dir, registryDir, f)))) {
    let subs = [];
    try { subs = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name); } catch { /* unreadable */ }
    for (const s of subs) if (REG_NAMES.some((f) => exists(path.join(dir, s, '.claude', f)))) elsewhere.push(`${s}/.claude`);
  }
  // An existing clockwork.json is project-owned and always wins: a flag only seeds a new one (mode and pin must not
  // flip on one run and back on the next upgrade).
  const mode = cfg ? cfg.mode || 'client' : o.mode || 'client';
  if (!MODES.includes(mode)) fail(`mode "${mode}" in clockwork.json is not one of ${MODES.join('|')}; edit it by hand`);
  if (o.mode && cfg && mode !== o.mode) notices.push(`--mode ${o.mode} ignored: clockwork.json says ${mode} and is project-owned. Switching an existing project is a migration, not a flag: ${o.mode === 'solo' ? 'set "mode": "solo" and "idPrefixes" {"T": "TASKS.md", "A": "OPEN-ASKS.md", "D": "DECISIONS.md"} in clockwork.json; move CLIENT, MEETING-LOG and APPROVAL-QUEUE rows where they belong (decisions to D rows, asks to A rows); delete .claude/skills/intake/routing.md and .claude/ROUTING.md (project-owned: the re-run writes the solo tables, after you copy any row of your own); reword AGENTS.md and CLAUDE.md (project-owned, never rewritten). The re-run creates DECISIONS.md, and names the client files solo does not use (pre-send, CLIENT.md …) for you to delete' : 'remove "mode" and restore the client idPrefixes in clockwork.json; the client registries are then created on the next run'}. Then re-run`);
  const agentModel = cfg ? cfg.agentModel || null : o.agentModel || null;
  if (agentModel && !AGENT_MODELS.includes(agentModel)) fail(`agentModel "${agentModel}" in clockwork.json is not one of ${AGENT_MODELS.join('|')}; edit it by hand`);
  if (o.agentModel && cfg && agentModel !== o.agentModel) notices.push(`--agent-model ${o.agentModel} ignored: clockwork.json is project-owned and says ${agentModel || 'nothing (kit pins)'}. Set "agentModel" there by hand, then re-run`);
  const worktreeEnv = cfg ? cfg.worktreeEnv === true : o.worktreeEnv;
  if (o.worktreeEnv && cfg && cfg.worktreeEnv !== true) notices.push('--worktree-env ignored: clockwork.json is project-owned. Set "worktreeEnv": true there by hand, then re-run, to have .env and .env.local copied into every worktree');
  if (o.stack && cfg?.stack && o.stack !== cfg.stack) notices.push(`--stack ${o.stack} differs from clockwork.json (${cfg.stack}); clockwork.json is project-owned and is not changed — edit "stack" there by hand`);

  let manifest = null;
  if (exists(P(MANIFEST))) {
    try { manifest = readJson(P(MANIFEST)); if (!manifest.files) throw new Error('no "files" key'); } catch (e) { fail(`${MANIFEST} is unreadable (${e.message}); fix it or delete it and re-run with --adopt`); }
  }
  const isV1 = !manifest && exists(P('.claude/hooks/clockwork-doctor.mjs'));
  let version = '';
  try { version = fs.readFileSync(path.join(path.dirname(TPL), 'VERSION'), 'utf8').trim(); } catch { /* fall back below */ }
  if (!version) { try { version = readJson(path.join(TPL, 'clockwork.json')).clockworkVersion || ''; } catch { /* none */ } }
  version ||= 'unknown';
  const downgrade = cmpVersions(manifest?.version, version) === 1; // verify-g2 N4
  // Every hook wiring the kit has shipped (kit root, next to VERSION); missing = no earlier defaults known.
  const hookHistory = loadHookHistory(TPL);

  // The config this install uses: the project's own clockwork.json, else the template filled in below.
  const fillCfg = (j) => {
    j.clockworkVersion = version === 'unknown' ? j.clockworkVersion : version;
    j.project = project; j.stack = stack;
    if (mode === 'solo') {
      j.mode = 'solo';
      j.idPrefixes = { T: 'TASKS.md', A: 'OPEN-ASKS.md', D: 'DECISIONS.md' };
      if (j.sizeBudgets) { delete j.sizeBudgets['CLIENT.md']; delete j.sizeBudgets['MEETING-LOG.md']; j.sizeBudgets['DECISIONS.md'] = { warn: 120000, error: 300000 }; }
    }
    if (agentModel) j.agentModel = agentModel;
    if (worktreeEnv) j.worktreeEnv = true;
    if (o.registryDir) j.registryDir = registryDir;
    if (o.siteDir) j.siteDir = o.siteDir.replace(/\/+$/, '') || '.';
    if (j.overnight) j.overnight.sessionName = `${project.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'}-overnight`;
    return j;
  };
  let effCfg = cfg;
  if (!effCfg) { try { effCfg = fillCfg(readJson(path.join(TPL, 'clockwork.json'))); } catch { effCfg = {}; } }
  // New project-owned .md files: fill {{a.b}} placeholders from that config. Empty or missing values stay as
  // placeholders (AGENTS.md line 3 tells agents to read clockwork.json), so nothing is guessed.
  // AGENTS.md names the stack profile "if shipped": for a stack with no profile (other, python) the pointer is dropped,
  // so no file names a path that does not exist.
  const stackShips = fs.existsSync(path.join(TPL, 'claude', 'rules', `stack-${stack}.md`));
  const fillText = (text) => text.replace(/\{\{([\w.]+)\}\}/g, (m, k) => {
    const v = k.split('.').reduce((o, x) => (o && typeof o === 'object' ? o[x] : undefined), effCfg);
    return (typeof v === 'string' && v.trim()) || typeof v === 'number' ? String(v) : m;
  }).replace(/ · `\.claude\/rules\/stack-([\w-]+)\.md` if shipped/g, (m, s) => (stackShips && s === stack ? ` · \`.claude/rules/stack-${s}.md\`` : ''));

  // Other folders a live registry may sit in (root .claude, siteDir/.claude, <sub>/.claude).
  const regDirsElsewhere = [...new Set(['.claude', path.posix.join((effCfg.siteDir || '.'), '.claude'),
    ...(() => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => `${e.name}/.claude`); } catch { return []; } })()])]
    .map((d) => path.posix.normalize(d)).filter((d) => d !== path.posix.normalize(registryDir));

  // Build the plan.
  const plan = []; // { action, dest, note, write?: Buffer, mode?, backup?, hash? }
  const newFiles = {};
  const seen = new Set();
  // The template list: everything outside templates/solo/; in solo mode a file in solo/ replaces its client version,
  // solo-only files are added, and SOLO_SKIP files are left out.
  const SOLO = path.join(TPL, 'solo');
  const soloFiles = fs.existsSync(SOLO) ? walk(SOLO) : [];
  const relList = mode === 'solo'
    ? [...new Set([...walk(TPL).filter((r) => !r.startsWith('solo/') && !SOLO_SKIP.has(r)), ...soloFiles])].sort()
    : walk(TPL).filter((r) => !r.startsWith('solo/'));
  const srcOf = (rel) => (mode === 'solo' && soloFiles.includes(rel) ? path.join(SOLO, rel) : path.join(TPL, rel));
  // --agent-model / clockwork.json agentModel: every kit agent's `model:` line is set to that alias at install, so the
  // manifest records the pinned bytes and an upgrade keeps the pin.
  // Only the frontmatter's own model line is touched; a file without one is left as it is.
  const pinModel = (rel, buf) => {
    if (!agentModel || !/^claude\/agents\/[^/]+\.md$/.test(rel)) return buf;
    const t = buf.toString('utf8'), fm = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(t);
    if (!fm) return buf;
    const head = fm[0].replace(/^model:[^\r\n]*$/m, `model: ${agentModel}`);
    return Buffer.from(head + t.slice(fm[0].length));
  };
  for (const rel of relList) {
    const base = path.posix.basename(rel);
    if (base === '.DS_Store') continue;
    const dupBase = dupOf(base);
    if (dupBase && exists(path.join(TPL, path.dirname(rel), dupBase))) { plan.push({ action: 'skip', dest: rel, note: 'looks like an iCloud conflict copy in the kit — not installed' }); continue; }
    const c = classify(rel, stack, registryDir);
    if (!c) { plan.push({ action: 'skip', dest: `templates/${rel}`, note: 'not mapped by CONTRACT §1' }); continue; }
    if (c.kind === 'skip') { plan.push({ action: 'skip', dest: c.dest, note: c.note }); continue; }
    if (c.codex && !o.codex && !exists(P(c.dest))) { plan.push({ action: 'skip', dest: c.dest, note: 'Codex hooks: add --codex to install them' }); continue; }
    const src = srcOf(rel);
    const fmode = fs.statSync(src).mode & 0o111 ? 0o755 : null;
    let buf = pinModel(rel, fs.readFileSync(src));
    const d = P(c.dest);
    const present = exists(d);
    seen.add(c.dest);

    if (c.kind === 'owned' || c.kind === 'config') {
      if (present) { plan.push({ action: 'keep', dest: c.dest, note: 'project-owned, never overwritten', registry: rel.startsWith('registries/') }); continue; }
      if (rel.startsWith('registries/')) { // one copy only: never seed a skeleton next to a live registry elsewhere
        const other = regDirsElsewhere.find((rd) => exists(path.join(dir, rd, base)));
        if (other) { plan.push({ action: 'skip', dest: c.dest, note: `${other}/${base} exists — one copy only: move it into ${registryDir}/ by hand` }); continue; }
      }
      if (c.kind === 'config') buf = Buffer.from(JSON.stringify(fillCfg(JSON.parse(buf.toString('utf8'))), null, 2) + '\n');
      else if (rel.endsWith('.md')) buf = Buffer.from(fillText(buf.toString('utf8')));
      plan.push({ action: 'create', dest: c.dest, note: 'project-owned', write: buf, mode: fmode, registry: rel.startsWith('registries/'), owned: true });
    } else if (c.kind === 'settings') {
      if (!present) { const tplPerms = JSON.parse(buf.toString('utf8')).permissions || {}; plan.push({ action: 'create', dest: c.dest, write: buf, perms: Object.entries(tplPerms).flatMap(([pk, pv]) => (Array.isArray(pv) ? pv.map((r) => [pk, r]) : [])) }); continue; }
      let cur;
      try { cur = readJson(d); } catch (e) { plan.push({ action: 'conflict', dest: c.dest, note: `not valid JSON (${e.message}) — fix by hand, then re-run` }); continue; }
      const { out, added, updated, differs, perms } = mergeSettings(cur, JSON.parse(buf.toString('utf8')), hookHistory[c.codex ? 'codex' : 'settings'] || []);
      notices.push(...differs.map((x) => `${path.posix.basename(c.dest)}: ${x}`));
      const dropped = [];
      for (const [pk, rules] of Object.entries(RETIRED_PERMS[c.dest] || {})) {
        const ours = manifest?.permissions?.[c.dest]?.[pk] || [];
        if (!Array.isArray(out.permissions?.[pk])) continue;
        const keep = out.permissions[pk].filter((r) => !(rules.includes(r) && ours.includes(r)));
        if (keep.length === out.permissions[pk].length) continue;
        dropped.push(...out.permissions[pk].filter((r) => !keep.includes(r)).map((r) => [pk, r]));
        if (keep.length) out.permissions[pk] = keep; else delete out.permissions[pk];
      }
      if (out.permissions && !Object.keys(out.permissions).length) delete out.permissions;
      const what = [added.length ? `adds ${added.join(', ')}` : '', updated.length ? `updates ${updated.join(', ')} (an earlier kit default, never changed here)` : '', dropped.length ? `removes the kit's ${dropped.map(([, r]) => r).join(', ')} (no longer shipped)` : ''].filter(Boolean).join('; ');
      if (what) plan.push({ action: 'merge', dest: c.dest, note: what, write: Buffer.from(JSON.stringify(out, null, 2) + '\n'), perms, droppedPerms: dropped });
      else plan.push({ action: 'keep', dest: c.dest, note: 'all kit hooks already wired' });
    } else if (c.kind === 'lines') {
      if (c.dest !== '.worktreeinclude') { /* only .worktreeinclude has the env opt-in */ } else if (worktreeEnv) buf = Buffer.from(`${buf.toString('utf8').replace(/\n?$/, '\n')}# Env files, by opt-in (--worktree-env, D13)\n${WORKTREE_ENV.join('\n')}\n`);
      else if (present) {
        const have = new Set(fs.readFileSync(d, 'utf8').split(/\r?\n/).map((l) => l.trim()));
        const env = LEGACY_ENV.filter((l) => have.has(l));
        if (env.length) notices.push(`.worktreeinclude still has ${env.join(' and ')}: Claude Code copies those env files (.env.production too, through .env.*) into every worktree it makes, subagent and overnight sessions included. Clockwork no longer adds them (decision D13). To stop it, delete those lines from .worktreeinclude; to keep them on purpose, set "worktreeEnv": true in .claude/clockwork.json and this note stops`);
      }
      if (!present) { plan.push({ action: 'create', dest: c.dest, write: buf, lines: buf.toString('utf8').split(/\r?\n/).filter((l) => l.trim()) }); continue; }
      const cur = fs.readFileSync(d, 'utf8');
      const miss = linesMerge(cur, buf.toString('utf8').split(/\r?\n/));
      if (!miss.length) { plan.push({ action: 'keep', dest: c.dest, note: 'has every kit line' }); continue; }
      plan.push({ action: 'merge', dest: c.dest, note: `appends ${miss.join(' ')}`, write: Buffer.from(cur + (cur.endsWith('\n') || !cur ? '' : '\n') + miss.join('\n') + '\n'), lines: miss });
    } else { // managed
      const h = textHash(buf);
      const curBuf = present ? fs.readFileSync(d) : null;
      const cur = curBuf ? textHash(curBuf) : null;
      const rec = manifest?.files?.[c.dest];
      const entry = { dest: c.dest, write: buf, mode: fmode, hash: h };
      if (cur === null) { plan.push({ ...entry, action: 'create', note: rec ? 'was deleted locally — restoring' : '' }); newFiles[c.dest] = h; }
      else if (cur === h) { plan.push({ action: 'keep', dest: c.dest, note: 'up to date' }); newFiles[c.dest] = h; }
      else if (manifest && rec && recMatches(curBuf, rec)) { plan.push({ ...entry, action: 'replace', note: 'kit update, no local edits' }); newFiles[c.dest] = h; }
      else if ((!manifest && o.adopt) || o.forceManaged) { plan.push({ ...entry, action: 'replace', backup: true, note: `${o.forceManaged ? '--force-managed' : '--adopt'}: current copy backed up first` }); newFiles[c.dest] = h; }
      else {
        const why = rec ? 'edited locally since install — kept; --force-managed backs it up and replaces it'
          : isV1 ? 'v1 file — re-run with --adopt' : 'exists but was not installed by the kit — kept; --adopt (no manifest) or --force-managed replaces it';
        plan.push({ action: 'conflict', dest: c.dest, note: why });
        if (rec) newFiles[c.dest] = rec;
      }
    }
  }
  // .gitignore (CONTRACT §3): state, worktrees, installer backups.
  {
    const d = P('.gitignore');
    if (!exists(d)) plan.push({ action: 'create', dest: '.gitignore', write: Buffer.from(`# Clockwork\n${GITIGNORE.join('\n')}\n`), lines: ['# Clockwork', ...GITIGNORE] });
    else {
      const cur = fs.readFileSync(d, 'utf8');
      const miss = linesMerge(cur, GITIGNORE);
      if (miss.length) plan.push({ action: 'merge', dest: '.gitignore', note: `appends ${miss.join(' ')}`, write: Buffer.from(cur + (cur.endsWith('\n') || !cur ? '' : '\n') + `# Clockwork\n${miss.join('\n')}\n`), lines: ['# Clockwork', ...miss] });
      else plan.push({ action: 'keep', dest: '.gitignore', note: 'has every kit line' });
    }
  }
  const soloUnused = (f) => mode === 'solo' && [...SOLO_SKIP].some((s) => f.endsWith(s.replace(/^registries\//, '').replace(/^claude\//, '')));
  for (const f of Object.keys(manifest?.files || {})) {
    if (seen.has(f)) continue;
    const r = RETIRED[f];
    if (!r) { notices.push(soloUnused(f) ? `${f} is not used in solo mode — left in place; delete it by hand once its content is moved` : `${f} is no longer shipped by the kit — left in place; delete it by hand if nothing uses it`); continue; }
    if (!exists(P(f))) continue; // already gone: the manifest drops it
    const edited = textHash(fs.readFileSync(P(f))) !== manifest.files[f];
    if (!edited) plan.push({ action: 'remove', dest: f, note: `${r.why}; no local edits` });
    else if (r.edited === 'move') plan.push({ action: 'remove', dest: f, backup: true, note: `${r.why}; edited locally: your copy is backed up first (merge your edits into the new file by hand)` });
    else { plan.push({ action: 'keep', dest: f, note: `${r.why}; edited locally, so left in place (delete it by hand if nothing uses it)` }); newFiles[f] = manifest.files[f]; }
  }

  // A skill named verify the manifest does not list (an older kit copy whose manifest entry is gone, or the project's
  // own): Claude Code runs a project skill named verify before every commit (verify-g3 N9). Named, never touched.
  if (exists(P('.claude/skills/verify/SKILL.md')) && !plan.some((x) => x.action === 'remove' && x.dest === '.claude/skills/verify/SKILL.md')) {
    const own = fs.readFileSync(P('.claude/skills/verify/SKILL.md'), 'utf8');
    const kitLike = /Close a BUILT task with a fresh verifier/.test(own);
    fixes.push(`.claude/skills/verify/ holds a skill named verify${kitLike ? ' that looks like an older Clockwork copy' : ''}: Claude Code tells Claude to run a project skill named verify right before each commit (https://code.claude.com/docs/en/skills). The kit's skill is now verify-task. ${kitLike ? 'Delete that folder' : 'Rename it or set disable-model-invocation: true'} if that is not what you want. Not edited.`);
  }
  // Checks that print a fix but edit nothing.
  if (exists(P('CLAUDE.md'))) {
    const first = fs.readFileSync(P('CLAUDE.md'), 'utf8').split(/\r?\n/)[0].trim();
    if (/`\/verify`/.test(fs.readFileSync(P('CLAUDE.md'), 'utf8'))) fixes.push('CLAUDE.md lists `/verify`: the kit skill is now `/verify-task` (Claude Code runs a project skill named verify before every commit). CLAUDE.md is project-owned: change that word by hand. Not edited.');
    if (first !== '@AGENTS.md') fixes.push('CLAUDE.md: make line 1 exactly "@AGENTS.md" — Claude Code ignores AGENTS.md when a CLAUDE.md exists without that import (https://code.claude.com/docs/en/memory#agents-md). Not edited.');
  }
  for (const d of [...new Set(['.', '.claude', registryDir])]) {
    let names = [];
    try { names = fs.readdirSync(P(d)); } catch { continue; }
    for (const n of names) { const b = dupOf(n); if (b && names.includes(b)) notices.push(`${path.posix.join(d, n)} looks like an iCloud conflict copy of ${b} — compare and delete by hand`); }
  }
  // A v1 design file stays where it is, unread by verifiers and by path-scoped loading (D8: the table is the only home).
  for (const old of [...new Set(['.claude/DESIGN-SYSTEM.md', 'DESIGN-SYSTEM.md', path.posix.join(effCfg.siteDir || '.', '.claude/DESIGN-SYSTEM.md')])]) {
    if (!exists(P(old))) continue;
    fixes.push(`${old} (v1 design file, ${(fs.statSync(P(old)).size / 1024).toFixed(1)} KB) is not read by verifiers or rule loading: convert its current rules into .claude/rules/design-system.md (one row each, with how to measure), then move it to an archive folder. Not edited.`);
    break;
  }
  if (!fs.existsSync(path.join(TPL, 'claude', 'rules', `stack-${stack}.md`))) notices.push(`no stack profile ships for "${stack}" (only ${fs.readdirSync(path.join(TPL, 'claude', 'rules')).map((f) => /^stack-(.+)\.md$/.exec(f)?.[1]).filter(Boolean).join(' and ')}): write this project's stack traps into AGENTS.md or its own .claude/rules/ file`);
  try { if (fs.statSync(P('.git')).isFile()) notices.push('this folder is a linked git worktree, not the main checkout — registries must live in the main checkout (CONTRACT §3)'); } catch { /* not git */ }
  const synced = syncedRootOf(real);
  // D15: a live project with its own records moves to Clockwork only through onboarding (/clockwork-onboard), which
  // stages a copy, installs there, and applies after the user's review. Its staging copy carries .clockwork-onboard/.
  const staging = exists(P('.clockwork-onboard')) || exists(P('staging-manifest.json'));
  // Own records = registries in registryDir, or a task list / client log / decision log of the project's own at the
  // root or in docs/ (installing next to it would start a second, empty one). An AGENTS.md or CLAUDE.md alone does not
  // count: create-next-app writes AGENTS.md into every new Next.js project.
  const ownRecords = manifest || cfg ? [] : [...REG_NAMES.map((f) => path.posix.join(registryDir, f)).filter((f) => exists(P(f))),
    ...['.', 'docs', 'doc'].flatMap((d) => { try { return fs.readdirSync(P(d)).filter((n) => RECORD_FILE.test(n)).map((n) => path.posix.join(d, n)); } catch { return []; } })];
  const hasRecords = !manifest && !cfg && (isV1 || ownRecords.length > 0);
  const liveAdopt = (o.adopt || hasRecords) && !staging;
  // A kit path that .gitignore ignores is not committed, so a worktree does not get it from git. A project may ignore
  // .claude/ on purpose (decision D13): .worktreeinclude (merged below) then copies the kit into every worktree
  // Claude Code makes, and the tools always write the main copy. Tracked files are not subject to ignore rules.
  // Registries are left out: the main copy is the only one (CONTRACT §3), so an ignored registry is fine as it is.
  const kitPaths = () => [...new Set([...plan.filter((x) => ['create', 'replace', 'merge', 'keep', 'conflict'].includes(x.action) && !x.registry).map((x) => x.dest), MANIFEST])]
    .filter((d) => d !== '.gitignore' && !d.startsWith('templates/'));
  const ignoredKit = (paths = kitPaths()) => {
    const r = spawnSync('git', ['-C', dir, 'check-ignore', '-v', '--stdin'], { input: paths.join('\n') + '\n', encoding: 'utf8', timeout: 5000 });
    if (r.error || (r.status !== 0 && r.status !== 1)) return null; // not a repository, or git failed: nothing to say
    // -v also prints the "!pattern" line that RE-INCLUDES a path; such a path is not ignored (git add works).
    return r.stdout.split('\n').filter(Boolean).map((l) => { const m = /^(.*?):(\d+):(.*?)\t(.*)$/.exec(l); return m && !m[3].startsWith('!') && { rule: `${m[1]}:${m[2]} "${m[3]}"`, path: m[4] }; }).filter(Boolean);
  };
  const ignoredText = (ig) => `${ig.length} kit path(s) are gitignored by ${[...new Set(ig.map((x) => x.rule))].join(', ')} (${ig.slice(0, 6).map((x) => x.path).join(', ')}${ig.length > 6 ? ' …' : ''}). `
    + 'Keeping them ignored is fine (decision D13): .worktreeinclude copies them into every worktree Claude Code makes (claude -w, subagent worktrees), and the tools always write the main copy. They are left out of the commit command. A worktree made by hand with git worktree add gets none of them: make worktrees with claude -w';
  const preIgnored = ignoredKit();

  // Report.
  const count = (a) => plan.filter((x) => x.action === a).length;
  console.log(`Clockwork ${version} → ${dir}`);
  console.log(`project "${project}" · stack ${stack} (${stackWhy}) · mode ${mode}${agentModel ? ` · agents on ${agentModel}` : ''} · registries in ${registryDir}/ · ${o.apply ? 'APPLY' : 'DRY RUN (nothing is written)'}`);
  if (synced) {
    console.log(`\n!!! WARNING: this project is inside a synced folder (${synced}).`);
    console.log('!!! git can hang indefinitely on files iCloud/OneDrive has offloaded, and the sync creates');
    console.log(`!!! 'name 2.md' duplicate copies of registries and git refs. Move the project to a folder that is not synced (e.g. ~/dev/).`);
    console.log(o.allowSynced ? '!!! --allow-synced given: continuing anyway.\n' : '!!! --apply refuses this path unless you add --allow-synced.\n');
  }
  if (elsewhere.length) console.log(`!!! Registries found in ${elsewhere.join(', ')} but not in ${registryDir}/. --apply refuses until you pass --registry-dir "${elsewhere[0]}", so no second, empty copy is created.`);
  if (preIgnored?.length) console.log(`NOTE  ${ignoredText(preIgnored)}.`);
  // What a pin costs (cross-check E-4): every kit agent moves to that model, the extractor and the verifier included.
  if (agentModel) console.log(`NOTE  agentModel ${agentModel}: every kit agent (${['builder', 'extractor', 'intake-checker', 'verifier'].join(', ')}) runs on ${agentModel}. Per token at API list prices fable costs 2x opus, opus 2x sonnet, and haiku a twentieth of sonnet (https://platform.claude.com/docs/en/about-claude/pricing, read 2026-11-17); on a subscription the same ratio comes out of your usage limits. Without a pin, the verifier runs on the session's model and the others on their own lines.`);
  if (liveAdopt) console.log(`!!! This folder already holds a project's own records (${isV1 ? 'Clockwork v1' : [...new Set(ownRecords)].slice(0, 4).join(', ')}). Existing projects move to Clockwork 2 only through onboarding (decision D15): run /clockwork-onboard in a Claude Code session there. It stages a copy, installs and migrates in the copy, and changes the real folder only after you approve. --apply refuses here.`);
  if (downgrade) console.log(`!!! This project runs Clockwork ${manifest.version}, newer than this kit (${version}). Applying would replace its kit files with older ones and roll its hooks back. Update the plugin (claude plugin update clockwork-sessions@clockwork) or use a newer kit. --apply refuses unless you add --allow-downgrade.`);
  if (isV1) console.log(`v1 project detected (.claude/hooks/clockwork-doctor.mjs, no manifest). ${o.adopt ? '--adopt: replaced files are backed up to .claude/.clockwork-backups/ first.' : '--apply needs --adopt.'}`);
  const w = Math.max(4, ...plan.map((x) => x.dest.length));
  console.log(`\n${'ACTION'.padEnd(9)}${'PATH'.padEnd(w + 2)}NOTE`);
  for (const x of plan) console.log(`${x.action.padEnd(9)}${x.dest.padEnd(w + 2)}${x.note || ''}`.trimEnd());
  for (const n of notices) console.log(`NOTE  ${n}`);
  for (const f of fixes) console.log(`FIX   ${f}`);
  const totals = ['create', 'replace', 'merge', 'keep', 'conflict', 'skip'].map((a) => `${count(a)} ${a}`).join(' · ') + (count('remove') ? ` · ${count('remove')} remove` : '');
  console.log(`\n${totals}`);

  if (!o.apply) { console.log('OK dry run — nothing written. Re-run with --apply to do this.'); return 0; }
  if (synced && !o.allowSynced) fail('refused: synced folder (see warning above). Nothing written.');
  if (liveAdopt) fail('refused: existing project — onboard it with /clockwork-onboard (decision D15); install --adopt runs only on its staging copy. Nothing written.');
  if (downgrade && !o.allowDowngrade) fail(`refused: the project runs Clockwork ${manifest.version}, newer than this kit (${version}); update the kit, or add --allow-downgrade to roll it back on purpose. Nothing written.`);
  if (isV1 && !o.adopt) fail('refused: v1 project needs --adopt (backs up the v1 files, then replaces them). Nothing written.');
  if (elsewhere.length) fail(`refused: registries already exist in ${elsewhere.join(', ')}, not in ${registryDir}/. Re-run with --registry-dir "${elsewhere[0]}" (and --site-dir if the code lives there too). Nothing written.`);

  // Apply: backups first, then atomic writes (temp file + rename), then verify by re-reading.
  let backupDir = null;
  const removes = plan.filter((x) => x.action === 'remove');
  const todo = plan.filter((x) => x.write);
  for (const x of [...todo, ...removes].filter((t) => t.backup)) {
    if (!backupDir) {
      const ts = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
      backupDir = P(`.claude/.clockwork-backups/${ts}`);
      for (let i = 2; exists(backupDir); i++) backupDir = P(`.claude/.clockwork-backups/${ts}-${i}`);
    }
    const b = path.join(backupDir, x.dest);
    fs.mkdirSync(path.dirname(b), { recursive: true });
    fs.copyFileSync(P(x.dest), b);
    if (sha(fs.readFileSync(b)) !== sha(fs.readFileSync(P(x.dest)))) fail(`backup of ${x.dest} did not verify; stopped before replacing anything else`, 2);
  }
  const writeAtomic = (dest, buf, mode) => {
    const d = P(dest);
    fs.mkdirSync(path.dirname(d), { recursive: true });
    const tmp = `${d}.clockwork-tmp-${process.pid}`;
    fs.writeFileSync(tmp, buf);
    if (mode) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, d);
    if (sha(fs.readFileSync(d)) !== sha(buf)) fail(`${dest} did not verify after writing`, 2);
  };
  for (const x of todo) writeAtomic(x.dest, x.write, x.mode);
  for (const x of removes) { // after the backup above; then the folder, if the kit's file was all it held
    fs.rmSync(P(x.dest), { force: true });
    try { fs.rmdirSync(path.dirname(P(x.dest))); } catch { /* not empty: the user's own files stay */ }
  }
  const sorted = Object.fromEntries(Object.keys(newFiles).sort().map((k) => [k, newFiles[k]]));
  // Every other path the kit wrote, for --remove: project-owned files it created (with their hash then, so a file the
  // user edited since is kept), lines it added to .gitignore / .worktreeinclude, and permission rules it added.
  const owned = { ...(manifest?.owned || {}) }, lines = structuredClone(manifest?.lines || {}), permissions = structuredClone(manifest?.permissions || {});
  // An install from before the line record (2.5.0 and earlier): the kit lines already in the file are recorded now, so
  // --remove later takes them out (with the .env lines those kits added) and not only the lines this run appends.
  if (manifest && !manifest.lines) for (const [dest, kitLines] of Object.entries(legacyLines(TPL))) {
    if (!exists(P(dest))) continue;
    const have = new Set(fs.readFileSync(P(dest), 'utf8').split(/\r?\n/).map((l) => l.trim()));
    const found = kitLines.filter((l) => have.has(l));
    if (found.length) lines[dest] = [...new Set([...(lines[dest] || []), ...found])];
  }
  for (const x of todo) {
    if (x.owned) owned[x.dest] = { hash: textHash(x.write), ...(x.registry ? { registry: true } : {}) };
    if (x.lines?.length) lines[x.dest] = [...new Set([...(lines[x.dest] || []), ...x.lines])];
    for (const [pk, r] of x.droppedPerms || []) { const l = permissions[x.dest]?.[pk]; if (l) { permissions[x.dest][pk] = l.filter((y) => y !== r); if (!permissions[x.dest][pk].length) delete permissions[x.dest][pk]; if (!Object.keys(permissions[x.dest]).length) delete permissions[x.dest]; } }
    if (x.perms?.length) { permissions[x.dest] ??= {}; for (const [pk, r] of x.perms) permissions[x.dest][pk] = [...new Set([...(permissions[x.dest][pk] || []), r])]; }
  }
  const sortKeys = (obj) => Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));
  const next = JSON.stringify({ version, files: sorted, ...(Object.keys(owned).length ? { owned: sortKeys(owned) } : {}), ...(Object.keys(lines).length ? { lines: sortKeys(lines) } : {}), ...(Object.keys(permissions).length ? { permissions: sortKeys(permissions) } : {}) }, null, 2) + '\n';
  const prev = exists(P(MANIFEST)) ? fs.readFileSync(P(MANIFEST), 'utf8') : null;
  if (next !== prev) writeAtomic(MANIFEST, Buffer.from(next));
  if (backupDir) console.log(`backups: ${path.relative(dir, backupDir)}/`);
  const conflicts = count('conflict');
  if (conflicts) { console.log(`ERR applied ${todo.length + removes.length} change(s), but ${conflicts} conflict(s) left untouched — see table`); return 1; }
  // Worktrees hold only committed files, and `claude -w` branches from origin's default branch
  // (docs: worktrees.md, worktree.baseRef "fresh"): an uncommitted or unpushed install is missing from every worktree.
  const ignored = ignoredKit() || [];
  const allWritten = [...new Set([...todo.map((x) => x.dest), ...(next !== prev ? [MANIFEST] : [])])];
  const ignoredSet = new Set((ignoredKit(allWritten) || []).map((x) => x.path)); // registries too: git add refuses any ignored path
  const gitOut = (args) => { const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 5000 }); return r.status === 0 ? r.stdout.trim() : null; };
  // A removed kit file that git tracks: `git add -- <path>` stages its deletion. One git never saw needs nothing.
  const written = [...allWritten.filter((f) => !ignoredSet.has(f)), ...removes.map((x) => x.dest).filter((f) => gitOut(['ls-files', '--', f]))];
  if (written.length) {
    const q = (a) => `"${a}"`;
    const isRepo = gitOut(['rev-parse', '--is-inside-work-tree']) === 'true';
    const remote = isRepo && (gitOut(['remote']) || '').split('\n').includes('origin');
    console.log('NEXT  commit the install before starting any worktree session: a worktree has only committed files' + (remote ? ', and `claude -w` starts from origin\'s default branch, so push too' : '') + '.');
    console.log(`NEXT  ${isRepo ? '' : `git -C ${q(dir)} init && `}git -C ${q(dir)} add -- ${written.map(q).join(' ')} && git -C ${q(dir)} commit -m "Install Clockwork ${version}"${remote ? ` && git -C ${q(dir)} push` : ''}`);
  }
  if (ignored.length) console.log(`NOTE  ${ignoredText(ignored)}.`);
  console.log(`OK applied ${todo.length + removes.length} change(s)${next !== prev ? ', manifest updated' : ''}`);
  return 0;
}

try { process.exitCode = main(); } catch (e) { console.log(`ERR crash: ${e.stack || e.message}`); process.exitCode = 2; }
