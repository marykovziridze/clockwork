# Working on the kit

Checks CI runs on every push (`.github/workflows/test.yml`), each also runnable in the kit folder:

- `node --test --test-timeout=180000 "test/*.test.mjs"`: every offline test (CI gives each file 6 minutes, `--test-timeout=360000`, as its machines are slower).
- `node dev/check-size.mjs`: no code file over 600 lines (tests 800). Larger files are listed in `dev/size-baseline.txt` and may only shrink.
- `node dev/build.mjs --check`: `guard-bash.mjs`, `registry.mjs` and `onboard.mjs` match their source modules, each module imports exactly the names it uses from the other modules (imports from outside, such as Node built-ins or `registry.mjs`, are not checked), and the built file is valid JavaScript.
- `node dev/guard-corpus.mjs`: the guard gives its recorded answer to 3,057 inputs, by day and overnight.

## The whole-night test

`test/night-b.test.mjs` and `test/night-c.test.mjs` replay scripted nights: the real `overnight.sh` launches a fake `claude` (`test/night/fake-claude.mjs`) that follows a script, and every scripted tool call goes through the installed project's real hooks, the real `registry.mjs` and real git worktrees. `test/night-a.test.mjs` checks the fake against recordings of real Claude Code sessions (`test/night/fixtures/`). A test marked todo there is an expected failure that names the step which must make it pass. How it works, what was recorded and what is not emulated: `test/night/README.md`.

## The built files

`plugin/templates/claude/hooks/guard-bash.mjs`, `plugin/templates/claude/tools/registry.mjs` and `plugin/onboard/onboard.mjs` are generated. Edit the modules in `src/guard-bash/`, `src/registry/` or `src/onboard/`, then run `node dev/build.mjs`. Each still ships as one file: every project gets one `guard-bash.mjs` (a hook that loaded several files could hang on one that iCloud has moved off the disk), and the kit keeps one `onboard.mjs` in `plugin/onboard/`, next to `platform.mjs`.

After an import changes, `node dev/build.mjs --fix-imports` rewrites each module's imports and exports to match what it uses.

## Changing what the guard does

`node dev/guard-corpus.mjs` fails on any changed answer and names the command. When the change is meant, record the new answers on macOS with `node dev/guard-corpus.mjs --write` and commit `dev/guard-corpus/expected.jsonl` with it. Answers Linux gives differently by design are in `dev/guard-corpus/linux.jsonl`.
