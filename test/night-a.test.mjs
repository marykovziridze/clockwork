import './home.mjs';
// The whole-night harness itself: the recordings it is built on, the hook runner, and the fake claude's input shapes.
// Offline and fast (no night is launched here; night-b and night-c do that). Run: node --test test/night-a.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contextOf, denyRule, handlersFor, loadSettings, matcherFits, preToolDecision, runHooks, splitCommands, stopDecision, unknownDenyRules } from './night/hooks.mjs';
import { Session, taskNotification } from './night/fake-claude.mjs';
import { privateLeft } from './night/scrub.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, 'night', 'fixtures');
const RECORDER = path.join(HERE, 'night', 'recorder.mjs');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clockwork-night-a-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const fixture = (name) => fs.readFileSync(path.join(FIX, `${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const day = fixture('day-session'), night = fixture('night-session');
const of = (rows, event, pick = () => true) => rows.filter((r) => r.input?.hook_event_name === event && pick(r.input, r));

// ---------------------------------------------------------------- the recordings
test('fixtures hold no path, ID, address or name of the machine they were recorded on (the repository is public)', () => {
  for (const f of fs.readdirSync(FIX)) assert.equal(privateLeft(fs.readFileSync(path.join(FIX, f), 'utf8')), null, f);
  // the check itself: exact private values are caught, an ordinary word that holds a name's letters is not
  assert.equal(privateLeft('a summary of the primary run', ['mary']), null);
  assert.equal(privateLeft('ask Mary', ['mary']), 'Mary');
  assert.equal(privateLeft('/Users/x/project'), '/Users/');
  assert.equal(privateLeft('mail someone@example.com'), 'someone@example.com');
  assert.equal(privateLeft('push to git@host:repo and read @AGENTS.md'), null, 'an @ alone is not an address');
});

test('recorded: every matching hook of one call starts at the same moment, across matcher groups too', () => {
  const calls = new Map();
  for (const r of of(day, 'PreToolUse')) (calls.get(r.input.tool_use_id) || calls.set(r.input.tool_use_id, []).get(r.input.tool_use_id)).push(r);
  assert.ok(calls.size >= 7);
  for (const rows of calls.values()) {
    assert.deepEqual(rows.map((r) => r.hook).sort(), rows[0].input.tool_name === 'Bash' ? ['pre-a', 'pre-b', 'pre-bash-c'] : ['pre-a', 'pre-b']);
    const starts = rows.map((r) => r.startMs), ends = rows.map((r) => r.endMs);
    assert.ok(Math.max(...starts) - Math.min(...starts) < 100, 'the hooks did not start together');
    assert.ok(Math.max(...starts) < Math.min(...ends), 'each recorder hook sleeps 400 ms, so parallel hooks overlap');
  }
});

test('recorded: a subagent\'s tool calls reach the hooks, with its agent_id, its worktree as cwd and the parent\'s session', () => {
  for (const rows of [day, night]) {
    const sub = of(rows, 'PreToolUse', (i) => i.agent_id);
    assert.ok(sub.length >= 4);
    for (const r of sub) {
      assert.equal(r.input.agent_type, 'builder');
      assert.equal(r.input.cwd, `<PROJECT>/.claude/worktrees/agent-${r.input.agent_id}`);
      assert.equal(r.processCwd, r.input.cwd, 'the hook process runs in the worktree');
      assert.equal(r.env.CLAUDE_PROJECT_DIR, '<PROJECT>', 'CLAUDE_PROJECT_DIR stays the main project');
      assert.equal(r.input.session_id, rows[0].input.session_id);
      assert.equal(r.env.CLAUDE_CODE_SESSION_ID, r.input.session_id);
    }
    assert.deepEqual(Object.keys(of(rows, 'SubagentStart')[0].input), ['session_id', 'transcript_path', 'cwd', 'prompt_id', 'agent_id', 'agent_type', 'hook_event_name']);
  }
});

test('recorded: Stop fires at every turn end, also while a builder is still running; its report arrives as a new prompt', () => {
  const stops = of(day, 'Stop');
  assert.equal(stops.length, 2);
  assert.deepEqual(stops[0].input.background_tasks.map((t) => [t.type, t.status, t.agent_type]), [['subagent', 'running', 'builder']]);
  assert.deepEqual(stops[1].input.background_tasks, []);
  const order = day.filter((r) => /^(stop|subagentstop|userprompt)$/.test(r.hook)).map((r) => r.hook);
  assert.deepEqual(order, ['userprompt', 'stop', 'subagentstop', 'userprompt', 'stop']);
  assert.match(of(day, 'UserPromptSubmit')[1].input.prompt, /^<task-notification>/);
  assert.equal(of(night, 'Stop').length, 3, 'the night session ended three turns');
});

test('recorded: the env of a --settings file reaches the hooks and the Bash tool; the tool\'s shell has no session id', () => {
  assert.ok(night.every((r) => r.env.OVERNIGHT === '1'));
  assert.ok(day.every((r) => r.env.OVERNIGHT === undefined));
  const inBuilder = of(night, 'PostToolUse', (i) => i.agent_id && i.tool_name === 'Bash')[0].input;
  assert.match(inBuilder.tool_input.command, /^printenv OVERNIGHT CLAUDE_CODE_SESSION_ID CLAUDE_PROJECT_DIR; pwd/);
  assert.equal(inBuilder.tool_response.stdout, `1\n${inBuilder.cwd}`, 'only OVERNIGHT was set in the builder\'s shell');
  const main = of(fixture('shell-env'), 'PostToolUse')[0].input;
  assert.match(main.tool_input.command, /^printenv CLAUDE_PROJECT_DIR CLAUDE_CODE_SESSION_ID CLAUDECODE OVERNIGHT; pwd/);
  assert.equal(main.tool_response.stdout, '<PROJECT>');
});

test('recorded: a call the guard refuses ran every matching hook, has no PostToolUse, and shows the hook\'s stderr', () => {
  const refused = ['vercel --prod', 'ssh example.invalid true'];
  for (const command of refused) {
    assert.equal(of(night, 'PreToolUse', (i) => i.tool_input.command === command).length, 3, command);
    assert.equal(of(night, 'PostToolUse', (i) => i.tool_input.command === command).length, 0, command);
  }
  assert.equal(of(night, 'PreToolUse', (i) => i.tool_name === 'Edit').length, 2);
  assert.equal(of(night, 'PostToolUse', (i) => i.tool_name === 'Edit').length, 0);
  assert.equal(night.filter((r) => /^(postfail|permdenied|permreq)$/.test(r.hook)).length, 0, 'no PostToolUseFailure, PermissionDenied or PermissionRequest event');
  const shown = fixture('night-tool-results').filter((r) => r.is_error).map((r) => r.content);
  assert.match(shown[0], /^PreToolUse:Bash hook error: Blocked during an overnight run: "vercel --prod"/);
  assert.ok(shown.some((s) => /^PreToolUse:Edit hook error: Blocked during an overnight run/.test(s)));
});

test('recorded: tool names the kit\'s matchers do not name (SubagentHandback), and no Workflow tool in `claude -p`', () => {
  const handback = of(night, 'PreToolUse', (i) => i.tool_name === 'SubagentHandback');
  assert.equal(handback.length, 2);
  assert.ok(handback[0].input.agent_id);
  assert.deepEqual(fixture('workflow-refused').map((r) => r.hook), ['sessionstart', 'userprompt', 'stop', 'sessionend']);
  assert.match(fixture('night-tool-results').at(-1).content, /No such tool available: Workflow/);
});

// ---------------------------------------------------------------- the hook runner
test('matcher: "*", empty and missing fit all; names are exact; anything else is an unanchored regular expression', () => {
  for (const m of ['*', '', undefined]) assert.ok(matcherFits(m, 'Bash'));
  assert.ok(matcherFits('Bash|PowerShell|Monitor', 'Monitor'));
  assert.ok(matcherFits('Edit, Write', 'Write'));
  assert.ok(!matcherFits('Bash', 'BashOutput'), 'a plain name is not a prefix match');
  assert.ok(!matcherFits('Edit|Write|NotebookEdit', 'SubagentHandback'));
  assert.ok(matcherFits('mcp__.*__write', 'mcp__files__write_file'));
  assert.ok(matcherFits('^Notebook', 'NotebookEdit') && !matcherFits('^Notebook', 'EditNotebook'));
});

function hookProject(files) {
  const dir = fs.mkdtempSync(path.join(TMP, 'p'));
  for (const [f, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), typeof body === 'string' ? body : JSON.stringify(body)); }
  return dir;
}
// the runner and the fake start hooks and bash the way macOS and Linux do; not ported to Windows
const posix = { skip: process.platform === 'win32' ? 'the hook runner and the fake claude are not ported to Windows' : false };
const node = (code, extra = {}) => ({ type: 'command', command: process.execPath, args: ['-e', code], ...extra });
const pre = (cwd, tool = 'Bash', toolInput = { command: 'true' }) => ({ session_id: 's', cwd, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput });
const ctx = (project) => ({ project, sessionId: 's', baseEnv: process.env });

test('settings: project, local and --settings files are joined; env merges; the same handler runs once', posix, () => {
  const guard = { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/hooks/guard-bash.mjs'], timeout: 15, onFailure: 'block' };
  const project = hookProject({
    '.claude/settings.json': { env: { A: '1', B: '1' }, hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell|Monitor', hooks: [guard] }] }, permissions: { deny: ['Bash(rm *)'] } },
    '.claude/settings.local.json': { hooks: { PreToolUse: [{ matcher: '*', hooks: [guard, node('0')] }] } },
    'night.json': { env: { B: '2', OVERNIGHT: '1' }, hooks: { PreToolUse: [{ matcher: 'Agent|Task|Workflow', hooks: [guard] }] }, permissions: { denyInsteadOfPrompting: true, deny: ['Bash(ssh *)'] } },
  });
  const s = loadSettings({ project, settingsFile: 'night.json' });
  assert.deepEqual(s.env, { A: '1', B: '2', OVERNIGHT: '1' });
  assert.deepEqual(s.deny, ['Bash(rm *)', 'Bash(ssh *)']);
  assert.equal(s.denyInsteadOfPrompting, true);
  assert.equal(handlersFor(s, pre(project, 'Bash')).length, 2, 'the guard is in two fitting groups and runs once');
  assert.equal(handlersFor(s, pre(project, 'Agent')).length, 2);
  assert.equal(handlersFor(s, pre(project, 'Read')).length, 2);
  assert.equal(loadSettings({ project }).denyInsteadOfPrompting, false);
});

test('hooks of one call run in parallel, in the call\'s folder, with the settings env and CLAUDE_PROJECT_DIR', posix, async () => {
  const slow = 'setTimeout(() => { console.log(JSON.stringify({ cwd: process.cwd(), dir: process.env.CLAUDE_PROJECT_DIR, night: process.env.OVERNIGHT, sid: process.env.CLAUDE_CODE_SESSION_ID, arg: process.argv[1] })); }, 400)';
  const project = hookProject({ '.claude/settings.json': { env: { OVERNIGHT: '1' }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [node(slow), { ...node(slow), args: ['-e', slow, '${CLAUDE_PROJECT_DIR}/x'] }] }, { matcher: '*', hooks: [{ ...node(slow), args: ['-e', slow, 'third'] }] }] } }, 'sub/keep': '' });
  const settings = loadSettings({ project });
  const results = await runHooks(settings, pre(path.join(project, 'sub')), ctx(project));
  assert.equal(results.length, 3);
  // parallel means the three ran at the same time: the last one started before the first one ended (no clock bound,
  // so a slow machine cannot fail this)
  assert.ok(Math.max(...results.map((r) => r.startMs)) < Math.min(...results.map((r) => r.endMs)), `hooks ran one after the other: ${JSON.stringify(results.map((r) => [r.startMs, r.endMs]))}`);
  const seen = results.map((r) => JSON.parse(r.stdout));
  assert.deepEqual(seen[0], { cwd: fs.realpathSync(path.join(project, 'sub')), dir: project, night: '1', sid: 's' });
  assert.equal(seen[1].arg, `${project}/x`);
});

test('PreToolUse answers: exit 2 denies with stderr; JSON deny and ask; deny beats ask; a silent hook allows', posix, async () => {
  const run = async (hooks) => { const project = hookProject({ '.claude/settings.json': { hooks: { PreToolUse: [{ matcher: 'Bash', hooks }] } } }); return preToolDecision(await runHooks(loadSettings({ project }), pre(project), ctx(project))); };
  const json = (d) => node(`console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: '${d}', permissionDecisionReason: 'because ${d}' } }))`);
  assert.deepEqual(await run([node('0')]), { decision: 'allow', reason: '', by: null });
  const two = await run([node('console.error("no deploys"); process.exit(2)')]);
  assert.deepEqual([two.decision, two.reason], ['deny', 'no deploys']);
  assert.equal((await run([json('ask')])).decision, 'ask');
  assert.deepEqual((({ decision, reason }) => [decision, reason])(await run([json('ask'), json('deny'), json('allow')])), ['deny', 'because deny']);
  assert.equal((await run([json('allow'), node('0')])).decision, 'allow');
});

test('a hook that fails or times out blocks only with onFailure "block"', posix, async () => {
  const run = async (hook) => { const project = hookProject({ '.claude/settings.json': { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [hook] }] } } }); return preToolDecision(await runHooks(loadSettings({ project }), pre(project), ctx(project))); };
  assert.equal((await run(node('process.exit(1)'))).decision, 'allow');
  assert.equal((await run(node('process.exit(1)', { onFailure: 'block' }))).decision, 'deny');
  assert.equal((await run(node('setTimeout(() => {}, 5000)', { timeout: 1 }))).decision, 'allow');
  const late = await run(node('setTimeout(() => {}, 5000)', { timeout: 1, onFailure: 'block' }));
  assert.deepEqual([late.decision, /timed out/.test(late.reason)], ['deny', true]);
  assert.equal((await run({ type: 'command', command: path.join(TMP, 'no-such-program'), args: [], onFailure: 'block' })).decision, 'deny');
});

test('Stop: exit 2 or {"decision":"block"} keeps the session going; SessionStart context is read from JSON or stdout', async () => {
  const stop = (r) => stopDecision([{ code: 0, stdout: '', stderr: '', json: null, ...r }]);
  assert.equal(stop({}).blocked, false);
  assert.deepEqual(stop({ code: 2, stderr: 'errors appeared\n' }), { blocked: true, reason: 'errors appeared', by: undefined });
  assert.equal(stop({ json: { decision: 'block', reason: 'fix the row' } }).reason, 'fix the row');
  assert.equal(stop({ json: { systemMessage: 'two warnings' } }).blocked, false);
  assert.equal(contextOf([{ code: 0, stdout: '', json: { hookSpecificOutput: { additionalContext: 'facts' }, systemMessage: 'shown' } }, { code: 0, stdout: 'plain', json: null }]), 'facts\nshown\nplain');
});

test('permissions.deny: the kit\'s Bash patterns, with * as a wildcard', () => {
  const settings = { deny: JSON.parse(fs.readFileSync(path.join(HERE, '..', 'plugin', 'templates', 'claude', 'overnight-settings.json'), 'utf8')).permissions.deny.concat(['Bash(git push * main)', 'WebFetch', 'Read(./.env)']) };
  const hit = (command) => denyRule(settings, 'Bash', { command }).rule;
  assert.equal(hit('gh pr merge 12 --squash'), 'Bash(gh pr merge *)');
  assert.equal(hit('curl https://x.example -T site.zip'), 'Bash(curl * -T *)');
  assert.equal(hit('git push origin main'), 'Bash(git push * main)');
  assert.equal(hit('git push -u origin t1-footer'), null);
  assert.equal(hit('echo ssh is a word here'), null);
  assert.equal(denyRule(settings, 'WebFetch', {}).rule, 'WebFetch');
  assert.deepEqual(denyRule(settings, 'Read', { file_path: '.env' }), { rule: null, unknown: ['Read(./.env)'] }, 'a file rule is reported, not judged');
  assert.deepEqual(unknownDenyRules(settings), ['Read(./.env)']);
  assert.deepEqual(unknownDenyRules({ deny: JSON.parse(fs.readFileSync(path.join(HERE, '..', 'plugin', 'templates', 'claude', 'overnight-settings.json'), 'utf8')).permissions.deny }), [], 'the fake can judge every deny rule the kit ships');
});

test('permissions.deny: each part of a compound command is tried; text inside quotes is not a command', () => {
  assert.deepEqual(splitCommands('cd site && ssh host "a; b" | tee log; echo \'x && y\'\nls & wait || true'), ['cd site', 'ssh host "a; b"', 'tee log', "echo 'x && y'", 'ls', 'wait', 'true']);
  const settings = { deny: ['Bash(ssh *)', 'Bash(gh pr merge *)'] };
  const hit = (command) => denyRule(settings, 'Bash', { command }).rule;
  assert.equal(hit('cd site && ssh host uptime'), 'Bash(ssh *)');
  assert.equal(hit('git fetch; gh pr merge 3 || true'), 'Bash(gh pr merge *)');
  assert.equal(hit('echo "then ssh host uptime" && ls'), null);
});

// ---------------------------------------------------------------- the fake against the recordings
test('the fake claude sends each hook the fields the real one was recorded sending, in the same order', posix, async () => {
  const project = path.join(TMP, 'shape'), log = path.join(TMP, 'shape.jsonl');
  const rec = (label) => ({ type: 'command', command: process.execPath, args: [RECORDER, label, log, '0'] });
  const every = (label, matcher) => [{ ...(matcher ? { matcher } : {}), hooks: [rec(label)] }];
  hookProject({});
  fs.mkdirSync(path.join(project, '.claude', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(project, '.claude', 'agents', 'builder.md'), '---\nname: builder\nisolation: worktree\n---\nBuild.\n');
  fs.writeFileSync(path.join(project, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: every('pre', '*'), PostToolUse: every('post', '*'), SessionStart: every('sessionstart'), SessionEnd: every('sessionend'), Stop: every('stop'), SubagentStart: every('subagentstart'), SubagentStop: every('subagentstop'), UserPromptSubmit: every('userprompt') } }));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: project });
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'start');

  const session = new Session({ project, home: path.join(TMP, 'home'), permissionMode: 'acceptEdits' });
  await session.start('do the five steps');
  const s = session.root;
  await s.bash('echo hello > note.txt');
  await s.read('note.txt');
  await s.edit('note.txt', 'hello', 'hello world');
  const built = await s.agent('builder', 'tiny edit', async (a) => { await a.write('sub.txt', 'from builder\n'); await a.edit('sub.txt', 'from builder', 'from builder 2'); await a.bash('git status --short'); return 'I created `sub.txt`.'; });
  assert.equal(built.report, null, 'the Agent tool returns at launch: the builder works in the background');
  await built.wait(); // the turn ends (Stop) while the builder runs; its report then starts the next turn
  await s.endTurn('Builder finished.');
  await session.end();
  assert.equal(fs.readFileSync(path.join(built.worktree, 'sub.txt'), 'utf8'), 'from builder 2\n');
  assert.equal(built.branch, `worktree-agent-${built.agentId}`);

  const mine = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const kind = (i) => [i.hook_event_name, i.tool_name || '', i.agent_id ? 'agent' : 'main'].join(' ');
  const recorded = new Map(day.map((r) => [kind(r.input), r.input]));
  const seen = new Set();
  for (const { input, env, processCwd } of mine) {
    const real = recorded.get(kind(input));
    assert.ok(real, `no recording of ${kind(input)}`);
    assert.deepEqual(Object.keys(input), Object.keys(real), kind(input));
    if (input.tool_input) assert.deepEqual(Object.keys(input.tool_input), Object.keys(real.tool_input), `${kind(input)} tool_input`);
    assert.equal(processCwd, input.cwd);
    assert.equal(env.CLAUDE_PROJECT_DIR, project);
    assert.equal(env.CLAUDE_CODE_SESSION_ID, input.session_id);
    seen.add(kind(input));
  }
  // every kind of call in the recorded day session was replayed
  assert.deepEqual([...seen].sort(), [...recorded.keys()].sort());
  const sub = mine.filter((r) => r.input.agent_id);
  assert.ok(sub.every((r) => r.input.cwd === built.worktree && r.input.agent_type === 'builder' && r.input.session_id === session.id));
  assert.match(built.agentId, /^a[0-9a-f]{16}$/, 'the recorded agent ids are "a" and 16 hex digits');

  // the same rhythm as the recording: Stop with the builder still running, SubagentStop, its report as a prompt, Stop
  const rhythm = (rows) => rows.map((r) => r.label || r.hook).filter((l) => /^(stop|subagentstop|userprompt)$/.test(l));
  assert.deepEqual(rhythm(mine), rhythm(day));
  const tasks = (rows) => rows.filter((r) => r.input.hook_event_name === 'Stop').map((r) => r.input.background_tasks.map((t) => [t.type, t.status, t.agent_type]));
  assert.deepEqual(tasks(mine), tasks(day));
  assert.deepEqual(session.stops.map((x) => [x.blocked, x.running]), [[false, 1], [false, 0]]);
  // the report is the recorded task notification with this agent's values, and nothing else changed
  const recordedNote = of(day, 'UserPromptSubmit')[1].input.prompt, myNote = mine.filter((r) => r.input.hook_event_name === 'UserPromptSubmit')[1].input.prompt;
  const tags = (text) => text.match(/<\/?[a-z_-]+>/g);
  assert.deepEqual(tags(myNote), tags(recordedNote));
  assert.ok(myNote.includes(`<task-id>${built.agentId}</task-id>`) && myNote.includes('<result>I created `sub.txt`.</result>') && myNote.includes(`<worktreePath>${built.worktree}</worktreePath>`));
  assert.doesNotMatch(myNote, /<[A-Z]+-\d+>|<PROJECT>|<TMP>/, 'no placeholder of the fixture is left in it');
  assert.doesNotMatch(taskNotification({ agentId: 'a1', toolUseId: 't', description: 'd', report: 'r', worktree: null, branch: null, outputFile: 'o' }), /<worktree>/);
});

test('the fake claude: a blocked Stop is fired again with stop_hook_active, and every Stop\'s answer is kept', posix, async () => {
  const hook = 'let d = ""; process.stdin.on("data", (c) => d += c).on("end", () => { const i = JSON.parse(d); if (!i.stop_hook_active && require("fs").existsSync("broken")) console.log(JSON.stringify({ decision: "block", reason: "errors appeared" })); })';
  const out = fs.mkdtempSync(path.join(TMP, 'out'));
  const session = new Session({ project: hookProject({ '.claude/settings.json': { hooks: { Stop: [{ hooks: [node(hook)] }] } }, broken: '' }), out });
  const s = session.root;
  await session.start('go');
  let told = '';
  const first = await s.endTurn('done', { onBlock: async (reason) => { told = reason; await s.bash('rm broken'); } });
  assert.deepEqual([first.blocked, first.reason, first.again.blocked, told], [true, 'errors appeared', false, 'errors appeared']);
  await s.bash('true'); // the next turn
  assert.equal((await s.endTurn('done')).blocked, false);
  assert.deepEqual(session.stops.map((x) => x.blocked), [true, false]);
  const fired = fs.readFileSync(path.join(out, 'night-transcript.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.event === 'Stop').map((e) => e.input.stop_hook_active);
  assert.deepEqual(fired, [false, true, false]);
});

test('the fake claude: SessionStart hooks get CLAUDE_ENV_FILE and what they export reaches every Bash call', posix, async () => {
  const hook = 'require("fs").appendFileSync(process.env.CLAUDE_ENV_FILE, "export FROM_SESSION_START=yes\\n")';
  const seen = 'console.log(process.env.CLAUDE_ENV_FILE ? "has it" : "none")';
  const out = fs.mkdtempSync(path.join(TMP, 'out'));
  const session = new Session({ project: hookProject({ '.claude/settings.json': { hooks: { SessionStart: [{ hooks: [node(hook)] }], UserPromptSubmit: [{ hooks: [node(seen)] }] } } }), out });
  assert.equal((await session.root.bash('echo ${FROM_SESSION_START:-unset}')).stdout, 'unset');
  await session.start('go');
  assert.equal((await session.root.bash('echo $FROM_SESSION_START')).stdout, 'yes');
  const log = fs.readFileSync(path.join(out, 'night-transcript.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(log.find((e) => e.event === 'UserPromptSubmit').hooks[0].stdout.trim(), 'none', 'only SessionStart hooks get the variable');
});

test('the fake claude: Edit needs old_string to be there, and to be there once unless replace_all', posix, async () => {
  const project = hookProject({ 'a.txt': 'cost $1, cost $1, total $&\n' });
  const s = new Session({ project }).root;
  assert.match((await s.edit('a.txt', 'missing', 'x')).error, /not found/);
  assert.match((await s.edit('a.txt', 'cost $1', 'x')).error, /2 matches/);
  assert.equal((await s.edit('a.txt', 'total $&', 'sum $& $1')).error, undefined);
  assert.equal(fs.readFileSync(path.join(project, 'a.txt'), 'utf8'), 'cost $1, cost $1, sum $& $1\n', 'the new text is written as it is, $ signs too');
  await s.edit('a.txt', 'cost $1', 'price', { replaceAll: true });
  assert.equal(fs.readFileSync(path.join(project, 'a.txt'), 'utf8'), 'price, price, sum $& $1\n');
});

test('the fake claude: a refused call runs nothing and has no PostToolUse; an "ask" is refused when nobody can answer', posix, async () => {
  const deny = 'let d = ""; process.stdin.on("data", (c) => d += c).on("end", () => { const i = JSON.parse(d); const c = i.tool_input.command || ""; if (/deploy/.test(c)) { console.error("no deploys at night"); process.exit(2); } if (/risky/.test(c)) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "sure?" } })); })';
  const files = (night) => ({ '.claude/settings.json': { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [node(deny)] }] }, permissions: { deny: ['Bash(ssh *)'], ...(night ? { denyInsteadOfPrompting: true } : {}) } } });
  const out = fs.mkdtempSync(path.join(TMP, 'out'));
  const nightS = new Session({ project: hookProject(files(true)), out });
  const s = nightS.root;
  const refused = await s.bash('./deploy.sh && touch deployed');
  assert.deepEqual([refused.blocked, refused.reason, refused.shown], [true, 'no deploys at night', 'PreToolUse:Bash hook error: no deploys at night']);
  assert.ok(!fs.existsSync(path.join(nightS.project, 'deployed')));
  assert.equal((await s.bash('ssh host true')).by, 'permissions.deny Bash(ssh *)');
  assert.deepEqual((({ blocked, asked }) => [blocked, asked])(await s.bash('echo risky', { approve: true })), [true, true]);
  assert.equal((await s.bash('echo fine')).stdout, 'fine');
  const log = fs.readFileSync(path.join(out, 'night-transcript.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(log.filter((e) => e.event === 'PreToolUse').length, 4);
  assert.equal(log.filter((e) => e.event === 'PostToolUse').length, 1);
  const dayS = new Session({ project: hookProject(files(false)) }).root;
  assert.equal((await dayS.bash('echo risky')).blocked, true, 'by day an unanswered ask does not run');
  assert.equal((await dayS.bash('echo risky', { approve: true })).stdout, 'risky');
});
