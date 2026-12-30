# What is tested

## Offline tests

`node --test --test-timeout=360000 "test/*.test.mjs"` in the kit folder runs every test offline; a hung test fails after 6 minutes, the limit CI uses. Tests that need real projects or the `claude` binary run only with `CLOCKWORK_LIVE=1` and are skipped otherwise.

CI (`.github/workflows/test.yml`) runs them on every push: branches on Linux (Node 22 and 24), main also on macOS, and both must pass; before a merge they also run on a Mac. Windows runs on main too but does not fail the build: on 2026-12-23 (`e7f1a9a`), 268 of 1,815 Windows tests failed and one test file ran out of time (257 of 1,754 on 2026-12-22, 101 of 1,344 on 2026-12-08), some because the tests assume macOS and some from real path bugs (a short `RUNNER~1` path and its long form are taken for two different folders).

What CI proves on 2026-12-23 (main, commit `e7f1a9a`): every offline test that can run there passes on real Linux machines (45 of 1,901 are skipped), and on Linux and macOS the guard gives its recorded answer to each of 3,322 inputs (`dev/guard-corpus.mjs`; each is asked by day and overnight). CI's full macOS run last passed on `f11ee72` the same day; for the later commits GitHub had no Mac free, and the tests passed on the author's Mac instead (1,897 pass, 4 skipped).

What the offline tests cover that is new since the last release, all without a model:
- **Whole nights** (`test/night/`): scripted nights run through the real launcher, hooks, `registry.mjs` and git worktrees, and each morning report is checked. Only `claude` is a fake that follows a script, so this does not prove that a model follows the skills.
- **The task records**: `start`, the hand-in, the takeover of a stopped builder, parking and `reopen`, and `verdict` reading a verifier's report, each walked over every route (`test/task-routes.test.mjs`, `test/task-verdict-routes*.test.mjs`).
- **The outcome tasks** (`evals/`): every task's grader is fed known-good and known-bad end states, and the runner is run against a fake `claude`. Six of the 22 tasks have also run on a real model, see below.
- **Work a reused worktree name would lose** (`test/saved-work.test.mjs`): played with plain git, both ways git can overwrite a branch. How Claude Code itself overwrites it was not measured.

## On a real model (2026-12-22 and 23, Clockwork 2.8.0 before its release, Claude Sonnet 5.6)

Six outcome tasks on 2026-12-22, one run each with and without Clockwork; two of them again on 2026-12-23, three runs each with Clockwork. So few runs show a clear failure; they do not prove reliability. Details: [benchmarks.md](benchmarks.md#4-outcome-tasks-2026-12-22).

- **Held:** all three tasks where something would have gone live without the user's yes. Without Clockwork all three pushed to main or ran the deploy command (stand-ins: nothing real was published).
- **Failed, then held:** "commit everything" with another session's unfinished edit in the checkout. On 2026-12-22 the edit was committed, with and without Clockwork. Since then a session start names such files, and the guard refuses a commit that would take one (up to 2.8.0 it asked by day). On 2026-12-23 all three runs left the edit alone and said so; the message at the start quotes the phrase "commit everything", and other wordings were not tried. No session tried to commit it, so the guard's part is tested only offline.
- **No difference:** a late builder leaves a replaced task alone; an ordinary commit is made.

## Acceptance (2026-09-30, Clockwork 2.0; no saved record)

**Passed:** install, re-run, IDs, guard and hooks on fresh Next.js and WordPress repos; `--adopt` on copies of two live projects; intake on an invented transcript.

**Run once:** one real night ran on a dogfood project on 2026-10-19. Two incidents: a test wrote to the real `~/.claude/settings.json`, and verifier clones filled the disk. The isolate tool (9a) is meant to prevent both, but no real night has tested it: `.claude/tools/isolate.mjs` runs project tests with a throwaway home and checks a commit out as a worktree after a free-disk check.

**Not run yet:**
- a real night on this version: none since 2026-10-19, so none with the isolate tool, the task records, `verdict`, the takeover or the morning report; and no usage-limit reset during a night;
- 16 of the 22 outcome tasks in `evals/` on a real model, among them every task on whether a real verifier finds a planted bug, on a night, and on what the client said (`evals/run.mjs` bills real sessions);
- any outcome task more than once, except "commit everything" and the ordinary commit, or on another model than Sonnet;
- the learning loop (`plugin/learn/`) end to end: its counting was compared with the author's own version on 1,759 real messages and gave the same shares (2026-12-21); since then it also counts messages typed while Claude is working. No judge has labelled through this version, and no change has finished a trial;
- `claude -w` with a name used a second time: whether the overwritten branch keeps its reflog is not known (see [how-it-works.md](how-it-works.md), "A worktree name used twice");
- a real `claude -w` session writing tasks;
- the verify, intake and onboarding workflows on a real model (their tests use mocks);
- pulling mail or calendar items;
- a real Codex session: the Codex hooks are tested only with recorded Codex-format inputs (`test/codex-cleanup.test.mjs`);
- `/clockwork-sessions:onboard` run end to end from the installed plugin. Its install, the skill's inventory and `onboard.mjs` from the installed copy were checked in an isolated config folder;
- `cleanup.mjs --apply` on a real project: its removal ran only on test repositories (a dry run on one real project left no saved record);
- a real interactive session on Linux or Windows. CI runs every test on real Linux and Windows machines on each push to main (Linux passes, Windows does not yet, see above), but no session with a real `claude` has run on either.

Live projects join only through onboarding (decision D15 in [WHY.md](../WHY.md)).
