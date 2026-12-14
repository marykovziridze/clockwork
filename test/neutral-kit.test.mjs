import './home.mjs';
// Fix 25 (cross-check C-13, C-7, C-21, C-22, F-22, verify-g4 "Author-specific names left in plugin/"): the shipped
// kit carries no one person's setup or taste. Strangers install it from the plugin directory: rules are neutral,
// agents name no one's connector, and a project with no web page can still reach ✅ VERIFIED.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifierWrote } from './verifier-wrote.mjs'; // a verifier agent wrote this report (the hook's record)

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const TPL = path.join(KIT, 'templates');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw neutral ')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

// Names that belong to one person's machine or taste. Each was found in a shipped file (verify-g4, C-13, C-21, F-22).
const PERSONAL = [
  [/bencium|impeccable|wondelai|ui-ux-pro-max|interface-design-skill|ui-refactor\/|taste\/SKILL/i, 'a personal skill name'],
  [/mcp__claude_ai_|mcp__plugin_|\bclaude_ai_[A-Z]/, 'a claude.ai connector or plugin tool name'],
  [/outlook_email_search|outlook_calendar_search|chat_message_search|search_threads|get_thread\b|read_resource\b/, 'a mail connector tool name'],
  [new RegExp(['U ?Dig', 'ital|ud', 'igital'].join(''), 'i'), 'the author\'s employer'], // built from parts so the name is not written out
  [/\b(DS|P1|P2|V) §|\bENGINEERING §|CONTRACT-ONBOARD §/, 'a private source code'],
  [/\(?\blessons? L\d{2,3}\b|\bL\d{2,3}(?:-L\d{2,3})?, L\d{2,3}\b|kit WHY\.md\)/, 'lessons codes from a file that is not installed'],
  [/\bshow her\b|\bshe says\b|the good one was|the user's real handovers|one project's ruling/i, 'the author\'s own wording'],
  [/light-only|AI-purple|pill buttons|glassmorphism|Inter\/DM Sans|60-30-10/i, 'the author\'s design taste as a rule'],
];
const shipped = () => walk(KIT).filter((f) => /\.(md|mjs|js|json)$/.test(f) && !/icon\.png$/.test(f) && path.relative(KIT, f) !== 'README.md');
// Source codes and lesson numbers count in what an agent reads (Markdown, workflow prompts); code comments may cite the
// kit's design notes. Names and taste count everywhere.
const PROSE_ONLY = new Set(['a private source code', 'lessons codes from a file that is not installed']);
export function personalHits(text, rel) {
  const hits = [], prose = /\.md$/.test(rel) || /workflows[/\\][^/\\]+\.js$/.test(rel);
  text.split('\n').forEach((l, i) => { for (const [re, why] of PERSONAL) if ((prose || !PROSE_ONLY.has(why)) && re.test(l)) hits.push(`${rel}:${i + 1}: ${why}: ${l.trim().slice(0, 120)}`); });
  return hits;
}

test('Fix 25: the name scan catches each listed kind (negative control)', () => {
  for (const bad of ["CRAFT_SKILL = '$HOME/.claude/skills/bencium-design-audit'", 'tools: mcp__claude_ai_Figma__get_screenshot', '`outlook_email_search` with `query`',
    '| P1 §8; L80 |', 'Why: lessons L37, L40', 'CO-6 Tools are light-only', 'until she says'])
    assert.ok(personalHits(bad, 'x.md').length, bad);
  assert.deepEqual(personalHits('the Figma frame URL · `{{CD-n}}` · https://www.w3.org/WAI/WCAG22/Understanding/reflow.html', 'x.md'), []);
});

test('Fix 25: no shipped file carries a personal skill, connector tool name, private source code or the author\'s taste', () => {
  const hits = shipped().flatMap((f) => personalHits(fs.readFileSync(f, 'utf8'), path.relative(KIT, f)));
  assert.deepEqual(hits, []);
});

// ── design rules: public floors active, every taste row decided per project ──
const DS = read(TPL, 'claude', 'rules', 'design-system.md');
const rows = DS.split('\n').filter((l) => /^\| [A-Z]+-\d+ /.test(l)).map((l) => { const c = l.slice(2, -2).split(' | '); return { id: c[0].split(' ')[0], value: c[1], how: c[2], source: c[3] }; });

test('Fix 25 (C-13): an active design row cites a public standard; every other row is unfilled until the project decides', () => {
  assert.ok(rows.length >= 40, `${rows.length} rows`);
  for (const r of rows) {
    const unfilled = /\{\{[^}]+\}\}/.test(r.value);
    const publicSrc = /^https:\/\//.test(r.source);
    assert.ok(unfilled || publicSrc, `${r.id}: active with no public source (${r.source})`);
    if (!publicSrc) assert.equal(r.source, '`{{CD-n}}`', `${r.id}: a project row's source is the decision that set it`);
  }
  const active = rows.filter((r) => !/\{\{/.test(r.value)).map((r) => r.id);
  for (const id of ['SP-1', 'CO-2', 'CO-3', 'CO-6', 'BAN-1', 'TY-2', 'CM-6', 'MO-3']) assert.ok(!active.includes(id), `${id} is a taste row: decide per project`);
  for (const id of ['CO-4', 'CM-4', 'SP-11']) assert.ok(active.includes(id), `${id} restates WCAG: active`);
});

// ── agents: no hard-coded connector or browser server in a tool list ──
const fm = (f) => /^---\n([\s\S]*?)\n---/.exec(read(TPL, 'claude', 'agents', f))[1];
test('Fix 25 (C-7): builder and verifier inherit the session\'s tools (PowerShell and any browser or design server), with only what their role forbids taken away', () => {
  for (const f of ['builder.md', 'verifier.md']) {
    assert.doesNotMatch(fm(f), /^tools:/m, `${f}: no fixed tool list (it named one browser server and the claude.ai Figma connector)`);
    assert.match(fm(f), /^disallowedTools: /m, f);
  }
  assert.match(fm('verifier.md'), /^disallowedTools: .*\bEdit\b/m, 'the verifier never edits code');
  assert.ok(!fs.existsSync(path.join(TPL, 'claude', 'agents', 'checker.md')));
});

test('Fix 25: the intake skill names no connector\'s tools; it discovers the mail and chat tools this session has', () => {
  const s = read(TPL, 'claude', 'skills', 'intake', 'SKILL.md');
  assert.match(s, /ToolSearch|tools this session has/);
  assert.ok(Buffer.byteLength(s) <= 10240);
});

test('Fix 25 (C-22): engineering.md makes i18n and the commit format project choices', () => {
  const e = read(TPL, 'claude', 'rules', 'engineering.md');
  assert.doesNotMatch(e, /^- Every user-facing string goes through/m);
  assert.match(e, /translation files/); assert.match(e, /\{\{commit format\}\}|project's commit convention/);
});

test('Fix 25: craft skills are the user\'s optional list in clockwork.json, passed by verify-plan to the craft lens', async () => {
  const cfg = JSON.parse(read(TPL, 'clockwork.json'));
  assert.deepEqual(cfg.verify?.craftSkills, [], 'shipped empty');
  const root = path.join(TMP, 'proj'); fs.mkdirSync(path.join(root, '.claude', 'rules'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ project: 'x', verify: { craftSkills: ['.claude/skills/my-audit/SKILL.md'] } }));
  fs.copyFileSync(path.join(TPL, 'claude', 'rules', 'design-system.md'), path.join(root, '.claude', 'rules', 'design-system.md'));
  const r = spawnSync(process.execPath, [path.join(TPL, 'claude', 'tools', 'verify-plan.mjs'), JSON.stringify({ url: 'https://p.example', sha: 'abc1234', pages: ['/'] })], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.slice(0, r.stdout.indexOf('\nPLAN'))).craftSkills, ['.claude/skills/my-audit/SKILL.md']);
  assert.match(read(TPL, 'claude', 'workflows', 'verify-change.js'), /A\.craftSkills/);
});

test('Fix 25 (C-7): a project with no web surface reaches ✅ VERIFIED through the verifier\'s checks route', () => {
  const v = read(TPL, 'claude', 'agents', 'verifier.md'), sk = read(TPL, 'claude', 'skills', 'verify-task', 'SKILL.md');
  assert.match(v, /VERDICT: PASS \| BLOCK \| PARTIAL · <url or checks>/);
  assert.match(v, /no web surface/i); assert.match(sk, /no web surface/i);
  // the gate accepts a checks verdict for a real commit
  const root = path.join(TMP, 'py'); fs.mkdirSync(path.join(root, '.claude', 'reports'), { recursive: true });
  execFileSync('git', ['init', '-q', root]); fs.writeFileSync(path.join(root, 'a.py'), 'print(1)\n');
  execFileSync('git', ['-C', root, 'add', 'a.py']); execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x']);
  const sha = execFileSync('git', ['-C', root, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ project: 'x', stack: 'python', registryDir: '.claude' }));
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), `# TASKS\nx\n**Last updated:** 2026-09-01\n> **ID counter — next free: \`T-2\`**\n\n## Open\n| ID | Task | Status |\n|---|---|---|\n| T-1 | a | 🔧 BUILT · sha ${sha} |\n`);
  fs.writeFileSync(path.join(root, '.claude', 'reports', `T-1-verify-${sha}.md`), `# verify T-1\nVERDICT: PASS · checks · ${sha} · 2026-09-01\n`); verifierWrote(root, path.join(root, '.claude', 'reports', `T-1-verify-${sha}.md`));
  const r = spawnSync(process.execPath, [path.join(TPL, 'claude', 'tools', 'registry.mjs'), 'status', 'T-1', `✅ VERIFIED verifier PASS reports/T-1-verify-${sha}.md`], { cwd: root, encoding: 'utf8', env: { ...process.env, CLOCKWORK_ROOT: '' } });
  assert.equal(r.status, 0, r.stdout);
});
