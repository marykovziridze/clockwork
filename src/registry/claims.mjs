// registry source: Claims: which session holds which files. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { refuse, say } from './defs.mjs';
import { exists, git, offloadState, real } from './helpers.mjs';
import { locked } from './storage.mjs';

// ---------- claims: which session holds which files (read by session-start and guard-edit) ----------
// Every claimed path is stored relative to the worktree it is in, so "src/a.ts", "./src/a.ts", "<main>/src/a.ts"
// and "<main>/.claude/worktrees/w2/src/a.ts" are one file. macOS folders ignore case, so keys compare lowercased
// there. A folder or a glob (* ?) covers everything under or matching it.
export const claimDir = (root) => path.join(root, '.claude', '.state', 'claims');
const safeName = (s) => String(s).replace(/[^A-Za-z0-9_.-]/g, '_');
const GLOB = /[*?]/;
export function liveClaims(dir, now = Date.now()) {
  const out = [];
  for (const f of exists(dir) ? fs.readdirSync(dir).filter((x) => x.endsWith('.json')) : []) {
    if (offloadState(path.join(dir, f)) === 'offloaded') continue; // never read (it could wait forever): like an unreadable claim
    try { const c = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (Date.parse(c.expires) > now && Array.isArray(c.files)) out.push(c); } catch { /* unreadable claim: ignored */ }
  }
  return out;
}
// Real path of the nearest part that exists, plus the rest (a new file has no real path yet).
function realish(p) {
  let head = path.resolve(p); const rest = [];
  while (!exists(head) && path.dirname(head) !== head) { rest.unshift(path.basename(head)); head = path.dirname(head); }
  return path.join(real(head), ...rest);
}
export function worktreeRoots(root, cfg = {}) {
  const roots = new Set([real(root)]);
  for (const d of new Set([root, path.resolve(root, cfg.siteDir || '.')])) {
    try { for (const l of git(d, ['worktree', 'list', '--porcelain']).split('\n')) if (l.startsWith('worktree ')) roots.add(real(l.slice(9))); } catch { /* not git */ }
  }
  return [...roots].sort((x, y) => y.length - x.length); // longest first: .claude/worktrees/w2 before its main checkout
}
// Returns the stored form (worktree-relative, forward slashes) or null when the path is outside the project.
export function claimPath(p, roots, cwd = process.cwd()) {
  const abs = realish(path.resolve(cwd, String(p).trim()));
  const top = roots.find((r) => abs === r || abs.startsWith(r + path.sep));
  if (!top) return null;
  return path.relative(top, abs).split(path.sep).join('/').replace(/\/+$/, '') || '.';
}
const keyOfPath = (p) => (process.platform === 'darwin' ? p.toLowerCase() : p);
const globRe = (g) => new RegExp(`^${g.split(/(\*\*\/?|\*|\?)/).map((t) => (t === '**/' ? '(?:.*/)?' : t === '**' ? '.*' : t === '*' ? '[^/]*' : t === '?' ? '[^/]' : t.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('')}$`);
export function overlaps(x, y) {
  const a = keyOfPath(x), b = keyOfPath(y);
  if (a === b || a === '.' || b === '.' || a.startsWith(b + '/') || b.startsWith(a + '/')) return true;
  const ga = GLOB.test(a), gb = GLOB.test(b);
  if (!ga && !gb) return false;
  const fixed = (g) => g.slice(0, g.search(GLOB));
  if (ga && gb) { const fa = fixed(a), fb = fixed(b); return fa.startsWith(fb) || fb.startsWith(fa); } // two globs: same fixed stem may overlap
  const [g, pl] = ga ? [a, b] : [b, a];
  return globRe(g).test(pl) || fixed(g).startsWith(pl + '/') || (g.includes('**') && (pl + '/').startsWith(fixed(g)));
}
// Live claims of OTHER sessions that cover this file. "Other" = a different session id, or (for a claim written
// without one) a different worktree.
// roots: the worktree roots when the caller already has them (guard-edit, on its own time budget: verify-g1 N4).
export function claimsHolding(root, cfg, file, { sessionId = '', worktree = '', roots: given = null } = {}) {
  const roots = Array.isArray(given) && given.length ? given : worktreeRoots(root, cfg);
  const key = claimPath(file, roots);
  if (!key) return [];
  const mine = (c) => (c.sessionId ? c.sessionId === sessionId : !!c.worktree && !!worktree && real(c.worktree) === real(worktree));
  return liveClaims(claimDir(root)).filter((c) => !mine(c)).map((c) => ({ ...c, hit: c.files.filter((f) => overlaps(f, key)) })).filter((c) => c.hit.length);
}
export function cmdClaim(ctx, a) {
  if (!a.session || !a.files) refuse('usage: claim --session <name> --files "path,path" [--ids T-3] [--branch b] [--until "…"] [--hours 12]');
  const roots = worktreeRoots(ctx.root, ctx.cfg);
  const raw = a.files.split(',').map((x) => x.trim()).filter(Boolean);
  const files = [...new Set(raw.map((f) => claimPath(f, roots) ?? refuse(`${f} is outside this project (${roots.join(', ')})`)))];
  const hours = a.hours === undefined ? 12 : Number(a.hours);
  if (!(hours > 0 && hours <= 72)) refuse('--hours takes a number above 0, at most 72');
  let worktree = '';
  try { worktree = real(git(process.cwd(), ['rev-parse', '--show-toplevel'])); } catch { /* not git */ }
  return locked(ctx, () => {
    const dir = claimDir(ctx.root); fs.mkdirSync(dir, { recursive: true });
    const clash = liveClaims(dir).filter((c) => c.session !== a.session)
      .flatMap((c) => c.files.flatMap((held) => files.filter((f) => overlaps(f, held)).map((f) => `${f} (held by ${c.session}${held === f ? '' : ` as ${held}`})`)));
    if (clash.length) refuse(`already claimed: ${clash.join(', ')}. Message that session; never edit a file another session holds`);
    // A second claim by the same session ADDS to its first one (AGENTS.md: re-send when anything changes); dropping
    // files silently would let a peer take them. --replace-claim drops the earlier files and names them.
    const file = path.join(dir, `${safeName(a.session)}.json`);
    const prev = liveClaims(dir).find((x) => x.session === a.session);
    const ids = a.ids ? a.ids.split(',').map((x) => x.trim()).filter(Boolean) : [];
    const keepOld = prev && !a['replace-claim'];
    const all = keepOld ? [...new Set([...prev.files, ...files])] : files;
    const released = prev && a['replace-claim'] ? prev.files.filter((f) => !files.includes(f)) : [];
    const c = { session: a.session, sessionId: process.env.CLAUDE_CODE_SESSION_ID || prev?.sessionId || '', worktree, files: all,
      ids: keepOld ? [...new Set([...(prev.ids || []), ...ids])] : ids, branch: a.branch || (keepOld ? prev.branch : '') || '', until: a.until || (keepOld ? prev.until : '') || '',
      since: keepOld ? prev.since : new Date().toISOString(), expires: new Date(Date.now() + hours * 3600e3).toISOString() };
    fs.writeFileSync(file, JSON.stringify(c, null, 1));
    if (keepOld) say(`kept from your earlier claim: ${prev.files.filter((f) => !files.includes(f)).join(', ') || 'nothing else'}`);
    if (released.length) say(`RELEASED (no longer claimed by ${a.session}): ${released.join(', ')}`);
    say(`CLAIM ${c.session} · branch ${c.branch || '-'} · IDs ${c.ids.join(',') || '-'} · files: ${all.join(', ')} · until ${c.until || c.expires}`);
    return `claim ${all.length} file(s)`;
  });
}
export function cmdRelease(ctx, a) {
  if (!a.session) refuse('usage: release --session <name>');
  const p = path.join(claimDir(ctx.root), `${safeName(a.session)}.json`);
  if (!exists(p)) refuse(`no claim for ${a.session}`);
  fs.rmSync(p);
  return `release ${a.session}`;
}
export function cmdClaims(ctx) {
  const all = liveClaims(claimDir(ctx.root));
  for (const c of all) say(`${c.session} · ${c.branch || '-'} · IDs ${c.ids.join(',') || '-'} · files: ${c.files.join(', ')} · until ${c.until || c.expires}`);
  return `claims ${all.length}`;
}

