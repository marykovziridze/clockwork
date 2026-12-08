# Working on the kit

Checks CI runs on every push (`.github/workflows/test.yml`), each also runnable in the kit folder:

- `node --test --test-timeout=180000 "test/*.test.mjs"`: every offline test.
- `node dev/check-size.mjs`: no code file over 600 lines (tests 800). Larger files are listed in `dev/size-baseline.txt` and may only shrink.
- `node dev/build.mjs --check`: `guard-bash.mjs` and `onboard.mjs` match their source modules, and each module imports exactly what it uses.
- `node dev/guard-corpus.mjs`: the guard gives its recorded answer to 3,057 inputs, by day and overnight.

## The two built files

`plugin/templates/claude/hooks/guard-bash.mjs` and `plugin/onboard/onboard.mjs` are generated. Edit the modules in `src/guard-bash/` or `src/onboard/`, then run `node dev/build.mjs`. Projects still get one file each: a hook that loads several files could hang on one that iCloud has moved off the disk.

After an import changes, `node dev/build.mjs --fix-imports` rewrites each module's imports and exports to match what it uses.

## Changing what the guard does

`node dev/guard-corpus.mjs` fails on any changed answer and names the command. When the change is meant, record the new answers on macOS with `node dev/guard-corpus.mjs --write` and commit `dev/guard-corpus/expected.jsonl` with it. Answers Linux gives differently by design are in `dev/guard-corpus/linux.jsonl`.
