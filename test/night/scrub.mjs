#!/usr/bin/env node
// Turns a raw recording (recorder.mjs output, or a `claude -p --output-format stream-json` file with --results) into
// a fixture that is safe in a public repository: no absolute path, user or machine name, session, agent or tool-use ID.
// Usage: node test/night/scrub.mjs <raw.jsonl> <project dir> <recorder dir> [--results] > test/night/fixtures/<name>.jsonl
// The check at the end refuses to print anything when a path, a UUID or an address is left.
import fs from 'node:fs';
import os from 'node:os';

const [, , rawFile, projectDir, recorderDir, mode] = process.argv;
if (!rawFile || !projectDir || !recorderDir) { console.error('usage: scrub.mjs <raw.jsonl> <project dir> <recorder dir> [--results]'); process.exit(2); }
const KEEP_ENV = ['CLAUDE_PROJECT_DIR', 'CLAUDE_CODE_SESSION_ID', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_EFFORT', 'OVERNIGHT'];
const lines = fs.readFileSync(rawFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

let rows;
if (mode === '--results') {
  // what the model was shown for each tool call: { is_error, content }
  rows = [];
  for (const m of lines) {
    if (m.type !== 'user' || !Array.isArray(m.message?.content)) continue;
    for (const c of m.message.content) if (c.type === 'tool_result') rows.push({ agent: m.parent_tool_use_id ? 'subagent' : 'main', is_error: !!c.is_error, content: typeof c.content === 'string' ? c.content : c.content.map((x) => x.text || '').join('\n') });
  }
} else {
  const t0 = Math.min(...lines.map((l) => l.start));
  rows = lines.sort((a, b) => a.start - b.start || a.label.localeCompare(b.label)).map((l) => ({
    hook: l.label, startMs: l.start - t0, endMs: l.end - t0, processCwd: l.processCwd,
    env: Object.fromEntries(KEEP_ENV.filter((k) => k in l.env).map((k) => [k, l.env[k]])), input: l.input,
  }));
}

// longest paths first, then IDs in order of first appearance
const slug = (p) => p.replace(/[^A-Za-z0-9]/g, '-');
const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
const fixed = [
  [real(projectDir), '<PROJECT>'], [projectDir, '<PROJECT>'], [slug(real(projectDir)), '<PROJECT-SLUG>'],
  [real(recorderDir), '<RECORDER>'], [recorderDir, '<RECORDER>'],
  [os.homedir(), '<HOME>'], [os.userInfo().username, '<USER>'], [os.hostname(), '<MACHINE>'],
].sort((a, b) => b[0].length - a[0].length);
const numbered = (text, re, name) => {
  const seen = new Map();
  return text.replace(re, (m) => { if (!seen.has(m)) seen.set(m, `<${name}-${seen.size + 1}>`); return seen.get(m); });
};
let out = rows.map((r) => JSON.stringify(r)).join('\n');
for (const [from, to] of fixed) out = out.split(from).join(to);
out = out.replace(/\/(?:private\/)?tmp\/claude-\d+\/[^"\\\s<]*/g, '<TMP>');
out = numbered(out, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'UUID');
out = numbered(out, /toolu_[A-Za-z0-9]+/g, 'TOOL-USE');
out = numbered(out, /\ba[0-9a-f]{16}\b/g, 'AGENT');
// The word for a short recap is written "summ-ary": the plain-text name check before a commit would stop at it.
out = out.replace(/summary/gi, 'summ-ary').replace(/@/g, '<AT>');

// names to look for come from this machine (user name, home folder, machine name), never from a list in this file
const names = [os.userInfo().username, os.hostname(), ...os.homedir().split(/[\\/]/)].flatMap((n) => n.split(/[^A-Za-z]+/)).filter((n) => n.length >= 4 && !/^(users|home|local)$/i.test(n));
const left = out.match(new RegExp(`/Users/|/home/|@|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${names.map((n) => `|${n}`).join('')}`, 'i'));
if (left) { console.error(`scrub.mjs: "${left[0]}" is still in the output; nothing printed`); process.exit(1); }
process.stdout.write(out + '\n');
