import './home.mjs';
// The task records, part 5: every route through `verdict` (how the walk works and what it checks: task-verdict-walk.mjs).
// This file: two other starts. A task the earlier version closed, and a task handed in from the main checkout.
// Offline.
import { test, after } from 'node:test';
import fs from 'node:fs';
import { attempt, cleanup, common, craft, record, walk } from './task-verdict-walk.mjs';

after(cleanup);

test('the same from a task the earlier version closed (✅ with its attempt still open, a hand-in with no change id)', async () => {
  await walk((p) => {
    const s7 = p.sha.w1.slice(0, 7);
    fs.writeFileSync(p.md, fs.readFileSync(p.md, 'utf8').replace('| ⬜ OPEN |', `| ✅ VERIFIED verifier PASS sha ${s7} · .claude/reports/T-1-verify-${s7}.md |`));
    craft(p, record('T-1', [attempt({ worktree: p.w1, branch: 'w1', commonDir: common(p), base: p.base, sha: p.sha.w1 })]));
  }, { depth: 3, least: 100, musts: ['OPEN · no attempt · 1 failed', 'OPEN · w2 started · 1 failed'] });
});

// A state's name does not say which commit failed, so the walks above go on from "1 failed" once, with whichever
// commit failed first. This one names them. It starts in the main checkout, where a hand-in has no commit of its own since
// `start`, fails that, and lets every other builder hand in: none of them is "the failed change".
test('after a failed hand-in that had no commit of its own, every other builder\'s hand-in is taken', async () => {
  await walk((p) => { p.nameFailed = true; craft(p, record('T-1', [attempt({ worktree: fs.realpathSync(p.root), branch: 'main', commonDir: common(p), base: p.sha.old })])); },
    { depth: 4, least: 100, pick: (m) => !m.tamper && (m.cmd === 'start' || (m.cmd === 'status' && m.to === 'BUILT') || (m.cmd === 'verdict' && m.when === 'day' && /BLOCK refuter$/.test(m.file))),
      musts: ['BUILT · main handed in', 'OPEN · no attempt · failed old', 'BUILT · w2 handed in · failed old', 'BUILT · w1 handed in · failed old'] });
});
