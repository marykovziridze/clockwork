# What is tested

## Offline tests

`node --test --test-timeout=360000 "test/*.test.mjs"` in the kit folder runs every test offline; a hung test fails after 6 minutes, the limit CI uses. Tests that need real projects or the `claude` binary run only with `CLOCKWORK_LIVE=1` and are skipped otherwise.

CI (`.github/workflows/test.yml`) runs them on every push: branches on Linux (Node 22 and 24), main also on macOS, and both must pass; before a merge they also run on a Mac. Windows runs on main too but does not fail the build: on 2026-12-08, 101 of 1,344 Windows tests failed, some because the tests assume macOS and some from real path bugs (a short `RUNNER~1` path and its long form are taken for two different folders).

What CI proves on 2026-12-14 (the last run on main, commit `b89b27a`): every offline test passes on real macOS and Linux machines; on Windows 213 of 1,668 failed. On macOS and Linux the guard gives its recorded answer to each of 3,305 inputs (`dev/guard-corpus.mjs`; each is asked by day and overnight).

What the offline tests cover that is new since the last release, all without a model:
- **Whole nights** (`test/night/`): scripted nights run through the real launcher, hooks, `registry.mjs` and git worktrees, and each morning report is checked. Only `claude` is a fake that follows a script, so this does not prove that a model follows the skills.
- **The task records**: `start`, the hand-in, the takeover of a stopped builder, parking and `reopen`, and `verdict` reading a verifier's report, each walked over every route (`test/task-routes.test.mjs`, `test/task-verdict-routes*.test.mjs`).
- **The outcome tasks** (`evals/`): every task's grader is fed known-good and known-bad end states, and the runner is run against a fake `claude`. The tasks themselves have never run on a real model: there is no result.
- **Work a reused worktree name would lose** (`test/saved-work.test.mjs`): played with plain git, both ways git can overwrite a branch. How Claude Code itself overwrites it was not measured.

## Acceptance (2026-09-30, Clockwork 2.0; no saved record)

**Passed:** install, re-run, IDs, guard and hooks on fresh Next.js and WordPress repos; `--adopt` on copies of two live projects; intake on an invented transcript.

**Run once:** one real night ran on a dogfood project on 2026-10-19. Two incidents: a test wrote to the real `~/.claude/settings.json`, and verifier clones filled the disk. Both are prevented by the isolate tool (9a): `.claude/tools/isolate.mjs` runs project tests with a throwaway home and checks a commit out as a worktree after a free-disk check.

**Not run yet:**
- a real night on this version: none since 2026-10-19, so none with the isolate tool, the task records, `verdict`, the takeover or the morning report; and no usage-limit reset during a night;
- the outcome tasks in `evals/` on a real model (`evals/run.mjs` bills real sessions; it has not been run);
- `claude -w` with a name used a second time: whether the overwritten branch keeps its reflog is not known (see [how-it-works.md](how-it-works.md), "A worktree name used twice");
- a real `claude -w` session writing tasks;
- the verify, intake and onboarding workflows on a real model (their tests use mocks);
- pulling mail or calendar items;
- a real Codex session: the Codex hooks are tested only with recorded Codex-format inputs (`test/codex-cleanup.test.mjs`);
- `/clockwork-sessions:onboard` run end to end from the installed plugin. Its install, the skill's inventory and `onboard.mjs` from the installed copy were checked in an isolated config folder;
- `cleanup.mjs --apply` on a real project: its removal ran only on test repositories (a dry run on one real project left no saved record);
- a real interactive session on Linux or Windows. CI runs every test on real Linux and Windows machines on each push to main (Linux passes, Windows does not yet, see above), but no session with a real `claude` has run on either.

Live projects join only through onboarding (decision D15 in [WHY.md](../WHY.md)).
