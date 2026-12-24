// registry source: The lock and the guarded write (temp file, rename, re-read). Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { Busy, Conflict, LOCK_LIVE_MAX_MS, LOCK_STALE_MS, processStart, say } from './defs.mjs';
import { exists, sleep } from './helpers.mjs';
import { parse } from './parse.mjs';

// ---------- lock (CONTRACT §3) ----------
function lockOwner(lock) { try { return JSON.parse(fs.readFileSync(path.join(lock, 'owner.json'), 'utf8')); } catch { return null; } }
function staleReason(lock) {
  const o = lockOwner(lock);
  if (o && o.host === os.hostname() && Number.isInteger(o.pid)) {
    // A holder alive on this machine keeps its lock past LOCK_STALE_MS (cross-check B-9), up to LOCK_LIVE_MAX_MS: a slow
    // git call or a long rotate would otherwise let a second writer in. Callers wait, then refuse with the holder named.
    try { process.kill(o.pid, 0); } catch (e) { if (e.code === 'ESRCH') return { why: `holder PID ${o.pid} is not running`, token: o.token }; }
    // The PID may belong to a new, unrelated process (a crash left the lock, the number was handed out again):
    // a process that started after the lock was taken cannot be its holder.
    const since = Date.parse(o.since || ''), started = Number.isFinite(since) ? processStart(o.pid) : null;
    if (started !== null && started > since + 2000) return { why: `PID ${o.pid} was started after the lock was taken (${o.since}): the number was reused`, token: o.token };
    let age = 0;
    for (const p of [lock, path.join(lock, 'owner.json')]) { try { age = Math.max(age, fs.statSync(p).mtimeMs); } catch {} }
    if (age && Date.now() - age > LOCK_LIVE_MAX_MS) return { why: `PID ${o.pid} is running but the lock is ${Math.round((Date.now() - age) / 60000)} min old, longer than any registry command takes (the number was probably reused)`, token: o.token };
    return null;
  }
  let mt = 0;
  for (const p of [lock, path.join(lock, 'owner.json')]) { try { mt = Math.max(mt, fs.statSync(p).mtimeMs); } catch {} }
  if (mt && Date.now() - mt > LOCK_STALE_MS) return { why: `older than ${LOCK_STALE_MS / 1000} s`, token: o?.token };
  return null;
}
function acquireLock(ctx) {
  const dir = path.join(ctx.root, '.claude', '.state', 'locks'); fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, 'registry.lock');
  const token = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const timeout = Number(process.env.CLOCKWORK_LOCK_TIMEOUT_MS) || 30_000;
  const t0 = Date.now(); let delay = 5;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, host: os.hostname(), token, cmd: process.argv.slice(2).join(' '), since: new Date().toISOString() }));
      ctx.lock = { lock, token };
      return;
    } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const stale = staleReason(lock);
    if (stale) {
      const moved = `${lock}.stale-${token}`;
      try { fs.renameSync(lock, moved); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      if (lockOwner(moved)?.token !== stale.token && !exists(lock)) { try { fs.renameSync(moved, lock); } catch {} continue; }
      fs.rmSync(moved, { recursive: true, force: true });
      say(`NOTICE: broke stale registry lock ${lock} (${stale.why})`);
      continue;
    }
    if (Date.now() - t0 > timeout) {
      const o = lockOwner(lock);
      throw new Busy(`registry lock busy for ${Math.round(timeout / 1000)} s: ${lock} held by ${o ? `PID ${o.pid} (${o.cmd}) since ${o.since}` : 'unknown holder'}. If no registry command is running (no other session is writing rows), the lock is left over: delete that folder and run this again`);
    }
    sleep(delay + Math.random() * delay); delay = Math.min(delay * 2, 100);
  }
}
export function heartbeat(ctx) { if (ctx.lock) { const t = new Date(); try { fs.utimesSync(path.join(ctx.lock.lock, 'owner.json'), t, t); fs.utimesSync(ctx.lock.lock, t, t); } catch {} } }
export function releaseLock(ctx) {
  if (!ctx.lock) return;
  if (lockOwner(ctx.lock.lock)?.token === ctx.lock.token) fs.rmSync(ctx.lock.lock, { recursive: true, force: true });
  ctx.lock = null;
}
export function locked(ctx, fn) {
  acquireLock(ctx);
  try {
    for (let attempt = 1; ; attempt++) {
      try { return fn(); } catch (e) { if (!(e instanceof Conflict) || attempt >= 3) throw e; say(`NOTICE: ${e.message}; re-reading (attempt ${attempt + 1})`); }
    }
  } finally { releaseLock(ctx); }
}

// ---------- guarded write ----------
// `fault` ('before' | 'after' the rename) is for the kit's own tests only (CLOCKWORK_REGISTRY_FAULT, see cmdCompact).
export function writeChecked(reg, content, fault = '') {
  const now = exists(reg.file) ? fs.statSync(reg.file) : null;
  if ((reg.stat === null) !== (now === null) || (now && (now.mtimeMs !== reg.stat.mtimeMs || now.size !== reg.stat.size)))
    throw new Conflict(`${reg.name} changed on disk since it was read (someone wrote it without the lock)`);
  if (fault === 'before') throw new Error(`injected fault before writing ${reg.name}`);
  const tmp = path.join(path.dirname(reg.file), `.${path.basename(reg.file)}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  // Keep the file's own line endings: a registry checked out with CRLF (Windows) stays CRLF instead of ending up with
  // both kinds after one write (cross-check B-7).
  if (/\r\n/.test(reg.text || '')) content = content.replace(/\r?\n/g, '\r\n');
  // The temp copy never outlives a failed write (cross-check B-13), and a rename refused for a moment (a virus scanner
  // or indexer holding the file on Windows: EPERM, EBUSY, EACCES) is tried again a few times before giving up.
  try {
    fs.writeFileSync(tmp, content);
    if (now) fs.chmodSync(tmp, now.mode & 0o777);
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, reg.file); break; } catch (e) { if (i >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; sleep(50 * (i + 1)); }
    }
  } finally { try { if (exists(tmp)) fs.unlinkSync(tmp); } catch { /* best effort */ } }
  if (fault === 'after') throw new Error(`injected fault after ${reg.name} was swapped in`);
  if (fs.readFileSync(reg.file, 'utf8') !== content) throw new Error(`${reg.name}: re-read after write does not match what was written`);
  reg.text = content; reg.stat = fs.statSync(reg.file); reg.p = parse(content);
}

