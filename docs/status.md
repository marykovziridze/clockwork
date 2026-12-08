# What is tested

## Offline tests

`node --test --test-timeout=180000 "test/*.test.mjs"` in the kit folder runs every test offline; a hung test fails after 3 minutes. Tests that need real projects or the `claude` binary run only with `CLOCKWORK_LIVE=1` and are skipped otherwise.

CI (`.github/workflows/test.yml`) runs them on every push: macOS and Linux (Node 22; Linux also Node 24) must pass. Windows runs too but does not fail the build: on 2026-12-08, 101 of 1,344 Windows tests failed, some because the tests assume macOS and some from real path bugs (a short `RUNNER~1` path and its long form are taken for two different folders).

## Acceptance (2026-09-30, Clockwork 2.0; no saved record)

**Passed:** install, re-run, IDs, guard and hooks on fresh Next.js and WordPress repos; `--adopt` on copies of two live projects; intake on an invented transcript.

**Not run yet:**
- a real overnight run, including a usage-limit reset;
- a real `claude -w` session writing tasks;
- the verify, intake and onboarding workflows on a real model (their tests use mocks);
- pulling mail or calendar items;
- a real Codex session: the Codex hooks are tested only with recorded Codex-format inputs (`test/codex-cleanup.test.mjs`);
- `/clockwork-sessions:onboard` run end to end from the installed plugin. Its install, the skill's inventory and `onboard.mjs` from the installed copy were checked in an isolated config folder;
- `cleanup.mjs --apply` on a real project: its removal ran only on test repositories (a dry run on one real project left no saved record);
- anything on Linux or Windows: those paths are simulated in the tests on macOS (a faked platform, `path.win32`).

Live projects join only through onboarding (decision D15 in [WHY.md](../WHY.md)).
