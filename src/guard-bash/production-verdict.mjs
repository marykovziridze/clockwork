// guard-bash source: Production verdicts: the table, effect words, deploy scripts, uploads and remote writes. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build-guard.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { offloadState } from './context.mjs';
import { R, git } from './git.mjs';
import { PNPM_SAFE, S, YARN_SAFE, posOf, prod, scriptsAt } from './production-helpers.mjs';
import { PRODUCTION_TABLE, TABLE_PROGS } from './production-table.mjs';
import { PS_READERS, SHELL_READERS } from './guard-paths.mjs';
import { evaluate } from './evaluate.mjs';
import { write } from './main.mjs';

const TABLE_BY_PROG = new Map(PRODUCTION_TABLE.flatMap((r) => r.progs.map((p) => [p, r])));
// The table's verdict on one command: null (no row), or { cls: 'safe' | 'prod' | 'unknown', why, nightOnly, unverified,
// row }. `unknown`: the row has no positive knowledge of this sub-command (see the note above the table).
export function tableVerdict(e, env = {}) {
  const row = TABLE_BY_PROG.get(e.prog);
  if (!row) return null;
  if (e.ps && e.prog === 'sls') return null; // in PowerShell sls is Select-String
  let scripts;
  const v = row.check(e.args, { isProdBranch: () => true, wpConfigSsh: () => false, ...env, prog: e.prog,
    scripts: () => (scripts === undefined ? (scripts = scriptsAt(e.vdir || env.cwd)) : scripts),
    assign: (k) => { const a = (e.assigns || []).find((x) => x.startsWith(`${k}=`)); return a === undefined ? undefined : a.slice(k.length + 1); } });
  return v ? { ...v, row } : { cls: 'unknown', row };
}
// Source 3, overnight only: a tool the table does not know, with an effect word among its first three words.
// Left out on purpose: migrate (rails db:migrate, alembic and prisma migrate dev run against the local database), git
// (its own rule), flags (cargo build --release is not a release), and programs that only read or handle files.
// A word counts whole or as one of its ":" or "-" parts (mkdocs gh-deploy, hosting:disable); the program name counts
// by its "-" parts too (npx semantic-release).
const EFFECT_WORD = /^(deploy|publish|release|promote|rollback|apply|destroy|upload|push)$/;
export const effectIn = (w) => w.split(/[:-]/).some((part) => EFFECT_WORD.test(part));
const RUNNER_LOCAL = new Set(['run', 'run-script', 'test', 't', 'install', 'i', 'add', 'ci', 'remove', 'rm', 'uninstall', 'update', 'up', 'upgrade', 'exec', 'x', 'dlx',
  'create', 'init', 'build', 'start', 'dev', 'why', 'ls', 'list', 'outdated', 'audit', 'link', 'pack', 'version', 'view', 'info', 'config', 'cache', 'help']);
const NO_EFFECT = new Set(['git', 'make', 'just', 'find', 'touch', 'mkdir', 'rm', 'rmdir', 'mv', 'cp', 'ln', 'chmod', 'chown', 'open', 'code', 'vim', 'vi', 'nano', 'emacs',
  'sed', 'awk', 'tee', 'curl', 'wget', 'http', 'https', 'xh', 'ssh', 'scp', 'rsync', 'sleep', 'kill', 'pkill', 'ps', 'lsof', 'man', 'help', 'claude', 'brctl', 'xargs',
  'node', 'python', 'python3', 'ruby', 'perl', 'php', 'deno', 'bash', 'sh', 'zsh', 'pwsh', 'powershell', 'cmd', 'write-output', 'write-host', 'select-string', 'pytest', 'jest', 'vitest', 'mocha', 'tsc', 'eslint', 'prettier']);
export function effectWord(e) {
  if (!e.prog || TABLE_PROGS.has(e.prog) || NO_EFFECT.has(e.prog) || SHELL_READERS.has(e.prog) || (e.ps && PS_READERS.has(e.prog)) || INTERP.has(e.prog.replace(/[\d.]+$/, ''))) return null;
  if (/\.(sh|py|js|mjs|cjs|ts|rb|php|pl)$/.test(e.prog)) return null; // a script run by name: isDeployScript reads its name
  if (effectIn(e.prog) && !/^(git|gh)-/.test(e.prog)) return `"${e.prog}", a tool named for publishing that Clockwork has no rule for`;
  const first = e.args.slice(0, 3).filter((x) => !x.startsWith('-'));
  if (RUNNERS.has(e.prog) && RUNNER_LOCAL.has(first[0])) return null;
  const w = first.find(effectIn);
  return w ? `"${w}" on ${e.prog}, a tool Clockwork has no rule for` : null;
}
// By day, a table tool's sub-command the row does not know asks only when its words hold an effect word.
export function unknownEffect(e) {
  const w = posOf(e.args).slice(0, 3).find(effectIn);
  return w ? `"${w}" on ${e.prog}, a sub-command Clockwork's table does not know` : null;
}

export const INTERP = new Set(['python', 'node', 'bash', 'sh', 'zsh', 'php', 'ruby', 'perl', 'deno', 'bun', 'tsx', 'ts-node']);
export const RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
// Built-in sub-commands of the package managers: such a word is not a package.json script name.
export const RUNNER_BUILTIN = { pnpm: PNPM_SAFE, yarn: YARN_SAFE, bun: S('install', 'i', 'add', 'a', 'remove', 'rm', 'run', 'test', 'x', 'build', 'init', 'create', 'c', 'pm', 'upgrade', 'link', 'unlink', 'outdated', 'update', 'publish', 'patch', 'audit', 'info', 'exec', 'repl', 'why') };
// A script named for deploying (deploy-theme-ftp.py, deploy_rooms_guarded.py, ./deploy.sh, npm run deploy:prod).
const SCRIPT_LANGS = new Set(['node', 'python', 'bun', 'deno', 'ruby', 'tsx', 'ts-node', 'php', 'perl']);
export function isDeployScript(e) {
  const bn = (w) => path.basename(String(w || ''));
  if (/deploy/i.test(bn(e.prog))) return true;
  const lang = bn(e.prog).replace(/[\d.]+$/, '');
  if (INTERP.has(lang)) {
    const pos = e.args.filter((a) => !a.startsWith('-'));
    if ((lang === 'deno' || lang === 'bun') && pos[0] === 'run') pos.shift();
    const s = bn(pos[0]);
    if (/deploy/i.test(s)) return true;
    // Release blocker 5: the script argument (never the program: lsb_release) of a language interpreter, by whole word
    if (SCRIPT_LANGS.has(lang) && /(?:^|[^a-z])(?:release|publish|ship|prod)(?![a-z])/i.test(s) && !/preview|staging|dev\b/i.test(s)) return true;
  }
  if (RUNNERS.has(e.prog)) {
    const name = runnerScript(e);
    if (name && /deploy|release|publish/i.test(name) && !/preview|staging|dev\b/i.test(name)) return true;
  }
  return false;
}
// Release blocker 5, overnight only: inline code (node -e, python -c …) cannot be read as a shell command, but the
// commands it starts are usually string literals. Each literal is judged as a command line by the same rules
// (the production table, runners, scripts named for deploying); a literal that holds an effect word counts too,
// except a git or gh command, which has its own rules. Code identifiers (a.push) are not read.
const INLINE_LANGS = new Set(['node', 'python', 'bun', 'deno', 'ruby']);
export function inlineDeploy(e, ctx, depth = 0) {
  const lang = path.basename(String(e.prog || '')).replace(/[\d.]+$/, '');
  if (!INLINE_LANGS.has(lang) || depth > 2) return null;
  const i = e.args.findIndex((x) => INLINE_FLAG[lang].includes(x));
  const code = i >= 0 ? e.args[i + 1] || '' : '';
  for (const m of code.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
    const lit = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (!/^[\w.\/~@-]/.test(lit) || lit.length > 2000) continue;
    const sub = evaluate(lit, { ...ctx, inlineDepth: depth + 1 });
    if (sub.findings.some((f) => f.deny)) return `inline ${lang} code that runs "${lit}"`;
    const words = lit.split(/\s+/);
    if (!/^(git|gh)$/.test(path.basename(words[0])) && words.some(effectIn)) return `inline ${lang} code with "${lit}" (an effect word)`;
  }
  return null;
}
// The package.json script a package-manager command runs (npm run x, npm test, pnpm x, yarn x, bun run x), or null.
export function runnerScript(e) {
  const a = posOf(e.args, ['--prefix', '-C', '--dir', '--cwd', '-w', '--workspace', '--filter', '-F', '--workspace-dir']);
  if (a[0] === 'run' || a[0] === 'run-script') return a[1] || null;
  if (e.prog === 'npm') return ['test', 't', 'tst', 'start', 'stop', 'restart'].includes(a[0]) ? ({ t: 'test', tst: 'test' }[a[0]] || a[0]) : null;
  if (e.prog === 'pnpm' && ['test', 't', 'tst', 'start'].includes(a[0])) return ({ t: 'test', tst: 'test' }[a[0]] || a[0]);
  if (e.prog === 'yarn' && ['test', 'start'].includes(a[0])) return a[0];
  if (e.prog === 'bun' && a[0] && (/[/\\]|\.(m?[jt]sx?|c[jt]s)$/.test(a[0]))) return null; // bun <file> runs a file
  return a[0] && !RUNNER_BUILTIN[e.prog]?.has(a[0]) && !['publish', 'npm', 'workspace', 'workspaces', 'changeset'].includes(a[0]) ? a[0] : null;
}
// Overnight only: a script not named for deploying can still upload to a live server (an FTP patch script, a REST
// push). The script file is read (first 512 KB) and judged by what it does. Returns the reason, or null.
const UPLOAD_SIGNS = [
  [/\bstorbinary\s*\(|\bFTP_TLS\b|\bftplib\b/, 'an FTP upload'],
  [/\bparamiko\b|\bpysftp\b|^\s*(?:lftp|sftp|scp)\s|\brsync\b[^\n]*\s[\w.-]+@[\w.-]+:/m, 'an SFTP/SCP/rsync upload'],
  [/\bcurl\b[^\n]*(?:\s-T\s|--upload-file)/, 'a curl upload'],
  [/['"\s/]deploy[\w.-]*\.(?:py|sh|js|mjs|php|rb)\b/i, 'a call to a deploy script'],
  // Each option's argument may not start with "-", so a line has one way to match: no exponential backtracking on a
  // crafted line of many options (cross-check A-17: 37 tokens took 8 s before, past the hook timeout).
  [/^[ \t]*(?:\w+=\S*[ \t]+)*ssh[ \t]+(?:-\S+[ \t]+(?:[^\s-]\S*[ \t]+)?)*[\w.-]*@?[\w.-]+[ \t]+\S/m, 'an ssh remote command'],
];
const REST_WRITE = /\brequests\.(?:post|put|patch|delete)\s*\(|method\s*[=:]\s*['"](?:POST|PUT|PATCH|DELETE)['"]|\s-X\s*(?:POST|PUT|PATCH|DELETE)\b/;
// The script file an interpreter runs (python3 x.py, bash up.sh …), resolved; null when no interpreter is named in
// front of it (./up.sh run by name is not read: a limit WHY.md states).
function scriptOf(e, cwd) {
  if (!INTERP.has(path.basename(String(e.prog || '')).replace(/[\d.]+$/, ''))) return null;
  const arg = e.args.find((a) => !a.startsWith('-'));
  return arg ? path.resolve(e.vdir || cwd || process.cwd(), arg) : null;
}
// Overnight: that script, when iCloud has offloaded it (never read: evaluate() denies the command, see R.offloadedScript).
export function offloadedScript(e, cwd) {
  const p = scriptOf(e, cwd);
  return p && offloadState(p) === 'offloaded' ? p : null;
}
export function uploadingScript(e, cwd) {
  const p = scriptOf(e, cwd);
  if (!p || offloadState(p) === 'offloaded') return null;
  const arg = e.args.find((a) => !a.startsWith('-'));
  let text;
  try {
    const fd = fs.openSync(p, 'r'); const buf = Buffer.alloc(512 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
    text = buf.toString('utf8', 0, n);
  } catch { return null; }
  for (const [re, what] of UPLOAD_SIGNS) if (re.test(text)) return `${path.basename(arg)} contains ${what}`;
  if (/wp-json/.test(text) && REST_WRITE.test(text)) return `${path.basename(arg)} writes through the WordPress REST API`;
  return null;
}
// Overnight only: an upload typed as a command, not inside a script. Returns what it is, or null.
const LOCAL_HOST = /^(?:localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0|[\w.-]+\.(?:local|test|localhost))$/i;
const hostOf = (u) => { const m = /^[a-z][\w+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]*\]|[^/:?#]+)/i.exec(u); return m ? m[1] : null; };
const REMOTE_TARGET = /^(?:[\w.-]+@)?[\w.-]+:(?!\/\/)/; // user@host:path or host:path (rsync, scp)
export function directUpload(e) {
  const a = e.args, bn = path.basename(String(e.prog || ''));
  if (bn === 'curl') {
    const urls = a.filter((x) => /^[a-z][\w+.-]*:\/\//i.test(x)), remote = urls.some((u) => { const h = hostOf(u); return h && !LOCAL_HOST.test(h); });
    if (!remote) return null;
    if (a.some((x) => x === '-T' || x === '--upload-file' || /^-T./.test(x) || x.startsWith('--upload-file='))) return 'a curl upload';
    if (/^(?:s?ftp|scp|sftp):/i.test(urls[0] || '')) return 'an FTP upload';
    const method = a.some((x, k) => (x === '-X' || x === '--request') && /^(POST|PUT|PATCH|DELETE)$/i.test(a[k + 1] || '')) || a.some((x) => /^-X(POST|PUT|PATCH|DELETE)$/i.test(x) || /^--request=(POST|PUT|PATCH|DELETE)$/i.test(x));
    const data = a.some((x) => /^(-d|-F|--data(-raw|-binary|-urlencode)?|--form|--json)(=|$)/.test(x) || /^-[dF]./.test(x));
    if ((method || data) && urls.some((u) => /\/wp-json\/|xmlrpc\.php/i.test(u))) return 'a WordPress REST/XML-RPC write';
    return remoteWrite(e);
  }
  if (['scp', 'sftp', 'lftp', 'ftp', 'ncftpput'].includes(bn)) return `${bn} (a file transfer to another machine)`;
  if (bn === 'rsync' && a.some((x) => !x.startsWith('-') && (REMOTE_TARGET.test(x) || /^rsync:\/\//.test(x)))) return 'rsync to a remote host';
  if (bn === 'wp' && a.some((x) => /^--ssh(=|$)/.test(x) || /^--http(=|$)/.test(x) || /^@[\w.-]+$/.test(x))) return 'WP-CLI on a remote site (--ssh, --http or @alias)';
  if ((bn === 'make' || bn === 'just') && a.some((x) => !x.startsWith('-') && !x.includes('=') && /deploy|release|publish/i.test(x) && !/preview|staging|dev\b/i.test(x))) return `a ${bn} target named for deploying`;
  return remoteWrite(e);
}
// Round 3: typed commands that change another machine without an upload word: a remote command over ssh (a WordPress
// deploy by `git pull` on the server), curl form/data/method writes, wget --post-*, HTTPie writes, and inline code
// (python -c, node -e, php -r …) that uploads or sends a POST/PUT/PATCH/DELETE to a remote URL.
const SSH_ARG = new Set(['-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w', '-B', '-P']);
const WRITE_METHOD = /^(POST|PUT|PATCH|DELETE)$/i;
const remoteUrl = (x) => { const h = /^[a-z][\w+.-]*:\/\//i.test(x) ? hostOf(x) : null; return !!h && !LOCAL_HOST.test(h); };
export const INLINE_FLAG = { python: ['-c'], node: ['-e', '--eval', '-p', '--print'], bun: ['-e', '--eval'], deno: ['eval'], php: ['-r'], ruby: ['-e'], perl: ['-e', '-E'], bash: ['-c'], sh: ['-c'], zsh: ['-c'] };
function remoteWrite(e) {
  const a = e.args, bn = path.basename(String(e.prog || ''));
  if (bn === 'ssh' || bn === 'mosh') {
    let k = 0; while (k < a.length && a[k].startsWith('-')) { if (SSH_ARG.has(a[k])) k++; k++; }
    const host = (a[k] || '').replace(/^[^@]*@/, '');
    if (host && !LOCAL_HOST.test(host) && !/^(github\.com|gitlab\.com|bitbucket\.org|ssh\.dev\.azure\.com)$/i.test(host)) return `${bn} to ${host}${a.length > k + 1 ? ' running a remote command' : ''} (it can change the live server)`;
    return null;
  }
  if (bn === 'curl' && a.some(remoteUrl)) {
    const method = a.some((x, k) => (x === '-X' || x === '--request') && WRITE_METHOD.test(a[k + 1] || '')) || a.some((x) => /^-X(POST|PUT|PATCH|DELETE)$/i.test(x) || /^--request=(POST|PUT|PATCH|DELETE)$/i.test(x));
    const data = a.some((x) => /^(-d|-F|--data(-raw|-binary|-urlencode|-ascii)?|--form(-string)?|--json)(=|$)/.test(x) || /^-[dF]./.test(x));
    if (method || data) return 'a curl write (form, data or a POST/PUT/PATCH/DELETE) to a remote host';
  }
  if (bn === 'wget' && a.some(remoteUrl) && a.some((x) => /^--post-(data|file)(=|$)/.test(x) || /^--method=(POST|PUT|PATCH|DELETE)$/i.test(x) || /^--body-(data|file)(=|$)/.test(x))) return 'a wget write to a remote host';
  if (['http', 'https', 'xh', 'xhs'].includes(bn)) {
    const pos = a.filter((x) => !x.startsWith('-'));
    const url = pos.find((x) => /^[a-z][\w+.-]*:\/\//i.test(x) || /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(x) || /^:\d/.test(x)) || '';
    const host = hostOf(/^[a-z][\w+.-]*:\/\//i.test(url) ? url : `http://${url}`);
    const writes = WRITE_METHOD.test(pos[0] || '') || pos.some((x) => x !== url && /^[^=:\s]+(:=|=|@)/.test(x));
    if (host && !LOCAL_HOST.test(host) && !/^:\d/.test(url) && writes) return `an HTTPie write to ${host}`;
  }
  const lang = path.basename(String(e.prog || '')).replace(/[\d.]+$/, '');
  const flags = INLINE_FLAG[lang];
  if (flags) {
    const i = a.findIndex((x) => flags.includes(x));
    const code = i >= 0 ? a[i + 1] || '' : '';
    if (code) {
      for (const [re, what] of UPLOAD_SIGNS) if (re.test(code)) return `inline ${lang} code with ${what}`;
      const urls = code.match(/https?:\/\/[^\s'"`)]+/g) || [];
      if (urls.some(remoteUrl) && (REST_WRITE.test(code) || /\b(?:urlopen|Request)\s*\([^)]*data\s*=/.test(code))) return `inline ${lang} code that writes to a remote URL`;
    }
  }
  return null;
}

