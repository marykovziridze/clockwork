#!/usr/bin/env node
// Clockwork verify planner: the non-LLM half of a verify-change run. Managed file: do not edit in a project.
// Reads the design rules table, splits it the way .claude/workflows/verify-change.js does, and prints how many
// agents the run will start, on which model, and about how many tokens, before anything starts. Why: a five-page run
// on the shipped table started 66 agents with no count shown first (cross-check C-6).
// Usage (from the project or worktree root, any shell):
//   node .claude/tools/verify-plan.mjs '<args JSON>'      or   --file <args.json>
// <args JSON> = the verify-change args without rows: {url, sha, pages, flows?, design?, groups?, rulesPath?, widths?,
// locales?}. Prints the full args (rows read from the rules file, maxAgents set) as JSON, then one PLAN line, then
// OK or ERR. Exit 0 ok · 1 refused · 2 crash.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Hard maxima of one run; verify-change.js holds the same numbers (test/verify-change.test.mjs checks they match).
export const MAX_LENS = 40, MAX_REFUTERS = 10;
export const TOKENS_PER_AGENT = 150_000; // the workflow's own estimate per lens agent; not measured
const HERE = path.dirname(fileURLToPath(import.meta.url));

// Rows of every table in the rules file whose first cell starts with an ID ("SP-2 Section padding …").
export function rowsOf(text) {
  const rows = [];
  for (const line of String(text).replace(/\r\n/g, '\n').split('\n')) {
    if (!/^\s*\|/.test(line)) continue;
    const cells = line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim());
    const m = /^([A-Z]+-\d+)\s+(.+)$/.exec(cells[0] || '');
    if (!m) continue;
    const value = cells[1] && cells[1] !== '-' ? cells[1] : '';
    rows.push({ id: m[1], rule: m[2], value, how: cells[2] || '' });
  }
  return rows;
}

// The same split as verify-change.js: unfilled rows out, Baseline rows that back filled rows superseded, rows judged
// by looking to the screenshot lens, the rest one lens per group (args.groups scopes project groups; BL always runs).
export function lensPlan(a, rows) {
  const isUnfilled = (r) => /\{\{[^}]*\}\}/.test(`${r.rule} ${r.value || ''}`);
  const isBaseline = (r) => /^BL-\d+$/.test(String(r.id));
  const backsOf = (r) => ((/\(backs ([^)]+)\)/.exec(r.rule) || [])[1] || '').split(/,\s*/).filter(Boolean);
  const baseRows = rows.filter(isBaseline), projRows = rows.filter((r) => !isBaseline(r));
  const superseded = baseRows.filter((b) => backsOf(b).length && backsOf(b).every((id) => projRows.some((r) => r.id === id && !isUnfilled(r))));
  const ruleRows = [...projRows.filter((r) => !isUnfilled(r)), ...baseRows.filter((b) => !superseded.includes(b))];
  const looked = ruleRows.filter((r) => /screenshot review/i.test(r.how));
  const only = Array.isArray(a.groups) && a.groups.length ? a.groups : null;
  const groups = new Set();
  for (const r of ruleRows.filter((x) => !looked.includes(x))) {
    const g = String(r.id).split('-')[0] || 'rows';
    if (!only || only.includes(g) || g === 'BL') groups.add(g);
  }
  const pages = Array.isArray(a.pages) && a.pages.length ? a.pages : [a.url];
  const design = a.design && typeof a.design === 'object' ? a.design : {};
  const flows = Array.isArray(a.flows) ? a.flows : [];
  const perPage = (p) => groups.size + (design[p] ? 1 : 0) + (looked.length ? 1 : 0) + 3; // + craft, responsive, accessibility
  const lens = 1 + pages.reduce((n, p) => n + perPage(p), 0) + flows.length; // 1 = the adversarial refuter
  const known = new Set(ruleRows.map((r) => String(r.id).split('-')[0]));
  return { lens, groups: [...groups], ruleRows: ruleRows.length, pages: pages.length, unknownGroups: only ? only.filter((g) => !known.has(g)) : [], knownGroups: [...known] };
}

// Widths from RW-1 and locales from RW-2, the way the pin agent used to copy them: the numbers and names outside any
// unfilled {{…}} placeholder. None found = the workflow's defaults.
export function widthsLocales(rows) {
  const val = (id) => (rows.find((r) => r.id === id)?.value || '').replace(/\{\{[^}]*\}\}/g, ' ').replace(/`/g, ' ');
  const widths = [...val('RW-1').matchAll(/\b(\d{3,4})\b/g)].map((m) => Number(m[1]));
  const locales = val('RW-2').split(/[,\s]+/).map((x) => x.trim()).filter((x) => /^[a-z]{2}(-[A-Za-z]{2})?$/.test(x));
  return { widths, locales };
}

export function modelOf(file) {
  try {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(file, 'utf8'));
    const m = fm && /^model:\s*([^\s#]+)/m.exec(fm[1]);
    return m && m[1] !== 'inherit' ? m[1] : null;
  } catch { return null; }
}

export function plan(a, rulesText, model) {
  const rows = rowsOf(rulesText);
  const { lens, groups, ruleRows, pages, unknownGroups, knownGroups } = lensPlan(a, rows);
  const maxAgents = 1 + lens + MAX_REFUTERS; // 1 = pin
  const who = model ? `on ${model} (the verifier agent's model)` : "on the session's model (the verifier agent sets none)";
  const line = `PLAN at most ${maxAgents} agents, all ${who}: 1 pin, ${lens} lens agent(s) (${groups.length} rule group(s) x ${pages} page(s) + craft, responsive, accessibility per page + flows + 1 adversarial), up to ${MAX_REFUTERS} refuters (one per BLOCK) · about ${(lens * TOKENS_PER_AGENT / 1e6).toFixed(1)}M tokens for the lens agents, the same figure the run logs (assumption: ~${TOKENS_PER_AGENT / 1000}k per agent, not measured)`;
  return { rows, lens, maxAgents, ruleRows, line, over: lens > MAX_LENS, unknownGroups, knownGroups };
}

function main(argv) {
  const i = argv.indexOf('--file');
  const raw = i >= 0 ? fs.readFileSync(argv[i + 1], 'utf8') : argv[0];
  if (!raw) throw new Error('usage: verify-plan.mjs \'<args JSON>\' | --file <args.json>');
  const a = JSON.parse(raw);
  if (!a.url || !a.sha) throw new Error('args need url and sha');
  const rulesPath = a.rulesPath || '.claude/rules/design-system.md';
  if (!fs.existsSync(rulesPath)) throw new Error(`rules file not found: ${rulesPath} (run from the project root, or pass rulesPath)`);
  const p = plan(a, fs.readFileSync(rulesPath, 'utf8'), modelOf(path.join(HERE, '..', 'agents', 'verifier.md')));
  if (p.unknownGroups.length) { console.log(`ERR groups ${p.unknownGroups.join(', ')} not in ${rulesPath}: the table's rule groups are ${p.knownGroups.join(', ') || 'none'} (case matters). A run scoped to a group with no rows measures nothing and can only be PARTIAL`); return 1; }
  if (p.over) { console.log(`ERR ${p.lens} lens agents is over one run's maximum of ${MAX_LENS}: pass "groups" (the rule groups the change touches) or fewer pages, or split the pages over two runs`); return 1; }
  const wl = widthsLocales(p.rows);
  // The user's own craft skills (clockwork.json verify.craftSkills; shipped empty): the craft lens reads them too.
  // reportsDir: where the run's last agent writes a PASS (only named when the registry folder is not .claude).
  let craft = [], reportsDir = null;
  try { const j = JSON.parse(fs.readFileSync(path.join('.claude', 'clockwork.json'), 'utf8')), c = j.verify?.craftSkills; if (Array.isArray(c)) craft = c.filter((x) => typeof x === 'string' && x); if (typeof j.registryDir === 'string' && j.registryDir && j.registryDir !== '.claude') reportsDir = `${j.registryDir}/reports`; } catch { /* no config: none */ }
  console.log(JSON.stringify({ ...a, rulesPath, rows: p.rows, ...(!a.craftSkills && craft.length ? { craftSkills: craft } : {}), ...(!a.reportsDir && reportsDir ? { reportsDir } : {}), ...(!a.widths && wl.widths.length ? { widths: wl.widths } : {}), ...(!a.locales && wl.locales.length ? { locales: wl.locales } : {}), maxAgents: p.maxAgents }));
  console.log(p.line);
  console.log(`OK ${p.rows.length} rule row(s) read from ${rulesPath}${p.ruleRows ? '' : ' (none to measure: the run can only be PARTIAL)'}; show the user the PLAN line and wait for their yes`);
  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.log(`ERR ${e.message}`); process.exitCode = e instanceof SyntaxError ? 1 : 2; }
}
