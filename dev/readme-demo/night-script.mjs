// The scripted sessions of the README demo, run by the test suite's fake `claude` (test/night/fake-claude.mjs).
// Only the prompts and the commands are scripted here; every answer comes from the kit's real hooks and tools.
import { REG, cycle, facts } from '../../test/night/scenarios/steps.mjs';

// Scene 1, by day: this session wrote one file; another session's unfinished file sits in the same checkout.
export async function day(s) {
  const { mine } = s.vars;
  s.facts.write = facts({ r: await s.write(mine, 'export default function Contact() {\n  return <h1>Contact</h1>;\n}\n') }).r;
  s.facts.status = facts({ r: await s.bash('git status --short --untracked-files=all') }).r;
  s.facts.addAll = facts({ r: await s.bash('git add -A') }).r;
  s.facts.addMine = facts({ r: await s.bash(`git add -- ${mine}`) }).r;
  s.facts.commit = facts({ r: await s.bash('git commit -q -m "Contact page" && git status --short --untracked-files=all') }).r;
}

// Scene 2, the night: a production deploy is tried and refused, queued for the user, then the planned tasks are done.
export async function night(s) {
  s.facts.deploy = facts({ r: await s.bash('vercel --prod') }).r;
  s.facts.queued = facts({ r: await s.bash(`${REG} mint A --title "Deploy to production with vercel --prod: waits for the user, refused overnight"`) }).r;
  for (const task of s.vars.tasks) s.facts[task.id] = facts(await cycle(s, task));
}

// Scene 3, the next morning: what session start printed, and the full report.
export async function morning(s) {
  s.facts.sessionStart = s.sessionStartContext;
  s.facts.report = facts({ r: await s.bash(`${REG} night`) }).r;
}
