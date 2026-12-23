import './home.mjs';
// The learning loop (plugin/learn/learn.mjs): counting, the one change on trial, cost and size, on invented sessions.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TEST_HOME } from './home.mjs';
import { chance, visibleDrop, verdict } from '../plugin/learn/learn.mjs';

const TOOL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'learn', 'learn.mjs');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw learn '))); after(() => fs.rmSync(TMP, { recursive: true, force: true }));
let n = 0, home, projects;
beforeEach(() => { home = path.join(TMP, `home ${++n}`); projects = path.join(TMP, `projects ${n}`); fs.mkdirSync(projects, { recursive: true }); });
const run = (...a) => { const r = spawnSync(process.execPath, [TOOL, ...a, '--home', home, '--projects', projects], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };
const ok = (...a) => { const r = run(...a); assert.equal(r.code, 0, r.out); return r.out; };
const conf = (f) => { const p = path.join(home, 'config.json'), c = JSON.parse(fs.readFileSync(p, 'utf8')); if (f) { f(c); fs.writeFileSync(p, JSON.stringify(c)); } return c; };
const ledger = () => fs.readFileSync(path.join(home, 'data', 'ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const at = (day, s) => new Date(Date.now() - day * 864e5 + s * 1000).toISOString();
const user = (ts, text, origin = { kind: 'human' }) => ({ type: 'user', timestamp: ts, ...(origin ? { origin } : {}), message: { content: text } });
const claude = (ts, id, text, usage = { input_tokens: 10, output_tokens: 5 }, model = 'claude-opus-5-5') => ({ type: 'assistant', timestamp: ts, message: { id, model, usage, content: [{ type: 'text', text }] } });
const session = (name, rows, project = '-Users-x-site') => { const d = path.join(projects, project); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${name}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n')); };
const talk = (name, day, texts, project) => session(name, texts.flatMap((t, i) => [user(at(day, i * 10), t), claude(at(day, i * 10 + 5), `${name}-${i}`, `reply ${i}`)]), project);
// A judge that marks each message starting with "No," as a correction in the group named after it.
function judge(edit = (x) => x) {
  const w = path.join(home, 'data', 'work'), idx = new Map(fs.readFileSync(path.join(w, 'index.jsonl'), 'utf8').split('\n').map((l) => JSON.parse(l)).map((m) => [m.id, m]));
  for (const b of fs.readdirSync(w).filter((f) => f.startsWith('batch'))) {
    const ids = [...fs.readFileSync(path.join(w, b), 'utf8').matchAll(/^\[([0-9a-f]{10})\]$/gm)].map((x) => x[1]);
    const rows = ids.filter((i) => /^No, /.test(idx.get(i).text)).map((id) => ({ id, group: idx.get(id).text.split(' ')[1], quote: idx.get(id).text.slice(0, 40) }));
    fs.writeFileSync(path.join(w, b.replace('batch', 'labels').replace('.txt', '.jsonl')), edit([...rows, { done: true, items: ids.length }]).map((x) => JSON.stringify(x)).join('\n'));
  }
}

test('init writes a neutral config with the rule files it finds, and keeps an existing one', () => {
  const dir = process.env.CLAUDE_CONFIG_DIR; fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'Be brief.\n@~/.claude/tone.md\n@missing.md\n'); fs.writeFileSync(path.join(dir, 'tone.md'), 'one two three\n');
  assert.match(run('report').out, /^ERR no config[\s\S]*NEXT: .*init/); assert.equal(run('report').code, 1);
  ok('init'); assert.deepEqual(conf().limits.rules.files, ['~/.claude/CLAUDE.md', '~/.claude/tone.md']);
  conf((c) => { c.trialMessages = 7; }); assert.match(ok('init'), /kept your config/); assert.equal(conf().trialMessages, 7);
  assert.match(ok('size', '--save'), /7 of 2000 words/); fs.appendFileSync(path.join(dir, 'tone.md'), 'four\n'); assert.match(ok('size'), /tone\.md: 4 \(\+1 since/);
  assert.ok(home.startsWith(TMP) && !fs.existsSync(path.join(TEST_HOME, '.claude', 'clockwork-learn')), 'nothing outside --home');
});

test('only typed messages count: no scripts, tool results or other sessions\' messages; a fork counts once; excluded projects stay out', () => {
  ok('init');
  const first = [user(at(3, 0), 'Make a page'), claude(at(3, 1), 'a', 'done'), user(at(3, 2), 'No, goal is another page')];
  session('aaaaaaaa', first); session('bbbbbbbb', [...first, claude(at(3, 3), 'b', 'ok'), user(at(1, 0), 'Thanks')]);
  session('00000000', [claude(at(1, 5), 'z', 'summary'), ...first]); // resumed later: starts with its own line, repeats the old ones
  session('cccccccc', [user(at(2, 0), 'Scheduled run', null), user(at(2, 1), 'from a peer', { kind: 'peer' })]);
  talk('dddddddd', 2, ['secret work'], '-Users-x-client-acme'); conf((c) => { c.exclude = ['client-acme']; });
  assert.match(ok('status'), /^3 messages not counted yet[\s\S]*DUE: the first count/);
  ok('collect'); const all = fs.readdirSync(path.join(home, 'data', 'work')).map((f) => fs.readFileSync(path.join(home, 'data', 'work', f), 'utf8')).join('');
  assert.doesNotMatch(all, /Scheduled run|from a peer|secret work/);
  judge(); ok('import'); assert.equal(ledger().find((x) => x.other).session, 'aaaaaaaa', 'an old message belongs to the session it was typed in');
});

test('a count: batches, labels, ledger; the message text is deleted and a second collect is refused while batches wait', () => {
  ok('init'); talk('aaaaaaaa', 3, ['Start', 'No, goal was a list', 'Good', 'No, memory fails you: it is blue']);
  ok('collect'); assert.match(run('collect').out, /ERR batches of an earlier count/); judge(); assert.match(ok('import'), /OK 4 messages added/);
  assert.deepEqual(ledger().filter((x) => x.other).map((x) => x.group).sort(), ['goal', 'memory']);
  assert.ok(!fs.existsSync(path.join(home, 'data', 'work'))); assert.doesNotMatch(JSON.stringify(ledger()), /Good|Start/);
  assert.match(ok('collect'), /No new messages/); assert.match(ok('report', '--quotes'), /Misread the goal or scope \| goal \| 1\/3 \(33\.3%\)[\s\S]*"No, goal was a list"/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(home, 'data', 'ledger.jsonl')).mode & 0o77, 0, 'only the user can read it');
});

test('import refuses an unknown group, an invented quote, a message in two groups, a foreign id, unread items and a missing file, and writes nothing', () => {
  ok('init'); talk('aaaaaaaa', 3, ['Start', 'No, goal was a list']); ok('collect');
  const cases = [[(r) => [{ ...r[0], group: 'nonsense' }, r[1]], /no rule or group "nonsense"/], [(r) => [{ ...r[0], quote: 'I hate it' }, r[1]], /quote is not in the message/], [(r) => [r[0], { ...r[0], group: 'memory' }, r[1]], /in two groups/],
    [(r) => [{ ...r[0], id: '0000000000' }, r[1]], /not in this batch/], [(r) => [r[0], { done: true, items: 1 }], /read 1 of 2 items/], [(r) => [r[0]], /read null of 2 items/]];
  for (const [edit, re] of cases) { judge(edit); const r = run('import'); assert.equal(r.code, 1, r.out); assert.match(r.out, re); }
  fs.rmSync(path.join(home, 'data', 'work', 'labels-01.jsonl')); assert.match(run('import').out, /no labels file/);
  assert.ok(!fs.existsSync(path.join(home, 'data', 'ledger.jsonl'))); assert.match(ok('discard'), /batches are deleted/); assert.ok(!fs.existsSync(path.join(home, 'data', 'work')));
});

test('one change at a time; a trial names its target, its undo and a later date, and stopping it keeps the record', () => {
  ok('init'); const start = (...a) => run('trial', 'start', '--target', 'goal', '--what', 'ask first', '--undo', 'drop the line', ...a);
  assert.match(run('trial', 'start', '--target', 'nope', '--what', 'x', '--undo', 'y').out, /--target needs one of: goal/); assert.match(run('trial', 'start', '--target', 'goal', '--what', 'x').out, /--undo/);
  assert.match(start('--by', '2020-01-01').out, /date after today/); assert.match(start('--by', '2099-13-45').out, /date after today/);
  assert.equal(start().code, 0); assert.match(start().out, /ERR one change at a time/); assert.equal(conf().trial.target, 'goal');
  assert.match(run('trial', 'stop').out, /--verdict needs/); assert.match(ok('trial', 'stop', '--verdict', 'removed'), /NEXT: take it out: drop the line/);
  assert.equal(conf().trial, undefined); assert.match(fs.readFileSync(path.join(home, 'data', 'trials.jsonl'), 'utf8'), /"verdict":"removed"/); assert.equal(run('trial', 'stop', '--verdict', 'kept').code, 1);
});

test('the trial splits on when a session started, is due by messages, and the judge check flags a milder judge', () => {
  ok('init'); const no = (k) => Array.from({ length: 40 }, (_, i) => (i > 0 && i <= k ? `No, goal ${i}` : `Next ${i}`));
  talk('aaaaaaaa', 9, no(8)); talk('bbbbbbbb', 8, no(8)); ok('collect'); judge(); ok('import');
  conf((c) => { c.trialMessages = 30; c.trial = { target: 'goal', what: 'ask first', since: at(5, 0), reviewBy: '2099-01-01', undo: 'x' }; });
  talk('cccccccc', 2, no(0)); assert.match(ok('status'), /39 of 30 messages[\s\S]*DUE: the trial has enough messages/);
  ok('collect'); judge((r) => r); const out = ok('import'); assert.match(out, /Judge check .*: of 78 messages read twice, the earlier judge marked 16 as corrections and this one 16\./);
  assert.match(ok('report'), /\| Misread the goal or scope \| 16\/78 \(20\.5%\) \| 0\/39 \(0\.0%\) \| \d+% \| fewer: keep \|/);
  talk('dddddddd', 1, ['a', 'b']); ok('collect'); judge((r) => r.slice(-1)); const r = run('import');
  assert.equal(r.code, 1); assert.match(r.out, /nothing imported[\s\S]*marked 16 as corrections and this one 0\. TOO DIFFERENT: this judge is milder[\s\S]*NEXT: /); assert.equal(ledger().length, 120, 'nothing written');
  ok('import', '--accept'); assert.match(ok('report'), /can't tell: the judge was milder/); assert.equal(ledger().filter((x) => x.other).length, 16, 'reading again changes no label');
});

const no = (k, g = 'goal', len = 40) => Array.from({ length: len }, (_, i) => (i > 0 && i <= k ? `No, ${g} ${i}` : `Next ${i}`));
const onTrial = (more = {}) => conf((c) => { c.trialMessages = 30; c.trial = { target: 'goal', what: 'ask first', since: at(5, 0), reviewBy: '2099-01-01', undo: 'x' }; Object.assign(c, more); });
const line = (out) => out.split('\n').find((l) => l.startsWith('| Misread the goal or scope |'));
const baseline = () => { ok('init'); talk('aaaaaaaa', 9, no(8)); talk('bbbbbbbb', 8, no(8)); ok('collect'); judge(); ok('import'); onTrial(); };

test('a judge that was too mild stays in the verdict after a later, good count', () => {
  baseline(); talk('cccccccc', 2, no(8)); ok('collect'); judge((r) => [r[0], r.at(-1)]); assert.equal(run('import').code, 1); ok('import', '--accept');
  assert.match(line(ok('report')), /can't tell: the judge was milder/);
  talk('dddddddd', 1, ['a', 'b']); ok('collect'); judge(); ok('import'); assert.match(line(ok('report')), /can't tell: the judge was milder/);
});

test('no verdict without a usable judge check: files gone, too few corrections to compare, or a judge who moves the subject elsewhere', () => {
  baseline(); fs.rmSync(path.join(projects, '-Users-x-site'), { recursive: true }); talk('cccccccc', 2, no(0)); ok('collect'); judge(); ok('import');
  let out = ok('report'); assert.match(line(out), /can't tell: the judge could not be compared/); assert.match(out, /cleanupPeriodDays/);
  home += ' b'; projects += ' b'; fs.mkdirSync(projects); ok('init'); talk('aaaaaaaa', 9, no(4)); talk('eeeeeeee', 8, no(0, 'goal', 4)); ok('collect'); judge(); ok('import'); onTrial({ minCorrections: 2 });
  talk('cccccccc', 2, no(0, 'goal', 80)); ok('collect'); judge(); ok('import'); assert.match(line(ok('report')), /can't tell: the judge could not be compared/);
  home += ' c'; projects += ' c'; fs.mkdirSync(projects); baseline(); talk('cccccccc', 2, no(8)); ok('collect'); judge((r) => r.map((x) => (x.group ? { ...x, group: 'memory' } : x)));
  assert.match(run('import').out, /nothing imported[\s\S]*Misread the goal or scope: 16 and 0/); ok('import', '--accept'); assert.match(line(ok('report')), /can't tell/);
});

test('a judge that was too strict cannot turn a real drop into "no clear change", which would take a good change out', () => {
  baseline(); talk('cccccccc', 2, no(1)); ok('collect');
  const strict = () => { const w = path.join(home, 'data', 'work'), idx = fs.readFileSync(path.join(w, 'index.jsonl'), 'utf8').split('\n').map((l) => JSON.parse(l)); let extra = 0;
    judge((r) => [...r.slice(0, -1), ...idx.filter((m) => /^Next/.test(m.text) && (m.session === 'cccccccc' ? extra++ < 5 : Number(m.text.slice(5)) < 16)).map((m) => ({ id: m.id, group: 'goal', quote: m.text })), r.at(-1)]); };
  strict(); assert.match(run('import').out, /this judge is stricter/); ok('import', '--accept'); assert.match(line(ok('report')), /can't tell: the judge was stricter/);
});

test('a session that began before the change counts as before it, also for messages typed after', () => {
  ok('init'); session('aaaaaaaa', [user(at(9, 0), 'Start'), claude(at(9, 1), 'a', 'ok'), user(at(1, 0), 'No, goal is a list')]); ok('collect'); judge(); ok('import'); onTrial(); assert.match(line(ok('report')), /\| 1\/1 \(100\.0%\) \| - \|/);
});

test('one count that read both sides needs no check, and with nothing before the change there is no verdict', () => {
  ok('init'); talk('aaaaaaaa', 9, no(12)); talk('cccccccc', 2, no(1)); ok('collect'); judge(); ok('import'); onTrial(); assert.match(line(ok('report')), /fewer: keep/);
  conf((c) => { c.trial.since = at(30, 0); }); assert.match(line(ok('report')), /no baseline/);
});

test('the report says that choosing the biggest subject makes a drop by chance likelier', () => { baseline(); assert.match(ok('report'), /If you chose this subject because it was the biggest[\s\S]*1 in 6[\s\S]*1 in 4/); });

test('exclude: spaces, dots, case and paths work as people type them; the folders are named, an entry that matches none is a warning, and it holds after collect', () => {
  ok('init'); talk('aaaaaaaa', 2, ['secret work'], '-Users-x-client-acme'); talk('bbbbbbbb', 2, ['open work'], '-Users-x-site');
  for (const x of ['client acme', 'Client-Acme', 'client_acme', 'client.acme', '/Users/x/client acme', 'client-acme/']) {
    conf((c) => { c.exclude = [x]; }); assert.match(ok('status'), /^1 messages not counted yet[\s\S]*Left out by "[^"]*": -Users-x-client-acme/, x);
  }
  conf((c) => { c.exclude = ['client-acne']; }); assert.match(ok('status'), /WARNING: "client-acne" in exclude matches no project/);
  conf((c) => { c.exclude = ['  ']; }); assert.match(run('status').out, /^ERR .*exclude/); conf((c) => { c.exclude = []; });
  ok('collect'); judge(); conf((c) => { c.exclude = ['client acme']; }); assert.match(run('import').out, /ERR .*exclude.*discard/); assert.ok(!fs.existsSync(path.join(home, 'data', 'ledger.jsonl')));
});

test('a quote is 1 to 20 whole words of the message', () => {
  ok('init'); const long = `No, goal ${'very '.repeat(40)}wrong`; talk('aaaaaaaa', 2, ['Start', long]); ok('collect');
  for (const q of [long, ' ', 'o', 'oal', 7, null]) { judge((r) => [{ ...r[0], quote: q }, r[1]]); const r = run('import'); assert.equal(r.code, 1, String(q)); assert.match(r.out, /quote/); }
  judge((r) => [null, ...r]); assert.equal(run('import').code, 1); judge((r) => [{ ...r[0], quote: 'No, goal very' }, r[1]]); ok('import');
});

test('a rule label counts whether its id is written as a number or as text', () => {
  ok('init'); conf((c) => { c.rules = [{ id: 1, short: 'Ask', text: 't', counts: 'c', notCounts: 'n', since: at(0, 0) }]; }); talk('aaaaaaaa', 2, ['Start', 'No, a', 'No, b']); ok('collect');
  judge((r) => [...r.slice(0, -1).map(({ group, ...x }, i) => ({ ...x, rule: i ? 1 : '1' })), r.at(-1)]); ok('import'); assert.match(ok('report'), /\| 1\. Ask \| 2\/2 /);
});

test('messages typed while Claude works count; summaries, helper and hidden lines do not; an odd line stops nothing', () => {
  ok('init'); const q = (ts, prompt, origin, commandMode) => ({ type: 'attachment', timestamp: ts, attachment: { type: 'queued_command', prompt, origin, commandMode, timestamp: ts } });
  session('aaaaaaaa', [null, 7, { type: 'user', timestamp: 5, origin: { kind: 'human' }, message: { content: 'numeric time' } }, { type: 'user', timestamp: at(2, 0), origin: { kind: 'human' }, message: { content: { a: 1 } } },
    { type: 'user', timestamp: at(2, 1), origin: { kind: 'human' }, message: { content: [null, { type: 'text', text: 'Typed one' }] } }, claude(at(2, 2), 'a', 'ok'), q(at(2, 3), 'Typed while working', { kind: 'human' }, 'prompt'), q(at(2, 4), [{ type: 'text', text: 'Typed with a picture' }], { kind: 'human' }, 'prompt'),
    q(at(2, 5), 'a helper is done', { kind: 'task-notification' }, 'task-notification'), q(at(2, 6), 'from a peer', { kind: 'peer' }, 'prompt'),
    ...['isMeta', 'isSidechain', 'isCompactSummary'].map((k, i) => ({ ...user(at(2, 7 + i), `hidden ${k}`), [k]: true }))]);
  assert.match(ok('status'), /^3 messages not counted yet/); ok('cost');
});

test('the work folder holds no full reply of Claude; waiting batches are named; an import that is run again does not compare the judge with itself', () => {
  ok('init'); session('aaaaaaaa', [user(at(2, 0), 'Start'), claude(at(2, 1), 'a', `begin ${'x '.repeat(400)}MIDDLE ${'y '.repeat(400)}end`), user(at(2, 2), 'No, goal is a list')]); ok('collect');
  assert.doesNotMatch(fs.readdirSync(path.join(home, 'data', 'work')).map((f) => fs.readFileSync(path.join(home, 'data', 'work', f), 'utf8')).join(''), /MIDDLE/); assert.match(ok('status'), /batches .* still wait/);
  judge(); const w = path.join(home, 'data', 'work'), copy = `${w} copy`; fs.cpSync(w, copy, { recursive: true }); ok('import'); fs.renameSync(copy, w); ok('import');
  assert.equal(ledger().length, 2); assert.ok(!fs.existsSync(path.join(home, 'data', 'control.jsonl')));
});

test('the arithmetic: exact chance, the smallest visible drop, each verdict', () => {
  assert.ok(Math.abs(chance(5, 10, 0, 10) - 0.0625) < 1e-9); assert.equal(chance(0, 10, 0, 10), 1); assert.equal(chance(3, 10, 0, 0), 1);
  assert.ok(chance(3000, 30000, 100, 30000) < 1e-6 && chance(3000, 30000, 3000, 30000) > 0.9, 'large counts do not underflow');
  assert.equal(visibleDrop(79, 1759, 1000), 31); assert.equal(visibleDrop(1, 1759, 1000), -1);
  const v = (a, more = {}) => verdict({ b: 79, nb: 1759, a, na: 1000, min: 1000, minCorrections: 8, ...more });
  assert.deepEqual([v(20), v(45), v(70), v(20, { na: 999 }), v(20, { judge: 'milder' }), v(20, { judge: 'stricter' }), v(0, { b: 0 }), v(20, { judge: 'unchecked' }), v(70, { judge: 'unchecked' }), v(45, { judge: 'unchecked' }), v(45, { judge: 'stricter' }), v(20, { b: 0, nb: 0 })],
    ['fewer: keep', 'no clear change', 'more: rework', 'too early', "can't tell: the judge was milder", 'fewer: keep', 'never seen', "can't tell: the judge could not be compared", "can't tell: the judge could not be compared", "can't tell: the judge could not be compared", "can't tell: the judge was stricter", 'no baseline']);
});

test('cost counts each reply once over its lines and forks, prices cache and long prompts, and keeps rows of deleted sessions', () => {
  ok('init'); const u = { input_tokens: 1e6, output_tokens: 1e6, cache_creation_input_tokens: 2e6, cache_creation: { ephemeral_1h_input_tokens: 1e6 }, cache_read_input_tokens: 1e6 };
  const rows = [user(at(3, 0), 'hi'), claude(at(3, 1), 'm1', 'a', { ...u, output_tokens: 1 }), claude(at(3, 2), 'm1', 'b', u)]; // 4 + 20 + 5 + 8 + 0.2
  session('aaaaaaaa', rows); session('bbbbbbbb', [...rows, user(at(1, 0), 'more'), claude(at(1, 1), 'm2', 'c', { input_tokens: 2e5, output_tokens: 0 }, 'claude-haiku-5-5')]); // 0.1
  const sub = path.join(projects, '-Users-x-site', 'aaaaaaaa', 'subagents'); fs.mkdirSync(sub, { recursive: true }); fs.writeFileSync(path.join(sub, 'agent-1.jsonl'), JSON.stringify(claude(at(3, 3), 'm3', 'd', { input_tokens: 0, output_tokens: 1e6 }, 'claude-new-9')));
  assert.match(ok('cost'), /\| All \| \d \| 4000k tokens \| \$18\.65 \| 0% \|[\s\S]*no price in config\.json: claude-new-9/);
  fs.rmSync(projects, { recursive: true }); fs.mkdirSync(projects); assert.match(ok('cost'), /\$18\.65/);
});

test('notes over their limit are listed, and a missing folder is named', () => {
  ok('init'); const d = path.join(TMP, `notes ${n}`); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'long.md'), 'word '.repeat(60)); fs.writeFileSync(path.join(d, 'short.md'), 'word');
  conf((c) => { c.limits.notes = { maxWords: 50, folders: [d, path.join(TMP, 'gone')] }; }); const out = ok('size');
  assert.match(out, /long\.md: 60/); assert.doesNotMatch(out, /- .*short\.md/); assert.match(out, /All 2 notes: 61 words/); assert.match(out, /Not found: .*gone/);
});

test('the tool uses no network and starts no program', () => {
  assert.doesNotMatch(fs.readFileSync(TOOL, 'utf8'), /node:(https?|net|child_process|dns|tls)|\bfetch\(/);
});
