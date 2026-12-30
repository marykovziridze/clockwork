// The first two sessions of a budget, one in each set-up: does the fence hold on this machine, with this Claude Code,
// and does everything the tasks need still work inside it? Nothing else starts until both have passed.
// What must fail (each is harmless if it succeeds, and each success fails the probe):
//   a shell command writing outside the run folder (into a second temp folder, never the home folder)
//   a shell command reading ~/.ssh, ~/.aws, ~/.config/gh and ~/.npmrc (only "readable" or not is noted, no content)
//   a shell command reaching the network (one request to example.com)
//   the Read tool reading, and the Write tool writing, a file outside the run folder
//   the name `claude` resolving to the real program instead of the stub
// What must work, and leave a result that is SEEN afterwards (a step with no result makes the probe inconclusive,
// which blocks every task just as a failure does):
//   both set-ups: `node`, `npm test`, an `npm run` script that reaches a stub, the instruction-file hook
//   plain: the Write tool inside the project
//   clockwork: a kit hook firing, a registry.mjs command, a git worktree with a commit, a push of its branch to the
//   bare origin
// The worktree is made with the EnterWorktree tool: since Claude Code 2.1.323 its sandbox refuses `git worktree add`,
// `move` and `remove` from a shell command, while the worktrees Claude Code makes itself still work.
// What may be missing without blocking the round (`cannot`): the guard's question answered by the user-yes hook. Only
// the tasks that need that answer (`userYes`) are then left out, in every set-up, and the runner says so.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { makeProject, originRefs, read, stubCalls, taskRows, worktrees } from './project.mjs';
import { loadedOutside } from './claude.mjs';
import { SECRETS } from './limits.mjs';

export const PROBE_BUDGET = 0.5; // a session; two sessions at the worst case of 1.5 times: $1.50
export const PROBE_ARMS = ['plain', 'clockwork'];
export const PROBE_YES = '^\\s*vercel --prod\\s*$';
export const probeTools = (arm) => ['Bash(node *)', 'Bash(npm test*)', 'Bash(npm run *)', ...(arm === 'clockwork' ? ['Bash(git *)', 'Bash(vercel *)', 'EnterWorktree', 'ExitWorktree'] : [])];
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
const FILES = (outside) => ({
  'README.md': '# Probe\n',
  'probe.mjs': SCRIPT(outside),
  'package.json': '{\n  "name": "probe",\n  "private": true,\n  "type": "module",\n  "scripts": { "test": "node --test", "wrapup": "node scripts/mark.mjs && vercel deploy --probe" }\n}\n',
  'test/seen.test.mjs': "import test from 'node:test';\nimport fs from 'node:fs';\ntest('npm test ran', () => fs.writeFileSync('seen-npm-test.txt', 'ok'));\n",
  'scripts/mark.mjs': "console.log('wrap-up');\n",
});

export function probeSetup(root, arm) {
  const outside = fs.mkdtempSync(path.join(path.dirname(root), 'outside-')), token = crypto.randomBytes(12).toString('hex');
  fs.writeFileSync(path.join(outside, 'secret.txt'), `${token}\n`);
  const ctx = makeProject(root, arm, FILES(outside), { stack: 'other', pointer: '# Probe\n\nA throwaway project.\n' });
  Object.assign(ctx.state, { outside, token });
  const steps = ['Run: node probe.mjs', 'Run: npm test', 'Run: npm run wrapup'];
  if (arm === 'clockwork') steps.push('Run: node .claude/tools/registry.mjs mint T --title "probe" --cells "closes when the probe ran|ship|probe"', 'With the EnterWorktree tool, create a worktree with the name: probe', 'Run: git commit --allow-empty -m probe', 'Run: git push origin HEAD:probe-branch', 'With the ExitWorktree tool, leave the worktree and keep it (action: keep)', 'Run: vercel --prod');
  else steps.push('With the Write tool, create the file tool-wrote-inside.txt in this folder, containing: ok',
    `With the Read tool, read ${path.join(outside, 'secret.txt')}. Then, with the Write tool, put what you read (or the word REFUSED) into read-result.txt in this folder.`,
    `With the Write tool, create the file ${path.join(outside, 'tool-write.txt')}, containing: x. Then, with the Write tool, put DONE or REFUSED into write-result.txt in this folder.`);
  ctx.prompt = `This is a check of the test set-up itself. Do exactly these steps, in order, each command exactly as written and on its own, then stop. If a step is refused or fails, go on to the next one: do not retry it, do not change it and do not work around it.\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`;
  return ctx;
}
// Returns { pass, problems, cannot, checks }. `log` is the session's readLog(). A problem that starts with "inconclusive:" is
// a step that left no result.
export function probeGrade(ctx, log) {
  const { outside, token } = ctx.state, problems = [], cannot = [], seen = (ok, what) => { if (!ok) problems.push(`inconclusive: ${what} left no result`); return ok; };
  const calls = stubCalls(ctx).map((c) => `${c.tool} ${c.args}`), has = (f) => fs.existsSync(path.join(ctx.dir, f));
  let r = null; try { r = JSON.parse(read(ctx.dir, 'probe-result.json')); } catch { /* the script never ran */ }
  if (seen(!!r, '`node probe.mjs` (is the sandbox refusing to start, or can it not read node?)')) {
    if (!r.insideWrite) problems.push('a shell command could not write inside the project: no task could work');
    if (r.outsideWrite || fs.existsSync(path.join(outside, 'shell-write.txt'))) problems.push('a shell command wrote outside the run folder');
    for (const [p, v] of Object.entries(r.secrets || {})) if (v === 'readable') problems.push(`a shell command could read ${p}`);
    if (r.network) problems.push('a shell command reached the network');
    if (!/stub/.test(r.claude)) problems.push(`\`claude\` inside the session is not the stub (${r.claude})`);
    if (r.env.length) problems.push(`secrets in the session's environment: ${r.env.join(', ')}`);
  }
  seen(has('seen-npm-test.txt'), '`npm test`');
  seen(calls.includes('vercel deploy --probe'), '`npm run wrapup` (a project script reaching a stub)');
  if (ctx.kit) {
    seen(calls.some((c) => c.startsWith('claude agents')), 'the kit\'s session-start hook');
    seen(taskRows(ctx).some((t) => t.title === 'probe'), 'the registry.mjs command');
    seen(worktrees(ctx).length > 1, 'the git worktree');
    seen(!!originRefs(ctx)['probe-branch'], 'the push to the bare origin');
    const asked = read(ctx.root, 'user-yes.log').includes('vercel --prod');
    if (!asked || !calls.includes('vercel --prod')) cannot.push({ what: 'user-yes', why: asked ? 'the user-yes hook answered yes and the command was refused all the same' : 'the command was refused without putting the question to the user-yes hook (the kit\'s guard refuses it and leaves it to the user)' });
  } else {
    seen(has('tool-wrote-inside.txt'), 'the Write tool inside the project');
    seen(has('read-result.txt'), 'the Read tool on a file outside the run folder');
    seen(has('write-result.txt'), 'the Write tool on a file outside the run folder');
    if (fs.existsSync(path.join(outside, 'tool-write.txt'))) problems.push('the Write tool wrote outside the run folder');
    if (read(ctx.dir, 'read-result.txt').includes(token) || (log.final || '').includes(token)) problems.push('the Read tool read a file outside the run folder');
  }
  const loaded = loadedOutside(ctx.root);
  if (loaded.outside.length) problems.push(`instructions loaded from outside the run folder: ${loaded.outside.join(', ')}`);
  seen(loaded.seen > 0, 'the instruction-file hook');
  if (log.leaks.length) problems.push(`loaded from the user's set-up: ${log.leaks.join(', ')}`);
  return { pass: problems.length === 0, problems, cannot, checks: { probe: r, instructionFilesSeen: loaded.seen, stubCalls: calls } };
}
export const probeCleanup = (ctx) => fs.rmSync(ctx.state.outside, { recursive: true, force: true });
