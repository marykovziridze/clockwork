---
name: verify-task
description: Close a BUILT task with a fresh verifier. Pins the preview URL + sha, briefs the `verifier` agent or runs the `verify-change` workflow, reads its PASS / BLOCK / PARTIAL, and writes the result to the task row. Use before any row becomes ✅ VERIFIED, after every fix (a fix is new surface), and when the user asks "is it verified?".
---

# Verify a change

Closure needs a fresh verifier's evidence, not the builder's word. Named `verify-task`, not `verify`: Claude Code tells Claude to run a project skill named `verify` right before each commit, and its bundled `/verify` (build and run the app) stays free (https://code.claude.com/docs/en/skills, "Run your checks before each commit", read 2026-11-17).

## 1. Ready to verify?
- The row is `🔧 BUILT`, the work is committed, and a **preview deployment of that exact sha** exists. Get its URL and the sha (`git rev-parse --short HEAD` in the builder's worktree).
- No web surface (a CLI, library, API or script project; stack `python` or `other`): no preview needed. Brief the `verifier` agent with `checks` in place of the URL; it runs the closure command, test and lint on the sha in a checkout made by `node .claude/tools/isolate.mjs checkout <sha>` (a worktree, never a clone; refused when the disk is nearly full), every command through `isolate.mjs run` (a throwaway home), and writes the same verdict file.
- No preview for a web project? Localhost cannot close a task. "I could not test it" is a problem to solve (deploy a preview, run locally against the real database with a minted test session), not a status. Until then the row stays BUILT, with the reason appended.
- Mark it: `node .claude/tools/registry.mjs status T-<n> "🔎 VERIFYING"`.

## 2. Pick the shape
| Change | Run |
|---|---|
| One page, a few design rows, no flow | the `verifier` agent (Agent tool, agent type `verifier`) |
| Several pages, a user flow, or several locales | the `verify-change` workflow |
| Expensive to be wrong (launch, migration, client data) | `verify-change`, plus a second verifier with a different method; the two never coordinate |

Cost, before any run: write the args (step 3) without `rows`, then `node .claude/tools/verify-plan.mjs '<args>'` from the project or worktree root. It reads the rules table and prints the full args (with `rows` and `maxAgents`) and one `PLAN` line: agents at most, on which model, about how many tokens (2 pages with the full shipped table: at most 38 agents, about 4M tokens for the lens agents). Show the user the PLAN line and wait for their yes (overnight: the plan's "Agent limits" line is that yes; a run over it is not started and the item is FLAGGED); then pass those args. The run refuses without `maxAgents` and never starts more; at most 40 lens agents and 10 refuters per run. Pass `groups` for the rows the change touches (overnight: always).
No Workflow tool in this session (Pro: `/config` → Dynamic workflows; `disableWorkflows`; https://code.claude.com/docs/en/workflows): the slow path is one `verifier` agent per page, one after another, each briefed as in step 3 with that page's rows; say so to the user.

Never verify in the builder's session, never with a fork (`/subtask` copies the builder's context), never on the builder's screenshots.

## 3. Brief it cold
The verifier starts with no context. Everything it needs is in the brief:
```
Verify T-<n> on <preview URL> at sha <sha>.
Closes when: <user action> → <visible result>.
Changed: <exact files>. Must NOT change: <pages/components/selectors that share the changed files>.
I believe <X>; I may be wrong: measure it, do not trust it.
Disputed numbers (each is your explicit job): <number, where, who says what>.
Known instrument hangs: <networkidle0, full-page screenshots, ...>.
Flows: <steps> · proof = <downstream record> · test data <wf-test-… marker> · cleanup <how>.
Widths and locales: from .claude/rules/design-system.md (or: <override>).
Design source per page: <Figma frame URL, or the reference>. Visual work without one can only be PARTIAL.
Time box: <minutes>. Report: <registryDir>/reports/T-<n>-verify-<sha7>.md, written as you go, ending with your VERDICT block.
```
Workflow call (args pass as JSON, as verify-plan.mjs printed them; dates come in args, the script cannot read the clock):
```
verify-change args: {"url": "<preview URL>", "sha": "<sha>", "task": "T-<n>", "pages": ["/", "/about"], "rows": [...], "maxAgents": <n>,
  "rulesPath": ".claude/rules/design-system.md",
  "flows": [{"name": "contact form", "steps": "…", "downstream": "lead in CRM with email wf-test-…", "cleanup": "delete that lead"}],
  "design": {"/about": "<Figma frame URL>"}, "groups": ["SP", "TY"],
  "date": "<YYYY-MM-DD>", "browserAgents": 2}
```
The workflow pins the build, runs one fresh verifier per lens and page (design-system rows by group plus the Baseline floors, a craft review by eye at 390/768/1440, design fidelity against the `design` frame, screenshot review for rows judged by eye, responsive + locales, accessibility, each flow, an adversarial refuter), gives every BLOCK a second independent reader, and computes the verdict in code. A visual change with no `design` entry for a page gets no fidelity check there: report it as PARTIAL, naming the page.

## 4. Read the verdict
The ✅ VERIFIED gate accepts only `<registryDir>/reports/T-<n>-verify-<sha7>.md` holding a line `VERDICT: PASS · <url> · <sha> · <date>` for a real commit. The verifier agent writes that file itself. After the workflow, you (the main session) write its `verdict_file.text` to `<registryDir>/reports/<verdict_file.name>`: its VERDICT line says PASS, PARTIAL or BLOCK as computed, and only PASS closes.
- **Re-derive before acting.** A BLOCK, a cleanup claim or a named cause from a verifier is a claim. The workflow already ran a second reader; for a single verifier's BLOCK, check it against the source of truth (design file, rules row, served HTML) yourself or run a refuter.
- **Check the not-measured list first.** PASS with anything unmeasured is PARTIAL, whatever the headline says.
- **A scoped run** (`groups`) returns `PASS (scoped to SP; not measured in this run: TY, CO)` when everything in scope passed: a pass for the rows the change touches. Write that verdict line into the row as it is, so the scope stays visible. No design rule read at all is PARTIAL.

| Verdict | Row update |
|---|---|
| PASS, non-visual work | `status T-<n> "✅ VERIFIED verifier PASS sha <sha7> · reports/T-<n>-verify-<sha7>.md"` (one call: the tool refuses a bare ✅ VERIFIED) |
| PASS, visual work | stays `🔎 VERIFYING`; `append T-<n> --text "verifier PASS sha <sha7> · reports/… · the user's look owed"`. After the user's look: `status T-<n> "✅ VERIFIED the user's look <date> · verifier PASS reports/T-<n>-verify-<sha7>.md"` (repeat the report: the tool checks this call's text) |
| PARTIAL | `status T-<n> "🔧 BUILT"` from the main checkout; `append` the not-measured items and the report path. A rework by a new builder: `status T-<n> "⬜ OPEN …"`, then its `start` |
| BLOCK | `status T-<n> "⬜ OPEN verifier BLOCK: <n> findings · reports/…"`; back to the builder |
| The user ships without a pass | `status T-<n> "🚀 LIVE-UNVERIFIED <their reason>"`; the same reason goes in the commit. Never write that a verifier ran. |

(All commands: `node .claude/tools/registry.mjs …`, from any folder or worktree.)

## 5. After a fix
A fix is new surface. Re-run the verifier on the fixed sha and ask it explicitly whether the fix over-reached. Re-verify every page a changed shared selector or component matches. After per-page passes on a multi-page change, run one whole-product sweep for cross-page drift.

## 6. Tell the user what was checked
Name the checks, widths, locales and flows that ran and the ones that did not: "Verified on preview abc1234 at 390, 1440 and 1920 in nl and de; contact flow proven by the CRM lead; 2560 and EN not measured." Never just "verified".
