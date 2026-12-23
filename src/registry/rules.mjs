// registry source: the steps an AGENTS.md written by an older kit does not name. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import { git } from './helpers.mjs';

// ---------- steps an AGENTS.md written by an earlier kit does not name ----------
// The tools refuse a hand-in that skipped these, and AGENTS.md is project-owned: the installer never rewrites one that
// was edited. Each entry: the file, a phrase the kit's current text holds, the line that holds it (an older text has
// its old step there), and what to write. test/old-rules.test.mjs keeps the list and the templates together.
export const RULE_STEPS = [
  ['AGENTS.md', 'registry.mjs start', /^5\. .*git switch -c/, 'after `git switch -c t<n>-<slug>` add: then `registry.mjs start T-<n>`'],
  ['AGENTS.md', 'isolate.mjs check', /^8\. Build\./, 'in place of "Run build, lint and test" write: Run `isolate.mjs check`'],
  ['AGENTS.md', '`verdict`', /^9\. Set `🔧 BUILT`/u, 'write: A fresh verifier (never the builder) checks the traced user path → `verdict` sets `✅ VERIFIED`; on BLOCK, `start` again'],
];
// → ['line <n>: <what to write>', …]: the steps whose line is there while their phrase is nowhere in the text.
export function staleSteps(file, text) {
  const lines = String(text).split(/\r?\n/);
  return RULE_STEPS.filter(([f, has]) => f === file && !String(text).includes(has)).map(([, , at, write]) => [lines.findIndex((x) => at.test(x)), write]).filter(([i]) => i >= 0).map(([i, write]) => `line ${i + 1}: ${write}`);
}
// One sentence for the installer's FIX line and the doctor's warning; '' when nothing is missing.
export function staleNote(file, text) {
  const s = staleSteps(file, text);
  return s.length ? `${file} does not name ${s.length} step${s.length === 1 ? '' : 's'} the tools now require (it was written for an older Clockwork), so a session that follows it is refused at hand-in. ${s.join('; ')}.` : '';
}
