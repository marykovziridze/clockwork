# Working on the kit

Checks CI runs on every push (`.github/workflows/test.yml`), each also runnable in the kit folder:

- `node --test --test-timeout=180000 "test/*.test.mjs"`: every offline test (CI gives each file 6 minutes, `--test-timeout=360000`, as its machines are slower).
- `node dev/check-size.mjs`: no code file over 600 lines (tests 800). Larger files are listed in `dev/size-baseline.txt` and may only shrink.
- `node dev/build.mjs --check`: `guard-bash.mjs`, `registry.mjs` and `onboard.mjs` match their source modules, each module imports exactly the names it uses from the other modules (imports from outside, such as Node built-ins or `registry.mjs`, are not checked), and the built file is valid JavaScript.
- `node dev/guard-corpus.mjs`: the guard gives its recorded answer to 3,305 inputs, by day and overnight.

## The evals

`evals/` holds test tasks that run on a real model, with and without the kit, and a runner that bills real sessions (`evals/README.md`). The offline tests cover it without a model: `test/evals-graders-*.test.mjs` feeds every task's grader known-good and known-bad end states (about two minutes), and `test/evals-runner.test.mjs` runs the runner against a fake `claude` (`test/evals/fake-claude.mjs`). A new task needs both kinds of end state, or the first test fails.

## The whole-night test

`test/night-b.test.mjs` to `test/night-e.test.mjs` replay scripted nights: the real `overnight.sh` launches a fake `claude` (`test/night/fake-claude.mjs`) that follows a script, and every scripted tool call goes through the installed project's real hooks, the real `registry.mjs` and real git worktrees. `test/night-a.test.mjs` checks the fake against recordings of real Claude Code sessions (`test/night/fixtures/`). Each night ends with its morning report compared with what must be in it. A test marked todo there is an expected failure that names the step which must make it pass. How it works, what was recorded and what is not emulated: `test/night/README.md`.

## The night's journal and the morning report

`src/registry/night.mjs` holds all of it: `nightJournal` (one appended line per event, each a single write of under 512 bytes, so parallel hooks need no lock), `nightMark` (the activity marks), `nightReport` and the `night` command. `registry.mjs` journals its own task commands overnight; `guard-bash.mjs`, `guard-edit.mjs` and `night-journal.mjs` (the `PermissionDenied` hook in `overnight-settings.json`) call the two writers through the built `registry.mjs`, and `session-start.mjs` calls `nightReport`. The writers never throw and print nothing: a line or mark that cannot be written must not change a guard's answer, and `node dev/guard-corpus.mjs` must stay identical. `test/night-report.test.mjs` covers the module and the hooks; the whole nights check the report text.

Two limits to keep in mind. The report sorts by each task's status in the morning and adds only facts: what the journal holds (`taskEntry` in `night.mjs`) and what the task's record holds about its attempts and the checks `verdict` recorded that night (`recordFacts`). Nothing is ever read out of a row's or a note's free text. And a refusal by a `permissions.deny` rule is journalled only if Claude Code fires `PermissionDenied` for it, which is not known (the event is documented for auto mode's denials).

## The task records

`src/registry/attempts.mjs` holds the record per task (`.claude/.state/tasks/T-<n>.json`: read, write, the upgrade pass and its stamp, who may write) and `src/registry/start.mjs` holds `start`, the takeover, parking, `reopen` and the lines `show` adds. The rules, each stated once as a table in a comment and tested as a matrix in `test/task-attempts.test.mjs` and `test/task-records.test.mjs` (their shared fixture is `test/task-kit.mjs`):

- **`start`** (the table at `cmdStart`), **the takeover** (`retryDecision`: whose machine, started by night or by day, the worktree fresh, quiet or gone, the night's takeover free or used) and **who may write** (`holderRule`). `show` prints the takeover decision as `retry:` from the same function `start` acts on.
- **State is structured, never text.** A decision reads the record, git and the night's marks. A row's text is read back once only: its status word, on the day its record is made (`newRecord`).
- **Two files, one change** (`commitTask`): the record is written first with `pending` (the row text it is about to write), then the row, then `pending` is cleared; the next command on that task finishes a change a crash left half done. `CLOCKWORK_REGISTRY_FAULT=task-after-state` or `task-after-row` stops a change at that point, for the tests.
- **The upgrade.** The first task command in a project writes a record for every task row and then `.claude/.state/tasks/.upgraded`. Only in that pass is a row that is already built `legacy`; a record made later starts from the row with nothing legacy, so deleting a parked task's record does not un-park it.
- **Quiet time** (`quietOf`) is the latest of the worktree's activity mark, git's own files in it, the night's wake-up time and the attempt's start. A test moves time by setting those back; the shipped code fakes no clock.
- **This machine** is a random id in `.claude/.state/machine-id` (`machineId`), written once per copy of the project (as a temp file linked into place; never anew while a record carries an id: exit 3, `machine-id`); a record that still holds a host name counts as this machine's while its worktree and repository folders exist here (`mine`).
- **A slow git is never an answer** (`gitTry`): "no" is what git says; a git that ran out of time stops the command with exit 4. The questions about where a command runs and a hand-in's fingerprint are asked before the lock is taken (`prepTask`); inside the lock the hand-in reads HEAD again and uses the prepared fingerprint only if nothing moved. `CLOCKWORK_GIT_TIMEOUT_MS` shortens git's time limit, for the tests.
- **A parked task** (`needsUser`) takes no `status` except a move to VOID by day (overnight that is refused too: the answer is the user's), and no write from the worktree it was parked with; `append`, `show` and `reopen` (by day) work.
- **The fence** (`openTask`) holds while the folder is still on the replaced attempt's branch or its HEAD holds that attempt's own commits; `reopen` lifts it (`fenceOff`).
- **The holder rule goes by the status a write lands on and the record, never by the status it comes from** (the table at `holderRule`): a task reaches BUILT, VERIFYING or LIVE-UNVERIFIED only when its open attempt has a commit on record, and only a hand-in (BUILT from the holder's worktree, or by day with `--reason`) changes that commit. Once handed in, VERIFYING and LIVE-UNVERIFIED are anyone's plain write and BUILT is one from the main checkout or by day with `--reason` (the verifier's PARTIAL); another builder's worktree is refused. The holder (`holds`) is the attempt's worktree while it is still on the attempt's branch. A legacy record, and a built row with no attempt on record, are exempt; the first until its row goes back to OPEN. `test/task-routes.test.mjs` walks every command from every reachable state of five starting records and checks what must hold on any route; a change to the rule must keep that walk green (about a minute).
- **The fence** skips the branch test for a detached HEAD.
- **Exit 4 means nothing was written.** `mint` and `reopen` ask git before the lock (`prepTask`), as `status` and `start` do, so a slow git cannot stop them after the row or the record changed.
- **A refused row write** inside `commitTask` puts the record back as it was; `pending` is left only by a real crash.

## Saved work

`src/registry/saved.mjs` holds `saveWork`: a copy under `refs/clockwork/saved/` of a `worktree-*` branch that has no folder (or is about to lose it) and holds commits not on the default branch, and the one or two lines that say so. `session-start.mjs`, `cleanup.mjs` and `guard-bash.mjs` (before a `git worktree remove` it does not refuse) call it through the built `registry.mjs`. It never throws, changes no guard answer, and never moves or deletes a copy. Its cost must not grow with the number of branches: one `for-each-ref --no-merged`, reflogs read as files, one `rev-list` for all copies, and everything inside one deadline (the tests count git calls). What was told how often, and what was judged merged, is in `<git common dir>/clockwork-saved.json`. `test/saved-work.test.mjs` plays a reused name with plain git, both as a reset and as a delete, and names the case that stays uncovered.

## Checks: `verdict`

`src/registry/verdict.mjs` holds the report reader and the command; the counting helpers (`checkCounts`, `blockedHit`) and the two rules that lean on them (a failed change is refused a second hand-in; VERIFIED by status needs a PASS on record) are in `attempts.mjs`. What must hold on every route is listed at the top of `verdict.mjs`, and the walk in `test/task-verdict-walk.mjs` checks it after every command. The walk is cut into four test files (`test/task-verdict-routes*.test.mjs`: the plain routes, after a reopen, after a takeover, and two other starts) so that none runs long; each takes under half a minute alone. `test/task-verdict.test.mjs` covers the cases one by one.

- **The tool reads the report itself** (`readReport`): strict to close, tolerant to fail. The worst of several lines or files wins.
- **Which commit** (`belongs`): the hand-in, a commit that holds it, one recognised before (`landed`), or its rebased copy (every patch-id of the hand-in among `<the attempt's base>..<the report's commit>`). Else `stale-sha`, and nothing is counted.
- **Counting** (`checkCounts`): failed = the different builder commits with a BLOCK after `floor`, keyed by `change` (the hand-in's fingerprint against the main checkout's HEAD, the same after a rebase onto a moved main), else by sha. Not measured = the different PARTIAL reports (path and content hash) on the commit on record. `reopen` sets `floor`; `blockedHit` ignores it, so a commit that failed stays refused.
- **Parking** is a `verdict` that reaches `tasks.failLimit` or `tasks.partialLimit`: exit 0, `parked: true`, the question in the row and in `needsUser`. The attempt ends `stopped`, so its worktree is write-fenced until the user's `reopen`.
- **The commit fence** (`fencedBy`): a report on a commit that holds a replaced or stopped attempt's own commits (`left.own`) is refused. `reopen` lifts it with the write fence (`fenceOff`). `copyFencedBy` adds their rebased copies: a commit beyond the hand-in with the patch-id of one of them; a patch the new builder handed in itself is never fenced.
- **A report counts once, by its path**: the same content again is "already recorded", other content under the same path is `report-changed`. A hand-in with no commit of its own has no `change` id (`printOf`); a check recorded before `change` existed is matched by the attempt's own fingerprint.
- **Every git question is asked before the first write**, the slow ones (the fence, the rebase check) before the lock as well (`memo`), so a refusal and an exit 4 leave the row and the record as they were.
- **Rows the tool has no attempt for** (a legacy record; a built row whose record is gone) take a verdict as before the records: judged on the report's own commit, with no "which commit" question. Not a git project: no record, the row moves by what the report says.
- The guards on top (`verdictCommand` in `src/guard-bash/main.mjs`, by day and overnight): a subagent other than the verifier is refused `registry.mjs verdict` by name, and every subagent is refused `reopen`. The command is read as `registry.mjs` reads it (the first word after the script that is not an option), in every nesting the guard reads; the script is known by its resolved name (a glob expanded on disk, letter case ignored where the disk ignores it, a variable the line set filled in), and a command the guard cannot read (a variable the line does not set, xargs input) is refused to every subagent. Overnight both guards also refuse a write to `.claude/.state/tasks/` and `.claude/.state/night/` (`GUARD_PATH` in `guard-paths.mjs`, `GUARD_FILE` in `guard-edit.mjs`): only `registry.mjs` and the hooks write there, as code and not as a tool call, so their own writes pass.

A refusal with a reason word carries it in `--json` as `error.reason`, and overnight in the journal line's `why`.

## The built files

`plugin/templates/claude/hooks/guard-bash.mjs`, `plugin/templates/claude/tools/registry.mjs` and `plugin/onboard/onboard.mjs` are generated. Edit the modules in `src/guard-bash/`, `src/registry/` or `src/onboard/`, then run `node dev/build.mjs`. Each still ships as one file: every project gets one `guard-bash.mjs` (a hook that loaded several files could hang on one that iCloud has moved off the disk), and the kit keeps one `onboard.mjs` in `plugin/onboard/`, next to `platform.mjs`.

After an import changes, `node dev/build.mjs --fix-imports` rewrites each module's imports and exports to match what it uses.

## What a command is handed besides its words

`src/guard-bash/inputs.mjs` holds the three routes by which a program is told what to run without it standing after the program's name; `flatten.mjs` applies them.

- **Standard input.** `xargs` takes arguments there, and a shell with no script (`sh`, `bash -s`, `bash /dev/stdin`) takes its commands there. Text the command line itself holds (`echo … |`, `printf`, `cat <<EOF |`, a here-document, also one on an enclosing `sh -c`) is filled in and the real command is judged. Any other input (a file through `cat`, `curl … | sh`, `<&3`) cannot be read: asked by day, refused overnight (`R.hidden`), when it picks the program, the script, or a deploy tool's or git's sub-command. `sh < file` is judged as `sh file`. Unchanged: overnight a deploy tool that takes arguments from an unread pipe is refused, and by day it runs when its sub-command is written out.
- **Variables for an inner shell.** A value written on the line (`V=x sh -c '…$V'`, `env V=x`, `export V=x;`, `V=x;`) is filled into the text an inner shell or `eval` runs. Words on the outer line are left as they were (`V=--prod; vercel $V` is not filled in). `BASH_ENV=<file>` (and `ENV=<file>` for `sh -i`) is judged as `bash <file>`.
- **Wrappers.** `script` is unwrapped in both forms (`unwrap` in `normalize.mjs`). A deploy tool's production command, or a shell with `-c`, is judged as itself behind a wrapper named in `CARRIERS` (`flock f vercel --prod`, `op run -- terraform apply`) or behind any unknown program after a `--` (`carried` in `flatten.mjs`). A program that only names the tool (`tldr npm publish`) is no wrapper. `sh -n` runs nothing, and `cat <file> | sh` with the file written out and on disk is judged as `sh <file>`.

Not read, by design: what a script does by day (`node dep.js`, `python x.py`, `bash up.sh`), a variable the line does not set, input through `bash <(…)` or `source`, and other interpreters fed on standard input (`echo … | node`). `test/guard-inputs.test.mjs` holds the cases and the everyday commands that must keep their answer.

## Changing what the guard does

`node dev/guard-corpus.mjs` fails on any changed answer and names the command. When the change is meant, record the new answers on macOS with `node dev/guard-corpus.mjs --write` and commit `dev/guard-corpus/expected.jsonl` with it. Answers Linux gives differently by design are in `dev/guard-corpus/linux.jsonl`.
