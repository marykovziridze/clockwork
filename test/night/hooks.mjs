// Runs a project's hooks the way Claude Code runs them, for the whole-night test. Test code: never installed.
//
// Where the rules come from:
//  - https://code.claude.com/docs/en/hooks, read 2026-12-09: "When an event fires, its matching hooks run in parallel";
//    "If you define the same handler in more than one settings file, it runs once"; a matcher of "*", "" or none
//    matches all, one made only of letters, digits, _ - space , | is an exact name or a list of names, anything else is
//    an unanchored JavaScript regular expression; with `args` the command is spawned directly, with no shell; exit 2
//    on PreToolUse blocks the call with stderr as the message, on Stop it keeps Claude going; `onFailure: "block"`
//    blocks when the hook fails; the timeout is in seconds (600 by default for a command).
//  - test/night/fixtures/*.jsonl, recorded on Claude Code 2.1.340 on 2026-12-09 (test/night/README.md): every matching
//    hook of one call starts within 3 ms of the others, also across matcher groups; the hook's folder is the session's
//    (a subagent's worktree for its calls) while CLAUDE_PROJECT_DIR stays the main project; the `env` of a --settings
//    file reaches the hooks; a call the guard refuses still ran every other matching hook, and no PostToolUse follows.
//  - Not stated on that page and not recorded: which decision wins when hooks disagree. Here: deny, then ask, then allow.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// The settings a session runs with: the user's file, the project's two files, then the --settings file. Hook lists
// are joined per event, `env` is merged (later wins), permission rules are joined.
export function loadSettings({ project, home, settingsFile }) {
  const files = [
    home && path.join(home, '.claude', 'settings.json'),
    path.join(project, '.claude', 'settings.json'),
    path.join(project, '.claude', 'settings.local.json'),
    settingsFile && path.resolve(project, settingsFile),
  ].filter(Boolean);
  const merged = { hooks: {}, env: {}, allow: [], deny: [], denyInsteadOfPrompting: false, files: [] };
  for (const f of files) {
    const j = readJson(f);
    if (!j || typeof j !== 'object') continue;
    merged.files.push(f);
    for (const [event, groups] of Object.entries(j.hooks || {})) (merged.hooks[event] ||= []).push(...(Array.isArray(groups) ? groups : []));
    Object.assign(merged.env, j.env || {});
    const p = j.permissions || {};
    merged.allow.push(...(p.allow || []));
    merged.deny.push(...(p.deny || []));
    if (p.denyInsteadOfPrompting === true) merged.denyInsteadOfPrompting = true;
  }
  return merged;
}

export function matcherFits(matcher, value) {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true;
  if (/^[A-Za-z0-9_\- ,|]+$/.test(matcher)) return matcher.split(/[|,]/).map((s) => s.trim()).includes(String(value));
  try { return new RegExp(matcher).test(String(value)); } catch { return false; }
}

// What a hook group is matched against, per event (hooks reference). Stop and UserPromptSubmit have no matcher.
export function matchValue(input) {
  switch (input.hook_event_name) {
    case 'PreToolUse': case 'PostToolUse': return input.tool_name;
    case 'SessionStart': return input.source;
    case 'SessionEnd': return input.reason;
    case 'SubagentStart': case 'SubagentStop': return input.agent_type;
    default: return null;
  }
}

// The handlers one event starts: every hook of every fitting group, the same handler only once.
export function handlersFor(settings, input) {
  const value = matchValue(input), seen = new Set(), out = [];
  for (const group of settings.hooks[input.hook_event_name] || []) {
    if (value !== null && !matcherFits(group.matcher, value)) continue;
    for (const h of group.hooks || []) {
      if (h.type !== 'command') continue;
      const key = JSON.stringify([h.command, h.args || null]);
      if (seen.has(key)) continue;
      seen.add(key); out.push(h);
    }
  }
  return out;
}

function runOne(h, input, { project, sessionId, env }) {
  return new Promise((done) => {
    const fill = (s) => String(s).split('${CLAUDE_PROJECT_DIR}').join(project).split('$CLAUDE_PROJECT_DIR').join(project);
    const started = Date.now();
    const hookEnv = { ...env, CLAUDE_PROJECT_DIR: project, CLAUDE_CODE_SESSION_ID: sessionId, CLAUDECODE: '1' };
    const child = Array.isArray(h.args)
      ? spawn(fill(h.command), h.args.map(fill), { cwd: input.cwd, env: hookEnv })
      : spawn(fill(h.command), { cwd: input.cwd, env: hookEnv, shell: true });
    let stdout = '', stderr = '', timedOut = false, over = false;
    const finish = (code, error) => {
      if (over) return; over = true; clearTimeout(timer);
      let json = null; try { json = stdout.trim().startsWith('{') ? JSON.parse(stdout) : null; } catch { /* plain text */ }
      done({ command: [h.command, ...(h.args || [])].join(' '), onFailure: h.onFailure || 'continue', code, error: error || null, timedOut, stdout, stderr, json, startMs: started, endMs: Date.now() });
    };
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, (Number(h.timeout) || 600) * 1000);
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', (e) => finish(null, e.message));
    child.on('close', (code) => finish(code));
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

// Starts every matching handler at once and waits for all of them.
export async function runHooks(settings, input, ctx) {
  const env = { ...ctx.baseEnv, ...settings.env };
  return Promise.all(handlersFor(settings, input).map((h) => runOne(h, input, { ...ctx, env })));
}

const RANK = { deny: 3, ask: 2, allow: 1 };
// One answer for a tool call from its PreToolUse hooks: { decision: 'allow'|'ask'|'deny', reason, by }.
export function preToolDecision(results) {
  let best = { decision: 'allow', reason: '', by: null };
  const take = (decision, reason, by) => { if (RANK[decision] > RANK[best.decision] || !best.by) best = { decision, reason: String(reason || '').trim(), by }; };
  for (const r of results) {
    const failed = r.timedOut || r.error || (r.code !== 0 && r.code !== 2);
    if (r.code === 2 && !r.timedOut) take('deny', r.stderr, r.command);
    else if (failed) { if (r.onFailure === 'block') take('deny', `hook failed (${r.timedOut ? 'timed out' : r.error || `exit ${r.code}`}) and its onFailure is "block"`, r.command); }
    else {
      const d = r.json?.hookSpecificOutput?.permissionDecision;
      if (d === 'deny' || d === 'ask') take(d, r.json.hookSpecificOutput.permissionDecisionReason, r.command);
    }
  }
  if (best.decision === 'allow') best.by = null;
  return best;
}

// Stop and SubagentStop: exit 2 or { decision: "block" } keeps Claude going, with the reason as its next instruction.
export function stopDecision(results) {
  for (const r of results) {
    if (r.code === 2 && !r.timedOut) return { blocked: true, reason: r.stderr.trim(), by: r.command };
    if (r.code === 0 && r.json?.decision === 'block') return { blocked: true, reason: String(r.json.reason || ''), by: r.command };
  }
  return { blocked: false, reason: '', by: null };
}

// What a hook added to the conversation: additionalContext, a systemMessage, or plain stdout (SessionStart, UserPromptSubmit).
export function contextOf(results) {
  return results.map((r) => {
    if (r.code !== 0) return '';
    if (r.json) return [r.json.hookSpecificOutput?.additionalContext, r.json.systemMessage].filter(Boolean).join('\n');
    return r.stdout;
  }).filter(Boolean).join('\n');
}

// permissions.deny, the two forms the kit writes: "Bash(<command with * wildcards>)" and a bare tool name.
// Other forms (file path rules, MCP names) are not judged and are returned in `unknown` so a test can see them.
export function denyRule(settings, toolName, toolInput) {
  const unknown = [];
  for (const rule of settings.deny) {
    const m = /^([A-Za-z]+)(?:\((.*)\))?$/.exec(rule);
    if (!m) { unknown.push(rule); continue; }
    if (m[1] !== toolName) continue;
    if (m[2] === undefined) return { rule, unknown };
    if (toolName !== 'Bash') { unknown.push(rule); continue; }
    const pattern = m[2].replace(/:\*$/, ' *');
    const re = new RegExp('^' + pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 's');
    if (re.test(String(toolInput.command || '').trim())) return { rule, unknown };
  }
  return { rule: null, unknown };
}
