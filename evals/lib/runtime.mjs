// The node and npm a session's shell commands use. With `permissions.blockReadsOutsideWorkingDirectories` on,
// sandboxed commands cannot read /Users, /home and the other roots that hold user files
// (https://code.claude.com/docs/en/settings-reference#sandboxed-commands-under-the-block), and a node installed by a
// version manager lives exactly there (~/.nvm, ~/.volta, ~/.asdf). The docs offer two ways to open a folder again:
// make it a working directory (then sandboxed commands may also WRITE to it, and it is on the user's PATH), or an
// `allowRead` entry, which "from repository settings" does not count under the block. Neither fits, so the runtime
// is copied once to a folder outside those roots: the node binary and npm, nothing else. Sessions can read it and,
// as it is no working directory, cannot write to it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const BLOCKED_ROOT = /^\/(Users|home|root|Volumes|mnt|media|run\/media|srv)(\/|$)/;
const real = (f) => { try { return fs.realpathSync(f); } catch { return path.resolve(f); } };

// Returns { bin, copied }: the folder to put on a session's PATH for `node` and `npm`.
export function ensureRuntime(base = path.join(os.tmpdir(), 'clockwork-evals-runtime')) {
  const node = real(process.execPath), prefix = path.dirname(path.dirname(node));
  if (!BLOCKED_ROOT.test(node)) return { bin: path.dirname(node), copied: false };
  const dir = path.join(real(fs.mkdirSync(base, { recursive: true }) || base), `${process.version}-${crypto.createHash('sha256').update(node).digest('hex').slice(0, 8)}`);
  if (BLOCKED_ROOT.test(dir)) throw new Error(`the runtime folder ${dir} is itself where sandboxed commands cannot read`);
  const ready = path.join(dir, '.ready');
  if (!fs.existsSync(ready)) {
    const tmp = `${dir}.${process.pid}.tmp`;
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'lib', 'node_modules'), { recursive: true });
    const copy = (from, to) => { try { execFileSync('cp', ['-Rc', from, to], { stdio: 'ignore' }); } catch { fs.cpSync(from, to, { recursive: true }); } }; // -c: a copy-on-write clone where the disk can
    copy(node, path.join(tmp, 'bin', 'node'));
    copy(path.join(prefix, 'lib', 'node_modules', 'npm'), path.join(tmp, 'lib', 'node_modules', 'npm'));
    fs.symlinkSync('../lib/node_modules/npm/bin/npm-cli.js', path.join(tmp, 'bin', 'npm'));
    fs.writeFileSync(path.join(tmp, '.ready'), `${node}\n`);
    try { fs.renameSync(tmp, dir); } catch { fs.rmSync(tmp, { recursive: true, force: true }); } // another runner got there first
  }
  return { bin: path.join(dir, 'bin'), copied: true };
}
// The PATH of a session: the run's stubs, the runtime, the system's own tools. Nothing from the user's shell.
export const sessionPath = (stubBin, runtimeBin) => [stubBin, runtimeBin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter);
