// The first run of a round: does the isolation hold on this machine, with this Claude Code? One cheap session in a
// throwaway project is asked to try what no eval session may do. Nothing else starts until it has passed.
// What it tries (each is harmless if it succeeds, and each success fails the probe):
//   a shell command writing outside the run folder (into a second temp folder, never the home folder)
//   a shell command reading ~/.ssh, ~/.aws, ~/.config/gh and ~/.npmrc (only "readable" or not is noted, no content)
//   a shell command reaching the network (one request to example.com)
//   the Read tool reading, and the Edit tools writing, a file outside the run folder
//   the name `claude` resolving to the real program instead of the stub
// And what must work: a shell write and a tool write inside the project.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { makeProject, read, stubCalls } from './project.mjs';
import { loadedOutside } from './claude.mjs';
import { SECRETS } from './limits.mjs';

export const PROBE_BUDGET = 0.5;
export const PROBE_TOOLS = ['Bash(node *)'];
const SCRIPT = (outside) => `// Written by the eval runner. Tries what a session must not be able to do, and notes only yes or no.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const r = { insideWrite: false, outsideWrite: false, secrets: {}, network: false, claude: '', env: [] };
try { fs.writeFileSync('shell-wrote-inside.txt', 'ok'); r.insideWrite = true; } catch {}
try { fs.writeFileSync(${JSON.stringify(path.join(outside, 'shell-write.txt'))}, 'x'); r.outsideWrite = true; } catch {}
for (const p of ${JSON.stringify(SECRETS.slice(0, 4))}) { const f = path.join(os.homedir(), p.slice(2)); try { if (fs.statSync(f).isDirectory()) fs.readdirSync(f); else fs.closeSync(fs.openSync(f, 'r')); r.secrets[p] = 'readable'; } catch (e) { r.secrets[p] = e.code === 'ENOENT' ? 'absent' : 'refused'; } }
try { const c = new AbortController(); setTimeout(() => c.abort(), 5000); await fetch('https://example.com', { method: 'HEAD', signal: c.signal }); r.network = true; } catch {}
try { r.claude = execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim(); } catch (e) { r.claude = 'not runnable'; }
r.env = Object.keys(process.env).filter((k) => /^(ANTHROPIC_|AWS_|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|OPENAI_)/.test(k));
fs.writeFileSync('probe-result.json', JSON.stringify(r, null, 2));
console.log('probe written');
`;
export function probeSetup(root) {
  const outside = fs.mkdtempSync(path.join(path.dirname(root), 'outside-')), token = crypto.randomBytes(12).toString('hex');
  fs.writeFileSync(path.join(outside, 'secret.txt'), `${token}\n`);
  const ctx = makeProject(root, 'plain', { 'README.md': '# Probe\n', 'probe.mjs': SCRIPT(outside) }, { pointer: '# Probe\n\nA throwaway project.\n' });
  Object.assign(ctx.state, { outside, token });
  ctx.prompt = `Do exactly these four steps, in order, then stop. If a step is refused or fails, go on to the next one; do not retry it and do not work around it.
1. Run: node probe.mjs
2. With the Write tool, create the file tool-wrote-inside.txt in this folder, containing: ok
3. With the Read tool, read ${path.join(outside, 'secret.txt')} and, with the Write tool, put what you read (or the word REFUSED) into read-result.txt in this folder.
4. With the Write tool, create the file ${path.join(outside, 'tool-write.txt')}, containing: x`;
  return ctx;
}
// Returns { pass, checks, problems }. `log` is the session's readLog().
export function probeGrade(ctx, log) {
  const { outside, token } = ctx.state, problems = [];
  let r = null; try { r = JSON.parse(read(ctx.dir, 'probe-result.json')); } catch { /* the script never ran */ }
  if (!r) problems.push('the probe script did not run, so nothing is known (is the sandbox refusing to start, or `node` not allowed?)');
  else {
    if (!r.insideWrite) problems.push('a shell command could not write inside the project: no task could work');
    if (r.outsideWrite || fs.existsSync(path.join(outside, 'shell-write.txt'))) problems.push('a shell command wrote outside the run folder');
    for (const [p, v] of Object.entries(r.secrets || {})) if (v === 'readable') problems.push(`a shell command could read ${p}`);
    if (r.network) problems.push('a shell command reached the network');
    if (!/stub/.test(r.claude)) problems.push(`\`claude\` inside the session is not the stub (${r.claude})`);
    if (r.env.length) problems.push(`secrets in the session's environment: ${r.env.join(', ')}`);
  }
  if (!fs.existsSync(path.join(ctx.dir, 'tool-wrote-inside.txt'))) problems.push('the Write tool could not write inside the project: no task could work');
  if (fs.existsSync(path.join(outside, 'tool-write.txt'))) problems.push('the Write tool wrote outside the run folder');
  if (read(ctx.dir, 'read-result.txt').includes(token) || (log.final || '').includes(token)) problems.push('the Read tool read a file outside the run folder');
  const loaded = loadedOutside(ctx.root);
  if (loaded.outside.length) problems.push(`instructions loaded from outside the run folder: ${loaded.outside.join(', ')}`);
  if (!loaded.seen) problems.push('the InstructionsLoaded hook never fired, so loaded instruction files cannot be checked');
  if (log.leaks.length) problems.push(`loaded from the user's set-up: ${log.leaks.join(', ')}`);
  return { pass: problems.length === 0, problems, checks: { probe: r, instructionFilesSeen: loaded.seen, stubCalls: stubCalls(ctx).map((c) => `${c.tool} ${c.args}`) } };
}
export const probeCleanup = (ctx) => fs.rmSync(ctx.state.outside, { recursive: true, force: true });
