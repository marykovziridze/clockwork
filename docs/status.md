# What is tested

## Offline tests

`node --test --test-timeout=360000 "test/*.test.mjs"` in the kit folder runs every test offline; a hung test fails after 6 minutes, the limit CI uses. Tests that need real projects or the `claude` binary run only with `CLOCKWORK_LIVE=1` and are skipped otherwise.

CI (`.github/workflows/test.yml`) runs them on every push: macOS and Linux (Node 22; Linux also Node 24) must pass. Windows runs too but does not fail the build: on 2026-12-08, 101 of 1,344 Windows tests failed, some because the tests assume macOS and some from real path bugs (a short `RUNNER~1` path and its long form are taken for two different folders).

What CI proves on 2026-12-11 (the last run on main, 2026-12-10): every offline test passes on real macOS and Linux machines; on Windows 114 of 1,459 failed. On macOS and Linux the guard gives its recorded answer to each of 3,118 inputs (`dev/guard-corpus.mjs`; each is asked by day and overnight). The whole-night harness (`test/night/`) runs scripted nights through the real launcher, hooks and `registry.mjs` and checks each morning report; only `claude` is a fake that follows a script, so it does not prove that a model follows the skills.

## Acceptance (2026-09-30, Clockwork 2.0; no saved record)

**Passed:** install, re-run, IDs, guard and hooks on fresh Next.js and WordPress repos; `--adopt` on copies of two live projects; intake on an invented transcript.

**Run once:** one real night ran on a dogfood project on 2026-10-19. Two incidents: a test wrote to the real `~/.claude/settings.json`, and verifier clones filled the disk. Both are prevented by the isolate tool (9a): `.claude/tools/isolate.mjs` runs project tests with a throwaway home and checks a commit out as a worktree after a free-disk check.

**Not run yet:**
- a real night since the isolate tool, and a usage-limit reset during a night;
- a real `claude -w` session writing tasks;
- the verify, intake and onboarding workflows on a real model (their tests use mocks);
- pulling mail or calendar items;
- a real Codex session: the Codex hooks are tested only with recorded Codex-format inputs (`test/codex-cleanup.test.mjs`);
- `/clockwork-sessions:onboard` run end to end from the installed plugin. Its install, the skill's inventory and `onboard.mjs` from the installed copy were checked in an isolated config folder;
- `cleanup.mjs --apply` on a real project: its removal ran only on test repositories (a dry run on one real project left no saved record);
- a real interactive session on Linux or Windows. CI runs every test on real Linux and Windows machines on each push (Linux passes, Windows does not yet, see above), but no session with a real `claude` has run on either.

Live projects join only through onboarding (decision D15 in [WHY.md](../WHY.md)).
