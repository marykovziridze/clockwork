// guard-bash source: Registry writes and the paths the guards depend on (resolved, globbed, patched). Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { offloadState } from './context.mjs';
import { PS_WRITERS } from './powershell.mjs';
import { git, parseGit } from './git.mjs';
import { S } from './production-helpers.mjs';
import { INLINE_FLAG } from './production-verdict.mjs';
import { REGISTRY_FILE } from './git-checks.mjs';

// Hard rule 3: registry files are written only by registry.mjs (under its lock). A shell write onto one (redirect,
// sed -i, perl -i, awk -i inplace, tee, cp/rsync/dd onto it, mv from or onto it, rm, inline python/node code that
// writes it) is asked about by day and denied overnight. Returns the file, or null.
const WRITERS = { tee: 'all', cp: 'last', mv: 'all', install: 'last', rsync: 'last', ditto: 'last', rm: 'all', unlink: 'all', truncate: 'all',
  sed: 'inplace', gsed: 'inplace', perl: 'inplace', awk: 'awk', gawk: 'awk', dd: 'of' };
export const REG_NAME_IN_CODE = /[\w./~-]*\b(?:TASKS|CLIENT|CLIENT-REQUESTS|FACTS|MEETING-LOG|OPEN-ASKS|APPROVAL-QUEUE|DOC-MAP|ROUTING)(?:-ARCHIVE)?\.md\b/;
const CODE_WRITES = /open\s*\([^)]*,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+]|\.write_text\s*\(|\.write_bytes\s*\(|\bwrite(?:File|FileSync)?\s*\(|\bappendFile(?:Sync)?\s*\(|\b(?:unlink|rename|remove|truncate|rmSync|move|copy(?:file|2)?|copyFileSync)\s*\(|\bFile\.write|\bBun\.write/;
// extra = other registry file names this project's clockwork.json idPrefixes names (solo mode: DECISIONS.md).
export function registryWrite(e, cwd, regDirName = '.claude', extra = new Set()) {
  const isReg = (p) => {
    if (!p || /[$`]/.test(p)) return null;
    const abs = path.resolve(e.vdir || cwd || process.cwd(), p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);
    const d = path.basename(path.dirname(abs));
    return (REGISTRY_FILE.test(path.basename(abs)) || extra.has(path.basename(abs))) && (d === '.claude' || d === path.basename(regDirName)) ? p : null;
  };
  for (const r of e.redirs || []) if (/^(>|>>|>\||&>|&>>|\d>|\d>>)$/.test(r.op) && isReg(r.target)) return r.target;
  const bn = path.basename(String(e.prog || '')), how = WRITERS[bn] || (e.ps && PS_WRITERS[bn]);
  const flags = INLINE_FLAG[bn.replace(/[\d.]+$/, '')];
  if (flags) { // python3 -c "open('.claude/TASKS.md','w')…", node -e "fs.writeFileSync('.claude/TASKS.md', …)"
    const i = e.args.findIndex((x) => flags.includes(x)), code = i >= 0 ? e.args[i + 1] || '' : '';
    const m = REG_NAME_IN_CODE.exec(code) || [...extra].map((n) => new RegExp(`[\\w./~-]*\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).exec(code)).find(Boolean);
    if (m && CODE_WRITES.test(code)) return m[0];
  }
  if (!how) return null;
  const files = e.args.filter((x) => !x.startsWith('-'));
  if (how === 'of') return e.args.map((x) => (x.startsWith('of=') ? isReg(x.slice(3)) : null)).find(Boolean) || null;
  if (how === 'awk') return e.args.some((x, k) => (x === '-i' && e.args[k + 1] === 'inplace') || x === '-iinplace' || x === '--include=inplace') ? files.map(isReg).find(Boolean) || null : null;
  if (how === 'inplace') return e.args.some((x) => /^-[a-zA-Z]*i/.test(x) || x.startsWith('--in-place')) ? files.map(isReg).find(Boolean) || null : null;
  if (how === 'last') return isReg(files[files.length - 1]);
  return files.map(isReg).find(Boolean) || null;
}
// Overnight: a shell write onto anything the guards depend on (A-16; verify-g1 N1, N2). The guards are the only thing
// standing between an unattended session and a production deploy; a session that changes them, the module they import
// (.claude/tools/registry.mjs), the settings that wire them or the clockwork.json they read could switch them off.
// So could one that rewrites what the night's rules are decided from: the task records (.claude/.state/tasks/) and the
// night's journal and marks (.claude/.state/night/), which only registry.mjs and the hooks write. And the agent files
// (.claude/agents/): a file named verifier there decides what the agent whose reports close tasks is told to do.
// Paths are RESOLVED, not spelled: relative to the command's folder (cd tracked), $PWD/$HOME/$CLAUDE_PROJECT_DIR/~
// filled in, globs expanded on disk, symlinks followed, letter case ignored where the disk ignores it (macOS, Windows).
// Then ANY command that names such a path is a write unless it is a known reader (cat, ls, grep, git diff/add/commit,
// cp FROM it, running the kit's own tools …). Also caught: a variable, for-list or pipe that carries a guard path into
// a writer (f=…; rm "$f", ls … | xargs rm), a patch (git apply, git am, patch) whose file names a guard path (a patch
// read from a pipe cannot be checked and is refused), recursive deletes of a folder that holds .claude (rm -rf .,
// find . -name '*.mjs' -delete, git clean -dx), and inline code (node -e, python -c) that writes a guard path.
const CI_FS = process.platform === 'darwin' || process.platform === 'win32';
const GUARD_PATH = new RegExp(String.raw`(^|/)\.claude/(hooks|tools|agents)(/.*)?$|(^|/)\.claude/[^/]*settings[^/]*\.json$|(^|/)\.claude/clockwork\.json$|(^|/)\.codex/hooks\.json$|(^|/)\.(claude|codex)$|(^|/)\.claude/\.state(/overnight[^/]*|/(tasks|night)(/.*)?)?$`, CI_FS ? 'i' : '');
const fold = (p) => (CI_FS ? p.toLowerCase() : p);
const slashes = (p) => p.split(path.sep).join('/').replace(/\\/g, '/').replace(/(.)\/+$/, '$1');
// The real path of the longest part that exists, plus the rest (a symlinked folder resolves to its target).
function realish(abs) {
  const tail = [];
  for (let head = abs; ;) {
    try { const r = fs.realpathSync(head); return tail.length ? path.join(r, ...tail.reverse()) : r; } catch { /* go up */ }
    const up = path.dirname(head);
    if (up === head) return abs;
    tail.push(path.basename(head)); head = up;
  }
}
const VAR_TEXT = /\$\{…\}|\$\(\(…\)\)|\$\(…\)|`…`|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\$[0-9@*#?!$-]/g;
export const hasVar = (s) => /[$`]/.test(s);
// A set in a file name pattern, read as the shell does: [!a] and [^a] mean "not a", and a "]" right after the start is
// an ordinary member. One JavaScript would read differently ([[:alpha:]], []g], [z-ag]) counts as any one character,
// which can only match more; a "[" that opens no set (grep "foo[" file) is an ordinary character.
// Read by hand, sign by sign: a pattern for it took minutes on "[:[:[:…". Longer than any file name: it matches all.
function globSegRe(seg) {
  const flags = CI_FS ? 'i' : '', plain = (s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.');
  if (seg.length > 1000) return /^/;
  let out = '', from = 0;
  for (let i = seg.indexOf('['); i >= 0; i = seg.indexOf('[', Math.max(from, i + 1))) {
    const not = /[!^]/.test(seg[i + 1] || ''), start = i + (not ? 2 : 1);
    let j = seg[start] === ']' ? start + 1 : start; // the closing "]", past any [:class:] inside
    while (j < seg.length && seg[j] !== ']') { const end = seg[j] === '[' && /[:.=]/.test(seg[j + 1] || '') ? seg.indexOf(`${seg[j + 1]}]`, j + 2) : -1; j = end > 0 ? end + 2 : j + 1; }
    if (j >= seg.length) continue; // opens no set
    const text = seg.slice(start, j);
    let set = '.';
    if (!/[[\]\\]/.test(text)) { const s = `[${not ? '^' : ''}${text}]`; try { new RegExp(s); set = s; } catch { /* any one character */ } }
    out += plain(seg.slice(from, i)) + set; from = j + 1;
  }
  return new RegExp(`^${out}${plain(seg.slice(from))}$`, flags);
}
// Glob expansion on disk (as the shell would: a leading "." is matched only by a pattern that starts with ".").
function globExpand(abs) {
  const parts = slashes(abs).split('/');
  let cur = [parts[0] === '' ? '/' : `${parts[0]}/`];
  for (const seg of parts.slice(1)) {
    if (!seg) continue;
    const next = [];
    if (/[*?[]/.test(seg)) {
      const re = globSegRe(seg);
      for (const d of cur) { let names = []; try { names = fs.readdirSync(d); } catch { /* none */ } for (const nm of names) if ((seg[0] === '.' || nm[0] !== '.') && re.test(nm)) next.push(path.join(d, nm)); }
    } else for (const d of cur) next.push(path.join(d, seg));
    cur = next.slice(0, 500);
    if (!cur.length) break;
  }
  return cur;
}
// Every absolute spelling of one word: [abs] or the glob's matches; variables we know are filled in, others become a
// stand-in folder, so "$X/.claude/hooks/a.mjs" still names a guard file and "$f" alone names nothing (see taint).
export function spellings(word, dir, ctx) {
  let s = String(word);
  const known = { PWD: dir, HOME: os.homedir(), CLAUDE_PROJECT_DIR: ctx.projectDir || ctx.cwd };
  s = s.replace(/^~(?=\/|$)/, os.homedir()).replace(/\$\{?(PWD|HOME|CLAUDE_PROJECT_DIR)\}?(?![A-Za-z0-9_])/g, (m, v) => known[v] || m);
  if (hasVar(s)) {
    const t = s.replace(VAR_TEXT, '\u0000');
    const abs = t.startsWith('\u0000') ? `/__var__${t.slice(1)}` : path.resolve(dir, t);
    return [slashes(abs.replace(/\u0000/g, '__var__'))];
  }
  const abs = path.resolve(dir, s);
  return /[*?[]/.test(s) ? globExpand(abs) : [abs];
}
export const isGuardAbs = (abs) => GUARD_PATH.test(slashes(abs)) || GUARD_PATH.test(slashes(realish(abs)));
// The folders whose recursive removal takes the guards with them: the project's .claude and .codex and every parent.
const guardRoots = (ctx) => [path.join(ctx.projectDir || ctx.cwd, '.claude'), path.join(ctx.projectDir || ctx.cwd, '.codex')].map((p) => fold(slashes(realish(p))));
export const holdsGuards = (abs, ctx) => { const a = fold(slashes(realish(abs))); return guardRoots(ctx).some((r) => r.startsWith(a === '/' ? '/' : `${a}/`)); };
// Words worth resolving in one argument: the argument, a value after "=", the value glued to a short option (-o<file>).
function argWords(a) {
  const out = [a];
  const eq = a.indexOf('=');
  if (eq > 0) out.push(a.slice(eq + 1));
  const m = /^-[A-Za-z]+([^A-Za-z=-].*)$/.exec(a);
  if (m) out.push(m[1]);
  return out;
}
// The guard path one argument names (as given), or null.
export function guardArg(a, dir, ctx) {
  if (a == null || a === '') return null;
  for (const w of argWords(a)) if (w && spellings(w, dir, ctx).some(isGuardAbs)) return w;
  return null;
}
export const SHELL_READERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'ls', 'stat', 'file', 'diff', 'cmp', 'md5',
  'md5sum', 'shasum', 'sha1sum', 'sha256sum', 'sha512sum', 'cksum', 'b2sum', 'readlink', 'realpath', 'basename', 'dirname', 'test', '[', '[[', 'echo', 'printf',
  'jq', 'bat', 'tree', 'du', 'xxd', 'od', 'hexdump', 'strings', 'uniq', 'cut', 'tr', 'column', 'nl', 'fold', 'comm', 'join', 'paste', 'tac', 'rev', 'cd', 'pushd',
  'popd', 'source', '.', 'true', ':', 'pwd', 'for', 'select', 'case', 'in', 'while', 'until', 'export', 'local', 'declare', 'typeset', 'readonly', 'read',
  'type', 'which', 'whereis', 'printenv', 'date', 'diff3', 'sdiff', 'zcat', 'gzcat', 'mkdir', 'sort', 'awk', 'gawk', 'sed', 'gsed', 'cp', 'install', 'rsync',
  'ditto', 'scp', 'tar', 'zip', 'git', 'gh', 'claude', 'brctl']);
export const PS_READERS = new Set(['get-content', 'gc', 'type', 'select-string', 'sls', 'get-item', 'gi', 'get-childitem', 'gci', 'dir', 'test-path', 'resolve-path', 'rvpa',
  'get-filehash', 'measure-object', 'measure', 'write-output', 'write', 'write-host', 'format-hex', 'fhx', 'split-path', 'join-path', 'convertfrom-json',
  'compare-object', 'get-acl', 'get-itemproperty', 'gp', 'import-csv', 'select-object', 'where-object', 'sort-object', 'format-list', 'fl', 'format-table', 'ft',
  'out-string', 'out-host', 'out-null', 'get-location', 'gl', 'pop-location', 'copy-item', 'cpi', 'copy']);
export const GIT_READS = new Set([...PURE_GIT_LIST(), 'add', 'commit', 'check-ignore', 'check-attr', 'ls-tree', 'fetch', 'branch', 'tag', 'remote', 'config', 'push',
  'notes', 'reflog', 'var', 'help', 'version', 'init', 'worktree', 'hash-object', 'count-objects', 'fsck', 'archive', 'bundle', 'format-patch', 'range-diff']);
export function PURE_GIT_LIST() { return ['log', 'status', 'diff', 'show', 'rev-parse', 'rev-list', 'ls-files', 'ls-remote', 'merge-base', 'cat-file', 'describe', 'shortlog', 'blame', 'grep', 'diff-tree', 'show-ref']; }
export const GUARD_CODE_WRITES = new RegExp(`${CODE_WRITES.source}|\\b(?:rm|rmdir|rmdirSync|rmtree|chmod(?:Sync)?|chown(?:Sync)?|symlink(?:Sync)?|link(?:Sync)?|cp(?:Sync)?|copytree|utimes(?:Sync)?|createWriteStream|Set-Content|Remove-Item|Out-File)\\s*\\(|\\bos\\.(?:remove|unlink|rmdir|rename|replace|symlink|chmod|truncate)\\b|\\bshutil\\.|\\bFile\\.(?:Delete|Move|Copy|Replace|Write)`);
// Path-like strings inside code or text: quoted literals and bare words that mention .claude/ or .codex/.
export function codePaths(code) {
  const out = [];
  for (const m of String(code).matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)) out.push(m[2].replace(/\\\\/g, '/').replace(/\\(?=.)/g, '/'));
  for (const m of String(code).matchAll(/[\w./~$:\\-]*\.(?:claude|codex)(?:[\\/][\w.*?-]*)*/gi)) out.push(m[0].replace(/\\/g, '/'));
  return out;
}
// Patch files: the paths a unified or git diff touches (a/ b/ prefixes tried both stripped and kept).
export function patchPaths(text) {
  const out = [];
  for (const m of String(text).matchAll(/^(?:\+\+\+|---) ("?)([^\t\n"]+)\1/gm)) out.push(m[2]);
  for (const m of String(text).matchAll(/^diff --git "?a\/(\S+?)"? "?b\/(\S+?)"?$/gm)) out.push(m[1], m[2]);
  for (const m of String(text).matchAll(/^(?:rename|copy) (?:from|to) (.+)$/gm)) out.push(m[1]);
  return out.filter((p) => p !== '/dev/null').flatMap((p) => [p, p.replace(/^[^/]+\//, '')]);
}
export function patchTouchesGuard(e, ctx, dir) {
  const bn = e.prog;
  const g = bn === 'git' ? parseGit(e.args) : null;
  let rest = g ? g.rest : e.args;
  const texts = [];
  let named = 0;
  for (const r of e.redirs || []) {
    if ((r.op === '<<' || r.op === '<<-') && r.body != null) { texts.push(r.body); named++; }
    else if (r.op === '<<<') { texts.push(r.target); named++; }
    else if (r.op === '<' && r.target) { named++; if (hasVar(r.target)) return { why: `${r.target} (a patch file in a variable)` }; texts.push(readSmall(path.resolve(dir, r.target))); }
  }
  const files = [];
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k];
    if (bn === 'patch' && (a === '-i' || a === '--input')) { files.push(rest[++k]); continue; }
    if (bn === 'patch' && a.startsWith('--input=')) { files.push(a.slice(8)); continue; }
    if (bn === 'patch' && /^-i./.test(a)) { files.push(a.slice(2)); continue; }
    if (bn === 'patch' && (a === '-o' || a === '--output' || a === '-d' || a === '--directory' || a === '-p' || a === '-D' || a === '-r' || a === '-B' || a === '-z')) { k++; continue; }
    if (a === '-' || a.startsWith('-')) continue;
    files.push(a);
  }
  if (bn === 'patch') { // patch [options] [originalfile [patchfile]]
    const pos = files.filter(Boolean);
    const hasInput = rest.some((a) => a === '-i' || a === '--input' || a.startsWith('--input=') || /^-i./.test(a));
    if (!hasInput && pos.length) { if (guardArg(pos[0], dir, ctx)) return { hit: pos[0] }; files.splice(0, files.length, ...pos.slice(1)); }
  }
  for (const f of files.filter(Boolean)) {
    if (hasVar(f)) return { why: `${f} (a patch file in a variable)` };
    const t = readSmall(path.resolve(dir, f));
    if (t === null) continue; // not there: the command fails on its own
    if (t === false) return { why: `${f} could not be read` };
    texts.push(t); named++;
  }
  if (!named && !files.length) return { why: 'a patch read from a pipe or standard input' };
  for (const t of texts) {
    if (t === false) return { why: 'the patch file could not be read' };
    const hit = patchPaths(t || '').find((p) => guardArg(p, dir, ctx));
    if (hit) return { hit };
  }
  return null;
}
// null = missing, false = there but unreadable or offloaded, else the first 2 MB.
export function readSmall(p) {
  const st = offloadState(p);
  if (st === 'missing') return null;
  if (st !== 'local') return false;
  try { const fd = fs.openSync(p, 'r'); const buf = Buffer.alloc(2 * 1024 * 1024); const n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd); return buf.toString('utf8', 0, n); } catch { return false; }
}
export const recursiveFlag = (args, ps) => args.some((a) => (ps ? /^-r(e(c(u(r(s(e)?)?)?)?)?)?$/i.test(a) : /^-[A-Za-z]*[rR][A-Za-z]*$/.test(a) || a === '--recursive'));
const FIND_ACTS = new Set(['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls']);
// find with a deleting or running action: does it reach a guard file?
export function findReachesGuard(e, ctx, dir) {
  if (!e.args.some((a) => FIND_ACTS.has(a))) return null;
  const starts = []; let k = 0;
  while (k < e.args.length && !/^[-(!]/.test(e.args[k])) starts.push(e.args[k++]);
  if (!starts.length) starts.push('.');
  const names = [], paths = [];
  for (let j = 0; j < e.args.length; j++) {
    if (e.args[j] === '-name' || e.args[j] === '-iname') names.push(e.args[j + 1] || '');
    if (/^-i?(path|wholename|regex)$/.test(e.args[j])) paths.push(e.args[j + 1] || '');
  }
  for (const s of starts) {
    const hit = guardArg(s, dir, ctx);
    if (hit) return hit;
    if (!spellings(s, dir, ctx).some((a) => holdsGuards(a, ctx))) continue;
    if (!names.length && !paths.length) return s;
    const root = ctx.projectDir || ctx.cwd;
    const guardFiles = [];
    for (const sub of ['hooks', 'tools']) { try { for (const nm of fs.readdirSync(path.join(root, '.claude', sub))) guardFiles.push(`.claude/${sub}/${nm}`); } catch { /* none */ } }
    guardFiles.push('.claude/settings.json', '.claude/settings.local.json', '.claude/overnight-settings.json', '.claude/clockwork.json', '.codex/hooks.json', '.claude', '.claude/hooks', '.claude/tools');
    const nameHit = names.some((g) => guardFiles.some((f) => globSegRe(g).test(path.posix.basename(f))));
    const pathHit = paths.some((g) => /claude|codex/i.test(g) || guardFiles.some((f) => globSegRe(g).test(`./${f}`) || globSegRe(g).test(`${s.replace(/\/+$/, '')}/${f}`)));
    if (nameHit || pathHit) return `${s} (${[...names, ...paths].join(', ')})`;
  }
  return null;
}
