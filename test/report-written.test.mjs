import './home.mjs';
// A session cannot pass its own work: the report-written hook (who wrote a verdict file) and the question `verdict`
// and `status … ✅` ask before a PASS goes on record (src/registry/written.mjs holds the list of what must hold).
// The hook inputs are the recorded ones (test/night/fixtures, Claude Code 2.1.340) with the paths and the agent set.
// The routes are walked in test/task-verdict-routes*.test.mjs; here each case is shown once. Offline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ENV, KIT, attempt, cleanup, common, craft, project, record, reg, verifierWrote } from './task-kit.mjs';

after(cleanup);
const HOOKS = path.join(KIT, 'plugin', 'templates', 'claude', 'hooks'), HOOK = path.join(HOOKS, 'report-written.mjs');
const day = fs.readFileSync(path.join(KIT, 'test', 'night', 'fixtures', 'day-session.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).input);
// the recorded PostToolUse input of a subagent's call (sub true) or of the main session's
const recorded = (tool, sub = true) => day.find((i) => i.hook_event_name === 'PostToolUse' && i.tool_name === tool && !!i.agent_id === sub);
const log = (p) => { try { return fs.readFileSync(path.join(p.state, 'tasks', '.written.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
// One hook run, as Claude Code starts it: the input on stdin, the project in CLAUDE_PROJECT_DIR. It never answers.
function hook(p, input, { file = HOOK, night = false, raw = null } = {}) {
  const r = spawnSync(process.execPath, [file], { cwd: p.root, input: raw ?? JSON.stringify(input), env: { ...ENV, CLAUDE_PROJECT_DIR: p.root, ...(night ? { OVERNIGHT: '1' } : {}) }, encoding: 'utf8' });
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], 'the hook prints nothing and exits 0');
  return log(p);
}
// A tool call that has happened: the file is on disk, then PostToolUse fires. who: 'verifier' | 'builder' | 'main' …
function wrote(p, rel, text, { who = 'verifier', tool = 'Write', night = false } = {}) {
  fs.mkdirSync(path.dirname(path.join(p.root, rel)), { recursive: true }); fs.writeFileSync(path.join(p.root, rel), text);
  const base = { ...recorded(tool, who !== 'main'), cwd: p.root, tool_input: tool === 'Bash' ? { command: `cat > ${rel} <<'EOF'\n${text}EOF` } : { file_path: path.join(p.root, rel), content: text } };
  return hook(p, who === 'main' ? base : { ...base, agent_type: who }, { night });
}
// A task a builder handed in from its worktree; rel(label) is the report path on that commit.
function handedIn(rows = ['⬜ OPEN']) {
  const p = project(rows); p.w1 = p.wt('w1'); p.night();
  craft(p, record('T-1', [attempt({ worktree: p.w1, branch: 'w1', commonDir: common(p), base: p.base })]));
  p.s7 = p.commit(p.w1, 'one.txt', 'one\n').slice(0, 7);
  assert.equal(reg(p.w1, ['status', 'T-1', '🔧 BUILT']).code, 0);
  p.rel = (label = '') => `.claude/reports/T-1-verify-${p.s7}${label ? `-${label}` : ''}.md`;
  p.text = (verdict = 'PASS') => `VERDICT: ${verdict} · checks · ${p.s7} · 2026-12-14\n${verdict === 'PARTIAL' ? 'NOT MEASURED: the preview\n' : ''}`;
  return p;
}
const files = (p) => [fs.readFileSync(path.join(p.root, '.claude', 'TASKS.md'), 'utf8'), fs.readFileSync(p.file('T-1'), 'utf8')];

test('recorded: a subagent\'s Write, Edit and Bash fire PostToolUse with agent_id, agent_type and duration_ms; the main session\'s have no agent_id', () => {
  for (const tool of ['Write', 'Edit', 'Bash']) { const i = recorded(tool); assert.ok(i.agent_id && i.agent_type === 'builder' && Number.isFinite(i.duration_ms) && i.tool_response, tool); }
  for (const tool of ['Edit', 'Bash']) assert.equal(recorded(tool, false).agent_id, undefined, tool);
});

test('a verifier agent\'s report: the hook records it, and its PASS closes the task as a verifier\'s PASS, by day and overnight', () => {
  for (const night of [false, true]) {
    const p = handedIn(), lines = wrote(p, p.rel(), p.text(), { night });
    assert.equal(lines.length, 1);
    assert.deepEqual([lines[0].name, lines[0].type, lines[0].tool, lines[0].agent, lines[0].hash.length], [path.basename(p.rel()), 'verifier', 'Write', recorded('Write').agent_id, 64]);
    assert.ok(JSON.stringify(lines[0]).length < 512, 'one small append: parallel hooks need no lock');
    const r = reg(p.root, ['verdict', 'T-1', p.rel()], { night });
    assert.equal(r.code, 0, r.out);
    assert.match(p.row('T-1'), /\| ✅ VERIFIED verifier PASS sha /);
    assert.deepEqual([p.rec('T-1').pass.by, p.rec('T-1').checks[0].by], ['verifier', 'verifier']);
  }
});

test('a report the session wrote itself: its PASS is refused with nothing written (exit 1 by day, 3 overnight); by day the user\'s word passes it, and it is never called a verifier\'s PASS', () => {
  const p = handedIn();
  assert.deepEqual(wrote(p, p.rel(), p.text(), { who: 'main', tool: 'Edit' }), [], 'the main session\'s write leaves no record');
  const before = files(p), byDay = reg(p.root, ['verdict', 'T-1', p.rel()]), byNight = reg(p.root, ['verdict', 'T-1', p.rel()], { night: true });
  assert.deepEqual([byDay.tag, byNight.tag], ['1 unproven', '3 unproven'], byDay.out + byNight.out);
  assert.match(byDay.j.error.message, /no verifier agent is on record as the writer of \.claude\/reports\/T-1-verify-\w+\.md as it is now.*a session does not pass its own work/);
  assert.equal(byDay.j.next, `registry.mjs verdict T-1 ${p.rel()} --reason "<what the user said>"   (only on the user's word; else a fresh verifier agent writes a new report, under a new name)`);
  assert.match(byNight.j.next, /^a fresh verifier agent checks the commit and writes its own report under a new name/);
  assert.doesNotMatch(byNight.j.next + byNight.j.error.message, /--reason/, 'overnight there is no way out');
  assert.deepEqual(files(p), before, 'a refusal writes nothing');
  assert.equal(reg(p.root, ['verdict', 'T-1', p.rel(), '--reason', 'the owner looked at it and said ship'], { night: true }).tag, '3 unproven', 'overnight --reason changes nothing');
  const said = reg(p.root, ['verdict', 'T-1', p.rel(), '--reason', 'the owner looked at it and said ship']);
  assert.equal(said.code, 0, said.out);
  assert.match(said.result, /✅ VERIFIED: passed on the user's word \(no verifier's PASS\)/);
  assert.match(p.row('T-1'), /\| ✅ VERIFIED passed on the user's word: the owner looked at it and said ship · sha \w{7} · /);
  assert.doesNotMatch(p.row('T-1'), /verifier PASS/);
  assert.deepEqual([p.rec('T-1').pass.by, p.rec('T-1').pass.reason, p.rec('T-1').checks[0].by], ['user', 'the owner looked at it and said ship', 'user']);
  assert.match(reg(p.root, ['show', 'T-1']).out, /state: passed on the user's word \(\\?"the owner looked at it and said ship\\?"\), no verifier's PASS, on record/);
});

test('only the kit\'s verifier, as a subagent, leaves a record: not a builder, not a main session started with --agent verifier, not another plugin\'s verifier', () => {
  const p = handedIn(), w = recorded('Write');
  assert.deepEqual(wrote(p, p.rel(), p.text(), { who: 'builder' }), []);
  assert.deepEqual(wrote(p, p.rel(), p.text(), { who: 'other-plugin:verifier' }), []);
  assert.deepEqual(hook(p, { ...w, cwd: p.root, agent_id: undefined, agent_type: 'verifier', tool_input: { file_path: path.join(p.root, p.rel()) } }), [], 'agent_type alone is a main session started with --agent');
  assert.deepEqual(hook(p, { ...w, cwd: p.root, agent_type: 'verifier', hook_event_name: 'PreToolUse', tool_input: { file_path: path.join(p.root, p.rel()) } }), [], 'before the call nothing is written yet');
  assert.deepEqual(hook(p, { ...w, cwd: p.root, agent_type: 'verifier', tool_input: { file_path: path.join(p.root, 'notes.md') } }), [], 'another file');
  for (const raw of ['', 'not json', '[]', 'null', '{"hook_event_name":"PostToolUse","agent_id":"a","agent_type":"verifier","tool_input":7}']) assert.deepEqual(hook(p, null, { raw }), []);
  assert.equal(reg(p.root, ['verdict', 'T-1', p.rel()]).tag, '1 unproven');
  assert.equal(wrote(p, p.rel(), p.text(), { who: 'clockwork-sessions:verifier' }).length, 1, 'the plugin\'s verifier is the kit\'s');
  assert.equal(reg(p.root, ['verdict', 'T-1', p.rel()]).code, 0);
});

test('a verifier\'s report the session changed afterwards is refused; with the verifier\'s own bytes back it is taken', () => {
  const p = handedIn();
  wrote(p, p.rel(), p.text('PARTIAL'));
  fs.writeFileSync(path.join(p.root, p.rel()), p.text('PASS')); // the session turns the verifier's PARTIAL into a PASS
  assert.deepEqual([reg(p.root, ['verdict', 'T-1', p.rel()]).tag, reg(p.root, ['verdict', 'T-1', p.rel()], { night: true }).tag], ['1 unproven', '3 unproven']);
  const q = handedIn();
  wrote(q, q.rel(), q.text());
  fs.appendFileSync(path.join(q.root, q.rel()), 'Passes: one more, added by the session\n');
  assert.equal(reg(q.root, ['verdict', 'T-1', q.rel()], { night: true }).tag, '3 unproven');
  fs.writeFileSync(path.join(q.root, q.rel()), q.text());
  assert.equal(reg(q.root, ['verdict', 'T-1', q.rel()], { night: true }).code, 0, 'the same bytes the verifier wrote');
});

test('a verifier\'s shell write is recorded (a heredoc, PowerShell); a command that only reads a report the session wrote records nothing', () => {
  const p = handedIn();
  assert.equal(wrote(p, p.rel(), p.text(), { tool: 'Bash' }).length, 1);
  assert.equal(reg(p.root, ['verdict', 'T-1', p.rel()], { night: true }).code, 0);
  const q = handedIn(), abs = path.join(q.root, q.rel());
  fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, q.text());
  const old = new Date(Date.now() - 60_000); fs.utimesSync(abs, old, old); // the session wrote it a minute ago
  const bash = { ...recorded('Bash'), cwd: q.root, agent_type: 'verifier' };
  assert.deepEqual(hook(q, { ...bash, tool_input: { command: `cat ${q.rel()} && cp ${q.rel()} /dev/null` }, duration_ms: 40 }), [], 'not written while the command ran');
  assert.equal(reg(q.root, ['verdict', 'T-1', q.rel()]).tag, '1 unproven');
  fs.writeFileSync(abs, q.text()); // now the verifier's own command writes it: by its name alone, from another folder
  assert.equal(hook(q, { ...bash, cwd: q.w1, tool_name: 'PowerShell', tool_input: { command: `Set-Content -Path "${abs}" -Value $report` }, duration_ms: 40 }).length, 1);
  const r = handedIn(); fs.mkdirSync(path.dirname(path.join(r.root, r.rel())), { recursive: true }); fs.writeFileSync(path.join(r.root, r.rel()), r.text());
  assert.equal(hook(r, { ...bash, cwd: r.w1, tool_input: { command: `node write-report.js T-1-verify-${r.s7}.md` }, duration_ms: 900 }).length, 1, 'a name with no folder is looked up in the reports folder');
});

test('bad news needs no record: a BLOCK and a PARTIAL the session wrote count, by day and overnight; next to them an unrecorded PASS changes nothing', () => {
  for (const night of [false, true]) {
    const p = handedIn();
    wrote(p, p.rel('notes'), p.text('PARTIAL'), { who: 'main', tool: 'Edit' }); wrote(p, p.rel(), p.text(), { who: 'main', tool: 'Edit' });
    const partial = reg(p.root, ['verdict', 'T-1', p.rel(), p.rel('notes')], { night });
    assert.equal(partial.code, 0, partial.out);
    assert.match(p.row('T-1'), /🔧 BUILT not measured \(1 of 2\)/);
    assert.equal(p.rec('T-1').pass, null);
    wrote(p, p.rel('refuter'), p.text('BLOCK'), { who: 'main', tool: 'Edit' });
    assert.equal(reg(p.root, ['verdict', 'T-1', p.rel('refuter')], { night }).code, 0);
    assert.match(p.row('T-1'), /⬜ OPEN verifier BLOCK/);
  }
});

test('a close that rests on the file alone (a legacy record, not a git project) asks the same: a verifier\'s record, or by day the user\'s word', () => {
  const p = project(['🔧 BUILT', '🔧 BUILT', '🔧 BUILT']); p.night();
  for (const id of ['T-1', 'T-2', 'T-3']) craft(p, record(id, [], { legacy: true }));
  const s7 = p.base.slice(0, 7), rel = (id) => `.claude/reports/${id}-verify-${s7}.md`, text = `VERDICT: PASS · checks · ${s7} · 2026-12-14\n`;
  const close = (id, opts, ...more) => reg(p.root, ['status', id, `✅ VERIFIED verifier PASS sha ${s7} · ${rel(id)}`, ...more], opts);
  for (const id of ['T-1', 'T-2', 'T-3']) wrote(p, rel(id), text, { who: id === 'T-3' ? 'verifier' : 'main', tool: id === 'T-3' ? 'Write' : 'Edit' });
  const md = fs.readFileSync(path.join(p.root, '.claude', 'TASKS.md'), 'utf8');
  assert.deepEqual([close('T-1').tag, close('T-1', { night: true }).tag, close('T-1', { night: true }, '--reason', 'said so').tag], ['1 unproven', '3 unproven', '3 unproven']);
  assert.equal(close('T-1').j.next, `registry.mjs status T-1 "✅ VERIFIED verifier PASS sha ${s7} · ${rel('T-1')}" --reason "<what the user said>"   (only on the user's word; else a fresh verifier agent writes a new report, under a new name)`);
  assert.equal(fs.readFileSync(path.join(p.root, '.claude', 'TASKS.md'), 'utf8'), md, 'a refusal writes nothing');
  assert.equal(close('T-1', {}, '--reason', 'the owner said ship').code, 0);
  assert.match(p.row('T-1'), /✅ VERIFIED .* · passed on the user's word · the owner said ship \|$/);
  assert.equal(reg(p.root, ['verdict', 'T-2', rel('T-2')]).tag, '1 unproven', 'the same through verdict');
  assert.equal(close('T-3', { night: true }).code, 0, 'a verifier\'s report closes it, overnight too');
  assert.equal(close('T-3', { night: true }).code, 0, 'a task already verified stays verified: nothing is asked again');

  const q = project(['🔧 BUILT', '🔧 BUILT'], { git: false });
  for (const [id, who] of [['T-1', 'main'], ['T-2', 'verifier']]) wrote(q, `.claude/reports/${id}-verify-abc1234.md`, 'VERDICT: PASS · checks · abc1234 · 2026-12-14\n', { who, tool: who === 'main' ? 'Edit' : 'Write' });
  const v = (id, ...more) => reg(q.root, ['verdict', id, `.claude/reports/${id}-verify-abc1234.md`, ...more]);
  assert.equal(v('T-1').tag, '1 unproven');
  assert.equal(v('T-1', '--reason', 'the owner said ship').code, 0);
  assert.match(q.row('T-1'), /\| ✅ VERIFIED passed on the user's word: the owner said ship · sha abc1234 /);
  assert.equal(v('T-2').code, 0);
  assert.match(q.row('T-2'), /\| ✅ VERIFIED verifier PASS sha abc1234 /);
});

test('before the upgrade: a PASS already on record still closes after the user\'s look, and a verified task takes a late report as before', () => {
  const p = handedIn(), sha = p.rec('T-1').attempts[0].sha;
  fs.mkdirSync(path.join(p.root, '.claude', 'reports'), { recursive: true }); fs.writeFileSync(path.join(p.root, p.rel()), p.text());
  const st = p.rec('T-1'), hash = reg(p.root, ['verdict', 'T-1', p.rel(), '--look-owed', '--reason', 'x']); // how the released tool left it: no `by`
  assert.equal(hash.code, 0);
  const now = p.rec('T-1'); delete now.pass.by; delete now.pass.reason; for (const c of now.checks) { delete c.by; delete c.reason; }
  assert.deepEqual([now.pass.sha, st.attempts[0].sha], [sha, sha]);
  fs.writeFileSync(p.file('T-1'), JSON.stringify(now));
  const close = reg(p.root, ['status', 'T-1', `✅ VERIFIED the user's look 2026-12-14 · verifier PASS ${p.rel()}`], { night: true });
  assert.equal(close.code, 0, close.out);
  wrote(p, p.rel('late'), p.text('BLOCK'), { who: 'main', tool: 'Edit' });
  assert.equal(reg(p.root, ['verdict', 'T-1', p.rel('late')]).code, 0);
  assert.match(p.row('T-1'), /⬜ OPEN verifier BLOCK after PASS/);
});

test('the record is the tool\'s own: overnight both guards refuse a write to it, as to the task records', () => {
  const p = handedIn(), target = path.join(p.state, 'tasks', '.written.jsonl');
  const guard = (file, input) => spawnSync(process.execPath, [path.join(HOOKS, file)], { cwd: p.root, input: JSON.stringify({ session_id: 's', cwd: p.root, hook_event_name: 'PreToolUse', ...input }), env: { ...ENV, CLAUDE_PROJECT_DIR: p.root, OVERNIGHT: '1' }, encoding: 'utf8' });
  assert.equal(guard('guard-edit.mjs', { tool_name: 'Write', tool_input: { file_path: target, content: '{}' } }).status, 2);
  assert.equal(guard('guard-bash.mjs', { tool_name: 'Bash', tool_input: { command: `echo '{"name":"x"}' >> .claude/.state/tasks/.written.jsonl` } }).status, 2);
  verifierWrote(p.root, (fs.mkdirSync(path.join(p.root, '.claude', 'reports'), { recursive: true }), fs.writeFileSync(path.join(p.root, p.rel()), p.text()), p.rel()));
  assert.equal(reg(p.root, ['check']).code, 0, 'the record file is not taken for a task record');
});

test('an upgrade from 2.7.0 wires the hook: the earlier default settings get PostToolUse added and nothing else changes; the installed hook then records', () => {
  const kit = path.join(KIT, 'plugin'), history = JSON.parse(fs.readFileSync(path.join(kit, 'hook-history.json'), 'utf8')).settings, tpl = JSON.parse(fs.readFileSync(path.join(kit, 'templates', 'claude', 'settings.json'), 'utf8'));
  const was = history.at(-2).hooks; // the wiring 2.6.0 and 2.7.0 shipped
  assert.equal(was.PostToolUse, undefined);
  assert.deepEqual(tpl.hooks.PostToolUse, [{ matcher: 'Write|Edit|Bash|PowerShell', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/hooks/report-written.mjs'], timeout: 10 }] }]);
  const { PostToolUse, ...rest } = tpl.hooks;
  assert.deepEqual(rest, was, 'no other wiring changed');
  const p = handedIn(), mine = { type: 'command', command: 'echo mine' };
  fs.writeFileSync(path.join(p.root, '.claude', 'settings.json'), JSON.stringify({ hooks: { ...was, PostToolUse: [{ matcher: 'Write', hooks: [mine] }] } }));
  const r = spawnSync(process.execPath, [path.join(kit, 'install.mjs'), p.root, '--apply', '--stack', 'other', '--project', 'x'], { env: { ...ENV, CLOCKWORK_SYNCED_ROOTS: '' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const now = JSON.parse(fs.readFileSync(path.join(p.root, '.claude', 'settings.json'), 'utf8')).hooks;
  assert.deepEqual(now.PostToolUse, [{ matcher: 'Write', hooks: [mine] }, ...tpl.hooks.PostToolUse], 'added next to the user\'s own PostToolUse hook');
  assert.deepEqual({ ...now, PostToolUse: undefined }, { ...was, PostToolUse: undefined });
  assert.equal(wrote(p, p.rel(), p.text(), {}).length, 1);
  const installed = path.join(p.root, '.claude', 'hooks', 'report-written.mjs');
  fs.writeFileSync(path.join(p.root, p.rel('r2')), p.text());
  assert.equal(hook(p, { ...recorded('Write'), cwd: p.root, agent_type: 'verifier', tool_input: { file_path: path.join(p.root, p.rel('r2')) } }, { file: installed }).length, 2, 'the project\'s own copy of the hook and tool');
});

test('a report the verifier wrote in another folder and the session copied in with `report --from` is the verifier\'s: the record goes by name and bytes', () => {
  const p = handedIn(), name = path.basename(p.rel());
  assert.equal(wrote(p, path.join('..', 'w1', name), p.text()).length, 1, 'written in the builder\'s worktree');
  assert.equal(reg(p.root, ['report', name, '--from', path.join(p.w1, name)]).code, 0);
  assert.equal(reg(p.root, ['verdict', 'T-1', p.rel()], { night: true }).code, 0);
});

test('verify-plan names the reports folder for the run\'s writing agent when the registry folder is not .claude', () => {
  const tpl = path.join(KIT, 'plugin', 'templates', 'claude'), plan = (registryDir) => {
    const p = project(['⬜ OPEN'], { git: false, config: { registryDir } });
    fs.mkdirSync(path.join(p.root, '.claude', 'rules'), { recursive: true }); fs.copyFileSync(path.join(tpl, 'rules', 'design-system.md'), path.join(p.root, '.claude', 'rules', 'design-system.md'));
    const r = spawnSync(process.execPath, [path.join(tpl, 'tools', 'verify-plan.mjs'), JSON.stringify({ url: 'https://p.example', sha: 'abc1234', pages: ['/'] })], { cwd: p.root, env: ENV, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout.split('\n')[0]).reportsDir;
  };
  assert.deepEqual([plan('PM'), plan('.claude')], ['PM/reports', undefined]);
  assert.match(fs.readFileSync(path.join(tpl, 'workflows', 'verify-change.js'), 'utf8'), /A\.reportsDir \|\| '\.claude\/reports'/);
});
