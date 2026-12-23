// registry source: the steps an AGENTS.md written by an older kit does not name. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import { git } from './helpers.mjs';

// ---------- steps an AGENTS.md written by an earlier kit does not name ----------
// The tools refuse a hand-in that skipped these, and AGENTS.md is project-owned: the installer never rewrites one.
// Each entry: the file, how a text names the step (also as a full command in quotes), the kit's own older line that
// lacks it, and that line as the kit writes it now. A text in other words, renumbered or translated is not judged.
// test/old-rules.test.mjs keeps the list and the templates together.
export const RULE_STEPS = [
  ['AGENTS.md', /registry\.mjs["']? start\b/, /^5\. .*`git switch -c t<n>/, '5. In your worktree: `git switch -c t<n>-<slug>` (mint first), then `registry.mjs start T-<n>`.'],
  ['AGENTS.md', /isolate\.mjs["']? check\b/, /^8\. Build\. .*Run build, lint and test/, '8. Build. Commit by explicit path as soon as a piece works. Run `isolate.mjs check`.'],
  ['AGENTS.md', /`verdict`|registry\.mjs["']? verdict\b/, /^9\. Set `🔧 BUILT`/u, '9. Set `🔧 BUILT` there. A fresh verifier (never the builder) checks the traced user path → `verdict` sets `✅ VERIFIED`; on BLOCK, `start` again.'],
];
// → ['line <n> should read: <the line>', …]: the kit's older lines whose step is named nowhere in the text.
export function staleSteps(file, text) {
  const all = String(text), lines = all.split(/\r?\n/);
  return RULE_STEPS.filter(([f, named]) => f === file && !named.test(all)).map(([, , at, now]) => [lines.findIndex((x) => at.test(x)), now]).filter(([i]) => i >= 0).map(([i, now]) => `line ${i + 1} should read: ${now}`);
}
// One sentence for the installer's FIX line and the doctor's warning; '' when nothing is missing.
export function staleNote(file, text) {
  const s = staleSteps(file, text);
  return s.length ? `${file} does not name ${s.length} step${s.length === 1 ? '' : 's'} the tools now ask for (it was written for an older Clockwork), so a session that follows it can be refused at hand-in. ${s.join(' · ')}` : '';
}
