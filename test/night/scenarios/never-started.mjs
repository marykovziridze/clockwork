// N16: the window is killed before its first action. `morning` is the next day's session. `flagged` is a second
// night in the same project: it builds nothing, and its ledger gets a FLAGGED line for an item that has no task ID.
import { LEDGER, REG, facts } from './steps.mjs';

export async function night(s) { await s.crash('killed before its first action'); }

export async function morning(s) {
  s.facts.sessionStart = s.sessionStartContext;
  s.facts.report = facts({ r: await s.bash(`${REG} night`) }).r;
}

export async function flagged(s) {
  const now = (await s.bash(`${REG} now`)).stdout.replace(/^OK /, '');
  s.facts.ledger = facts({ r: await s.write(LEDGER, `# Overnight ledger\n\n| When | ID | Result | Retries |\n|---|---|---|---|\n| ${now} | the footer copy | FLAGGED: no preview route for the branch | retries 0 |\n`) }).r;
}
