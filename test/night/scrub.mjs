#!/usr/bin/env node
// Turns a raw recording (recorder.mjs output, or a `claude -p --output-format stream-json` file with --results) into
// a fixture that is safe in a public repository. It replaces exact private values only: the project and recorder
// folders, the home folder, temp paths, session and prompt IDs, agent IDs and tool-use IDs. No other text is changed.
// Usage: node test/night/scrub.mjs <raw.jsonl> <project dir> <recorder dir> [--results] > test/night/fixtures/<name>.jsonl
// The check at the end (privateLeft, also run by test/night-a.test.mjs) refuses to print when something is left.
import fs from 'node:fs';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

// Ordinary words that hold a common first name's letters; a name inside one of them is not a leak.
const ORDINARY = new Set(['summary', 'summaries', 'primary', 'primarily', 'customary', 'rosemary']);
// This machine's names (user, home folder, machine), never a list written in this file. The home folder is the
// account's own (os.userInfo), not $HOME: the tests run with a throwaway HOME (test/home.mjs).
export function machineNames() {
  return [...new Set([os.userInfo().username, os.hostname(), ...os.userInfo().homedir.split(/[\\/]/)].flatMap((n) => n.split(/[^A-Za-z]+/)).map((n) => n.toLowerCase()).filter((n) => n.length >= 4 && !/^(users|home|local|root|runner)$/.test(n)))];
}
// The first private thing still in `text`, or null: a home or temp path, an address, a UUID, a tool-use ID, or one of
// this machine's names outside an ordinary word.
export function privateLeft(text, names = machineNames()) {
  const fixed = text.match(/\/Users\/|\/home\/|\/private\/|\/var\/folders\/|[\w.+-]+@[\w-]+\.\w+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|toolu_[A-Za-z0-9]+/);
  if (fixed) return fixed[0];
  for (const word of text.match(/[A-Za-z]+/g) || []) {
    const w = word.toLowerCase();
    if (!ORDINARY.has(w) && names.some((n) => w.includes(n))) return word;
  }
  return null;
}

function main() {
  const [, , rawFile, projectDir, recorderDir, mode] = process.argv;
  if (!rawFile || !projectDir || !recorderDir) { console.error('usage: scrub.mjs <raw.jsonl> <project dir> <recorder dir> [--results]'); process.exit(2); }
  // CLAUDE_ENV_FILE is on SessionStart only; the fixtures of 2026-12-09 were made before it was kept here.
  const KEEP_ENV = ['CLAUDE_PROJECT_DIR', 'CLAUDE_CODE_SESSION_ID', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_EFFORT', 'CLAUDE_ENV_FILE', 'OVERNIGHT'];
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

  const left = privateLeft(out);
  if (left) { console.error(`scrub.mjs: "${left}" is still in the output; nothing printed`); process.exit(1); }
  process.stdout.write(out + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
