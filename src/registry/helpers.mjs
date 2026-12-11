// registry source: Small helpers and the iCloud offload check. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { refuse } from './defs.mjs';

// ---------- small helpers ----------
export const exists = (p) => fs.existsSync(p);
export const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const pad2 = (n) => String(n).padStart(2, '0');
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
export const stampNow = () => { const d = new Date(); return `${today()}-${pad2(d.getHours())}${pad2(d.getMinutes())}`; };
export const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export const keyOf = (prefix, num) => `${prefix}-${Number(num)}`;
export const cellText = (s) => String(s).replace(/\r?\n/g, ' ').replace(/(?<!\\)\|/g, '\\|').trim();
export const chars = (s) => [...s].length;
const gitEnv = () => { const e = { ...process.env }; for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) delete e[k]; return e; };
export const git = (cwd, args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: Number(process.env.CLOCKWORK_GIT_TIMEOUT_MS) || 10_000, env: gitEnv() }).trim(); // the variable is for the kit's own tests
export const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// ---------- iCloud "Optimize Mac Storage" (seen 2026-09-30) ----------
// An offloaded ("dataless") file keeps its size but has no blocks on disk. Reading it waits for iCloud to download it,
// and that wait can last forever at 0% CPU; no timeout interrupts a synchronous read. So every kit tool asks this
// before it reads a project file, and never reads an offloaded one. Folders report 0 blocks too: only files count.
// 'local' = safe to read · 'offloaded' · 'missing' · 'unreadable' (the file's details could not be looked up).
// Pass `st` when the caller already has the fs.Stats (a symlink's lstat is 'local': it is never read through).
// CLOCKWORK_FAKE_OFFLOADED (the kit's tests only): paths, separated by ":", treated as offloaded.
// macOS only (cross-check B-1, 2026-11-17): elsewhere a small or sparse file can report 0 blocks (libuv on Windows sets
// st_blocks from the allocation size), and a healthy file was refused with a macOS-only hint.
export function offloadState(p, st = null) {
  if (!st) { try { st = fs.statSync(p); } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'missing' : 'unreadable'; } }
  if (!st.isFile()) return 'local';
  if (process.platform === 'darwin' && st.size > 0 && st.blocks === 0) return 'offloaded';
  const fake = process.env.CLOCKWORK_FAKE_OFFLOADED;
  if (fake && fake.split(path.delimiter).some((f) => f && real(f) === real(p))) return 'offloaded';
  return 'local';
}
export const offloadNote = (p) => (process.platform === 'darwin'
  ? `not checked: ${p} is offloaded by iCloud — open it in Finder or run \`brctl download "${p}"\`, then re-run`
  : `not checked: ${p} is not stored on this disk (a cloud or sync placeholder) — make it available offline, then re-run`);
// The same platform wording inside longer messages: macOS names iCloud; elsewhere a generic sync placeholder.
export const offloadedWords = () => (process.platform === "darwin" ? "offloaded by iCloud" : "not stored on this disk (a cloud or sync placeholder)");
export const mustBeLocal = (p) => { if (offloadState(p) === 'offloaded') refuse(offloadNote(p)); return p; };

export function parseArgs(argv) {
  const out = { _: [] }; const bools = new Set(['dry-run', 'replace-claim', 'json', 'write', 'look-owed']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const k = a.slice(2);
    if (bools.has(k)) out[k] = true;
    else { if (i + 1 >= argv.length) refuse(`--${k} needs a value`); out[k] = argv[++i]; }
  }
  return out;
}

