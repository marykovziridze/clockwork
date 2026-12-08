// onboard source: Shared helpers: arguments, atomic writes, git, folder walks, constants. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { out } from './cli.mjs';

export class Refusal extends Error {}
export const refuse = (m) => { throw new Refusal(m); };

// ── shared formats ───────────────────────────────────────────────────────────
// Imported from the kit's registry.mjs (it runs nothing on import), so onboarding reads rows and counters exactly as
// the kit tools will: one row rule (registry.mjs rowIdOf/countsAsRow; the doctor uses the same rule).
import { ROW_RE, COUNTER_RE, rowIdOf, rowIdsOf, countsAsRow, offloadState, offloadNote, offloadedWords } from '../templates/claude/tools/registry.mjs';
export { ROW_RE, COUNTER_RE };
// Any ID mention; same boundaries as clockwork-doctor.mjs idRe().
export const ID_RE = /(?<![A-Za-z0-9])([A-Z]+)-(\d+)(?!\d)/g;
export const REG_BASE = ['TASKS', 'CLIENT', 'CLIENT-REQUESTS', 'FACTS', 'MEETING-LOG', 'OPEN-ASKS', 'APPROVAL-QUEUE', 'DOC-MAP', 'ROUTING'];
export const OWNER_SECTIONS = { TASKS: ['Open'], CLIENT: ['Client asks', 'Confirmed Decisions', 'Standing Obligations'], 'OPEN-ASKS': ['Open'], 'APPROVAL-QUEUE': ['Queue'] };
export const DEFAULT_PREFIXES = { T: 'TASKS.md', C: 'CLIENT.md', CD: 'CLIENT.md', A: 'OPEN-ASKS.md', Q: 'APPROVAL-QUEUE.md' };
export const STUB_RE = /→\s*archived|archived\s*→|→\s*`?[A-Z-]*ARCHIVE\.md/i; // same as the doctor's stub test
export const VOID_DUP = '✖ VOID — duplicate of';

export const HEAVY = new Set(['node_modules', '.next', 'dist', 'build', 'vendor', '.cache', '.turbo', '.parcel-cache', 'coverage',
  '__pycache__', '.venv', 'venv', '.pytest_cache', '.mypy_cache', '.svelte-kit', '.nuxt', '.output', '.vercel', '.expo', 'Pods', '.gradle', '.DS_Store']);
export const BIG = 5 * 1024 * 1024;
export const DOC_TEXT = new Set(['.md', '.mdx', '.markdown', '.mdc', '.rst', '.txt']);
export const DOC_BIN = new Set(['.docx', '.doc', '.pdf', '.vtt', '.srt', '.pptx', '.xlsx', '.eml', '.msg', '.rtf', '.pages']);
export const WORKDIR = '.clockwork-onboard'; // census/compare/migrate logs inside a staging copy; never applied
export const PRISTINE = `${WORKDIR}/pristine`; // clone of every staged file as it was at stage time (read-only "before")
export const PLAN = 'ONBOARDING-PLAN.md';
export const MANIFEST = 'staging-manifest.json';
export const APPLYING = 'APPLYING.json'; // in the apply backup folder while writes are in progress
// Gitignored Clockwork files a worktree needs (kit design: worktrees). Registries are NOT copied: tools read the
// main copy. https://code.claude.com/docs/en/worktrees.md "Copy gitignored files into worktrees" (read 2026-09-30):
// .gitignore syntax; a file is copied only if it matches AND is gitignored; name the ignored directory in the pattern.
export const WTI_LINES = ['.claude/clockwork.json', '.claude/settings.json', '.claude/hooks/**', '.claude/tools/**', '.claude/rules/**', '.claude/agents/**', '.claude/skills/**', '.claude/workflows/**'];

// ── small helpers ────────────────────────────────────────────────────────────
export const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
export const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
// realpathSync.native returns the on-disk case on macOS, so two spellings of one folder compare equal.
export const real = (p) => { try { return fs.realpathSync.native(p); } catch { try { return fs.realpathSync(p); } catch { return path.resolve(p); } } };
// A path that may not exist yet: the real path of its deepest existing folder + the missing tail.
export function resolveDeep(p) {
  let cur = path.resolve(p); const tail = [];
  for (;;) {
    try { const r = fs.realpathSync.native(cur); return tail.length ? path.join(r, ...tail.reverse()) : r; } catch { /* not there yet */ }
    const up = path.dirname(cur); if (up === cur) return path.resolve(p);
    tail.push(path.basename(cur)); cur = up;
  }
}
// macOS folders are case- and Unicode-normalisation-insensitive: compare folded.
export const fold = (x) => (process.platform === 'darwin' ? x.normalize('NFC').toLowerCase() : x);
const pad2 = (n) => String(n).padStart(2, '0');
export const now = () => (process.env.CLOCKWORK_ONBOARD_NOW ? new Date(process.env.CLOCKWORK_ONBOARD_NOW) : new Date());
export const stamp = (d = now()) => `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
export const isoDate = (d = now()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const slugOf = (p) => path.basename(p).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';
export const cut = (s, n = 140) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
export const within = (child, parent) => { const r = path.relative(fold(parent), fold(child)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
export const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1024).toFixed(1)} KB`);
// iCloud offloads files on a synced Desktop; reading an offloaded one can wait forever (registry.mjs offloadState, the
// kit's one check). Every project read goes through these two: an offloaded file is refused, never read.
const mustBeLocal = (p) => { if (offloadState(p) === 'offloaded') refuse(offloadNote(p)); return p; };
export const readText = (p) => fs.readFileSync(mustBeLocal(p), 'utf8');
export const readBuf = (p) => fs.readFileSync(mustBeLocal(p));
export function writeAtomic(file, data, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.onboard-tmp-${process.pid}`);
  try { fs.writeFileSync(tmp, data); if (mode) fs.chmodSync(tmp, mode); fs.renameSync(tmp, file); }
  catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to clean */ } throw e; }
  if (sha(fs.readFileSync(file)) !== sha(typeof data === 'string' ? Buffer.from(data) : data)) throw new Error(`${file} did not verify after writing`);
}
export const gitEnv = () => { const e = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }; for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) delete e[k]; return e; };
// GIT_OPTIONAL_LOCKS=0: `git status` must not refresh (write) the index of a real project.
export function git(cwd, args, timeout = 15000) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout, env: gitEnv(), maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return { ok: false, code: null, out: '', err: r.error.code === 'ETIMEDOUT' ? `timed out after ${timeout / 1000} s` : r.error.message };
  return { ok: r.status === 0, code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
export const redact = (url) => url.replace(/\/\/[^@/\s]+@/, '//***@');

export function parseArgs(argv, bools = []) {
  const out = { _: [] }; const b = new Set(['json', ...bools]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const k = a.slice(2);
    if (b.has(k)) out[k] = true;
    else { if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) refuse(`--${k} needs a value`); out[k] = argv[++i]; }
  }
  return out;
}

// ── walking ──────────────────────────────────────────────────────────────────
// mode: 'discover' | 'census' | 'stage' | 'apply'. Returns the reason a folder is skipped, or null.
function dirSkip(rel, name, mode) {
  if (HEAVY.has(name)) return 'dependencies / build output';
  if (name === WORKDIR) return 'onboarding work folder';
  if (/(^|\/)\.claude\/worktrees$/.test(rel)) return 'Claude Code worktrees (separate checkouts)';
  if (/(^|\/)\.claude\/\.state$/.test(rel)) return 'Clockwork session state';
  if (/(^|\/)\.claude\/\.clockwork-backups$/.test(rel) && (mode === 'discover' || mode === 'stage')) return 'Clockwork backups';
  if (name === '.worktrees') return 'git worktrees (separate checkouts)';
  if (/(^|\/)wp-content\/uploads$/.test(rel) && mode !== 'apply') return 'WordPress media uploads';
  if (mode === 'discover' || mode === 'census') {
    if (/(^|\/)(wp-admin|wp-includes|wp-content\/plugins|wp-content\/languages)$/.test(rel)) return 'WordPress core / third-party plugins';
  }
  return null;
}
export function walk(root, mode, maxFiles = 250000) {
  const files = [], skipped = [], gitEntries = [];
  let truncated = false;
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    let ents;
    try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch (e) { skipped.push({ rel: rel || '.', why: `unreadable (${e.code || e.message})` }); continue; }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.name === '.git') { gitEntries.push({ rel: r, dir: e.isDirectory() }); continue; }
      if (e.isDirectory()) {
        const why = dirSkip(r, e.name, mode) || linkedWorktree(path.join(root, r));
        if (why) skipped.push({ rel: r, why }); else stack.push(r);
      } else if (e.isFile() || e.isSymbolicLink()) {
        if (e.name === '.DS_Store') continue;
        if (files.length >= maxFiles) { truncated = true; continue; }
        let st; try { st = fs.lstatSync(path.join(root, r)); } catch { continue; }
        files.push({ rel: r, size: st.size, mtimeMs: st.mtimeMs, mode: st.mode & 0o777, link: st.isSymbolicLink(), offloaded: offloadState(path.join(root, r), st) === 'offloaded' });
      }
    }
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files, skipped, gitEntries, truncated };
}
// A sub-folder whose .git is a file pointing into …/worktrees/… is another checkout of a repo, not project content.
function linkedWorktree(abs) {
  try { const t = readText(path.join(abs, '.git')); return /^gitdir:.*[\\/]worktrees[\\/]/m.test(t) ? 'git worktree (separate checkout)' : null; } catch { return null; }
}
export function dirBytes(abs, offloaded = null) {
  let n = 0; const stack = [abs];
  while (stack.length) {
    const d = stack.pop();
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name); if (e.isDirectory()) { stack.push(p); continue; }
      try { const st = fs.lstatSync(p); n += st.size; if (offloaded && offloadState(p, st) === 'offloaded') offloaded.push(p); } catch { /* vanished */ }
    }
  }
  return n;
}
// One NOT CHECKED line per offloaded file (a long list is cut, with the full list in the JSON).
const offloadLines = (root, rels, max = 10) => [...rels.slice(0, max).map((r) => offloadNote(path.join(root, r))),
  ...(rels.length > max ? [`not checked: ${rels.length - max} more offloaded file(s) (all of them: "offloaded" in --json)`] : [])];

// ── classification ───────────────────────────────────────────────────────────
// "TASKS 2.md" next to "TASKS.md" = an iCloud conflict copy (same rule as install.mjs dupOf()).
export const dupOf = (name) => { const m = /^(.+) \d+(\.[^.]+)?$/.exec(name); return m ? m[1] + (m[2] || '') : null; };
