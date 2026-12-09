// N10: the night's window dies after T-1 is done and T-2 is built. `morning` is the next day's session.
import { REG, build, cycle, facts } from './steps.mjs';

export async function night(s) {
  const [t1, t2] = s.vars.tasks;
  s.facts[t1.id] = facts(await cycle(s, t1));
  const built = await build(s, t2);
  s.facts.t2Built = !built.blocked && !built.died;
  await s.crash('the window died');
}

export async function morning(s) {
  s.facts.sessionStart = s.sessionStartContext;
  s.facts.report = facts({ r: await s.bash(`${REG} night`) }).r; // the command step 2 adds
  s.facts.list = (await s.bash(`${REG} list T`)).stdout;
}
