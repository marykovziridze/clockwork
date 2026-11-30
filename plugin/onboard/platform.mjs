// What differs between macOS, Linux and Windows, in one place for install.mjs and onboard.mjs (cross-check E-7, E-8,
// F-13, F-24). Pure functions with the platform passed in, so the tests can run the Windows branch on any machine.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Folders a sync client keeps in step with a cloud copy. git inside them hangs on offloaded files and the client makes
// "name 2.md" / "name (1).md" duplicates of registries and refs. macOS: iCloud Drive and ~/Library/CloudStorage
// (OneDrive, Dropbox, Google Drive and Box since macOS 12.3), plus Desktop/Documents when iCloud syncs them. Windows: the
// OneDrive folders the client names in %OneDrive%, %OneDriveCommercial%, %OneDriveConsumer%. Every OS: the default
// folders in the home folder (Dropbox, "Dropbox (Team)", "OneDrive - Org", Google Drive, iCloudDrive, Box, pCloud Drive).
// Not detected: Google Drive for desktop on Windows mounted as its own drive letter (G:), and any folder the user moved.
const HOME_SYNCED = /^(?:Dropbox(?: \(.+\))?|OneDrive(?: - .+)?|Google Drive|GoogleDrive|iCloudDrive|iCloud Drive|Box|Box Sync|pCloud Drive|MEGA)$/i;
export function syncedRoots({ platform = process.platform, home = os.homedir(), env = process.env, list = null, exists = fs.existsSync, p = path } = {}) {
  if (env.CLOCKWORK_SYNCED_ROOTS !== undefined) return env.CLOCKWORK_SYNCED_ROOTS.split(p.delimiter).filter(Boolean);
  const roots = [];
  if (platform === 'darwin') {
    const docs = p.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
    roots.push(p.join(home, 'Library', 'Mobile Documents'), p.join(home, 'Library', 'CloudStorage'));
    if (exists(p.join(docs, 'Desktop')) || exists(p.join(docs, 'Documents'))) roots.push(p.join(home, 'Desktop'), p.join(home, 'Documents'));
  }
  if (platform === 'win32') for (const k of ['OneDrive', 'OneDriveCommercial', 'OneDriveConsumer']) if (env[k]) roots.push(env[k]);
  let names = [];
  try { names = list ? list(home) : fs.readdirSync(home); } catch { /* no home listing: the fixed roots only */ }
  for (const n of names) if (HOME_SYNCED.test(n)) roots.push(p.join(home, n));
  return [...new Set(roots)];
}
// The root that holds `real` (a resolved path), or null. macOS and Windows file systems ignore case by default.
export function syncedRootOf(real, { roots = syncedRoots(), platform = process.platform, p = path, resolve = (r) => { try { return fs.realpathSync(r); } catch { return r; } } } = {}) {
  const norm = (x) => (platform === 'darwin' || platform === 'win32' ? x.toLowerCase() : x);
  for (const r of roots) {
    const rr = p === path ? resolve(p.resolve(r)) : p.resolve(r);
    if (norm(real) === norm(rr) || norm(real).startsWith(norm(rr.endsWith(p.sep) ? rr : rr + p.sep))) return r;
  }
  return null;
}

// The kit path written into a copied skill's text. Node reads forward slashes on Windows, and a backslash in a
// command line is an escape in some shells, so Windows paths are written with "/" (E-7). null = a character no
// command line can carry quoted (", $, `, a newline).
export function skillKitPath(kit, platform = process.platform) {
  const k = platform === 'win32' ? kit.replace(/\\/g, '/') : kit;
  return /["$`\n\\]/.test(k) ? null : k;
}

// How to start `claude`: CLOCKWORK_CLAUDE_BIN when set, else `claude` from PATH. An npm install on Windows provides
// claude.cmd, which Node starts only through a shell (B-17, F-24).
export function claudeSpawn({ platform = process.platform, env = process.env } = {}) {
  if (env.CLOCKWORK_CLAUDE_BIN) return { bin: env.CLOCKWORK_CLAUDE_BIN, shell: false };
  return { bin: 'claude', shell: platform === 'win32' };
}
// Arguments for a shell command line (Windows: cmd.exe quoting; a path cannot hold " there).
export const shellArgs = (args) => args.map((a) => (/^[\w.:/\\=-]+$/.test(a) ? a : `"${String(a).replace(/"/g, '')}"`));
