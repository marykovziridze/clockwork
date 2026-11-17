# Changelog

## Unreleased

**Added**
- Solo mode (decision D17) for a project with no client: `install.mjs --mode solo`, kept in `clockwork.json` as `"mode": "solo"`. It installs no CLIENT.md, MEETING-LOG.md or APPROVAL-QUEUE.md and no `pre-send` skill, sets `idPrefixes` to T, A and D, and adds a `DECISIONS.md` registry (`## Decisions`, D rows). OPEN-ASKS holds the user's asks and every call waiting on them. The solo AGENTS.md, CLAUDE.md and intake routing come from `templates/solo/`, so no kit-managed file is edited per project. Intake in solo mode routes decisions and design rulings to D rows and asks and commercial questions to A rows, and keeps its ingest record (each source's hash, so a repeat is refused even after its folder moves) in `PM/INTAKE-LOG.md`, a plain log only intake writes, instead of a MEETING-LOG. The contradiction check reads DECISIONS.md. The doctor skips client checks and runs its settled-decision check on DECISIONS.md against open A rows.
- `install.mjs --agent-model <alias>`, kept as `agentModel`: every kit agent's frontmatter `model:` line is set to that alias at install, and the manifest records the pinned bytes, so upgrades keep the pin.
- On a project that already has a clockwork.json, `--mode` and `--agent-model` are ignored with a notice: the project's file wins, and switching an existing project between client and solo is a migration, which the notice spells out.
- `/clockwork-onboard` asks whether the project is solo and whether every agent should use one model; the workflow takes `solo` and `agentModel` and passes them to the installer and its own agents. In solo, the sweep sends decisions to D rows (a project's existing decision log is kept, never re-asked), and `onboard.mjs coverage` accepts a D row as proof that a design line was retired.
- `test/solo-mode.test.mjs`: install, mint, check, doctor, intake plan/apply/verify and upgrade in solo mode on the real templates, and that client mode is unchanged.
- `registry.mjs compact <ID> [--keep N]` moves a row's older status text to `<registryDir>/reports/<ID>-history.md` and leaves `· history reports/<ID>-history.md` in the row. Why: `status` and `append` only ever add to the status cell, so a long-running row reached `rowBudget` and then every `status` was refused, ✅ VERIFIED included, and rows may be written only by the tool. The segment rule: the status cell splits on ` · `, the separator `append` and `mint` write; `status` writes none, so a status call's text and the text after the old marker are one segment. The first N segments stay (default 1), and so does any segment holding `opened <date>` or `due <date>` (the doctor reads those from the row) and the pointer. The doctor ages a BUILT row by the latest date in its status cell, so the pointer carries the latest moved date, `history reports/T-1-history.md (latest 2026-11-04)`, and the doctor's ages, due dates and undated counts are the same before and after (tested against the doctor). The history file is appended to, never overwritten: a dated section with the moved segments one per line and the whole row before, both verbatim. Same write discipline as the other writes (lock, re-read, temp file + rename, re-read to verify). History is written first; when the registry write then fails, the new section comes back out only while the registry on disk still holds the old row, so a failure after the new registry file was swapped in keeps the only copy of the moved text (fault-injection tests for both cases). It refuses an unknown ID, a pointer or archived row, and a ✅ VERIFIED task row whose evidence would leave the row, and it names moved segments that mention open work. A second run with nothing new to move changes nothing. On copies of two real rows (1,497 and 1,485 characters), compact left 337 and 504, and the ✅ VERIFIED that had been refused then went through.

**Fixed** (cross-check 2026-11-17)
- Fix 1: an upgrade now updates a kit hook entry the user never changed. Before, `install.mjs --apply` counted a hook as present when its script was wired at all, so a new matcher, command form or field in the kit (such as blocking when a guard fails) never reached a project that already had the hooks. `hook-history.json` lists every hook wiring the kit has shipped (from the git history: 2.1.0 to 2.5.0 for `settings.json`, 2.4.0 to 2.5.0 for the Codex file). A project entry equal to one of them is brought to the current template, matcher included; when the old group also holds the user's own handler, only the kit's handler moves. An entry the user changed is kept and named in a `NOTE` line with what the kit uses. Each future change to a hook template appends one entry; a test fails when the last entry differs from the template.

- Fix 2: the guards refuse when they cannot check overnight. Before, an unreadable hook input, an internal error (such as a command nested 20,000 levels deep) or a guard that could not start let the command or edit through with a "NOT checked" note nobody reads at night. Now, with `OVERNIGHT=1`, each of those is a refusal. Both PreToolUse hooks set `"onFailure": "block"` (Claude Code 2.1.295 or later, https://code.claude.com/docs/en/hooks, read 2026-11-17), so a guard that cannot start, crashes or times out blocks the call by day too. A `clockwork.json` that is there but not valid JSON is now an error, not "use the defaults": one stray comma used to drop the project's own production patterns without a word. By day every call names the file and the checks run with the defaults; overnight every command and edit is refused until the user fixes it. Overnight the guards also refuse edits and shell writes to their own files: `.claude/hooks/`, `.claude/*settings*.json`, `.claude/clockwork.json`, `.codex/hooks.json`. The ssh pattern used on scripts overnight could be made to run past the hook timeout with a crafted line (37 options took 8 s); it now has one way to match, and 40 options take milliseconds. Tests: `test/fail-closed.test.mjs`; the old test that a broken `clockwork.json` falls back to the defaults now checks the new behaviour.
- Fix 3: hook wiring that works on Windows. Every hook now runs in exec form, `"command": "node", "args": ["${CLAUDE_PROJECT_DIR}/.claude/hooks/<hook>.mjs"]`: Claude Code starts node with no shell, so the bare `$CLAUDE_PROJECT_DIR` that PowerShell reads as empty is gone, and a project path with spaces or quotes needs no quoting (https://code.claude.com/docs/en/hooks, "Exec form and shell form", read 2026-11-17). Before, on Windows without Git Bash every edit was blocked and the other hooks failed. The shell guard's matcher is `Bash|PowerShell|Monitor`: on Windows Claude Code sends shell commands through the PowerShell tool, and a `Bash`-only hook never fires there, so `git add -A`, `git stash` or a force-push to main ran unchecked. `guard-bash` now checks PowerShell text with the same rules: backslash paths, backtick escapes, `GIT.exe`, `Set-Location`, nested `pwsh -Command`, `cmd /c` and `Invoke-Expression "<text>"` are read; cmdlets that write (`Set-Content`, `Add-Content`, `Out-File`, `Remove-Item`, `Move-Item`, `Copy-Item` onto a file, `[IO.File]::Write…`) count as registry writes. What it cannot read is refused by category, not the whole tool: `-EncodedCommand` is denied; `Invoke-Expression` of a variable, `Start-Process`, `Invoke-Command` and `[scriptblock]::Create` are asked about by day and denied overnight. The edit guard's matcher names `NotebookEdit`: a matcher of plain names is an exact list, so `Edit|Write` never matched it, although two comments said it did. The Codex file keeps its matchers: Codex reports shell commands as `Bash` on every platform. Windows behaviour is simulated (PowerShell-shaped hook input, exec form spawned without a shell), not run on Windows. Tests: `test/windows-wiring.test.mjs`; the settings test in `test/hooks.test.mjs` now pins exec form and the new matchers.
- Fix 4: the "offloaded by iCloud" test runs only on macOS. A file with a size but 0 disk blocks is what iCloud leaves when it offloads a file, so the kit never reads one (the read can hang). On Windows, Node reports blocks from the file's allocation size, and small files may report 0 (not run on Windows; the libuv source says so); sparse files and some network mounts on Linux do too. There the kit refused healthy files, guards skipped `clockwork.json`, intake refused a paste, and onboarding left files out, each with a `brctl` hint that exists only on macOS. Now `registry.mjs offloadState` and the inline copies in `guard-bash`, `guard-edit`, `session-start` and `clockwork-doctor` apply the test only when `process.platform` is `darwin`, and the message names `brctl` and Finder only there. Tests: `test/offload-platform.test.mjs`, with other platforms simulated on macOS (a real 0-block sparse file, `process.platform` replaced), and a source check that every copy of the test carries the macOS gate.
- Fix 17: the plugin is the `plugin/` folder, not the whole repository. Before, every plugin install (and every directory scan) carried `test/` (with fake tokens in URLs), `benchmarks/` (scripts that start `claude` with your login) and `publish.mjs` (a force-push tool). Now `.claude-plugin/marketplace.json` points at `./plugin`, which holds only what a project install needs: `install.mjs`, `hook-history.json`, `VERSION`, `onboard/`, `templates/`, `skills/`, the manifest, the icon and a README. `plugin.json` names the icon (`"icon": "./icon.png"`); before, the file was there but no field pointed at it. `marketplace.json` records the 2.5.0 rename in a `renames` map (`clockwork` to `clockwork-sessions`), so an install under the old name moves over. `plugin.mjs` writes `plugin/README.md` from `README.md` with links made absolute, because the directory shows the plugin folder's README. The README's figure is a Markdown image (one per GitHub theme) instead of HTML. From a clone the installer is now `plugin/install.mjs`; a `--global-skill` copy made before this records the old kit path, so run `node <clone>/plugin/install.mjs --global-skill --apply` once. `claude plugin validate --profile directory --strict plugin` and `claude plugin validate --strict .` pass (Claude Code 2.1.326). Tests: `test/plugin.test.mjs` (lean folder, icon, renames, README); every test now reads the kit files from `plugin/`.
- Fix 5: `install.mjs <project> --remove` takes Clockwork out of a project. Before, there was no way out: `claude plugin uninstall` leaves every onboarded project's hooks in place (they were copied into the project), so `git add -A` and `git stash` stayed blocked, and the manifest listed only 28 of the 45 files an install writes. `--remove` lists what it would do and changes nothing; `--remove --yes` does it. It removes every kit file still as the kit wrote it, the project-owned files the kit created if nobody changed them, the kit's hook entries in `.claude/settings.json` and `.codex/hooks.json` (an entry equal to the current template or an earlier kit default; one the user changed is kept and named), the permission rules and `.gitignore` / `.worktreeinclude` lines the kit added, and the manifest. Registries stay unless `--include-data`. Every file it changes or deletes is copied first to `<project>/.clockwork-removed-<time>/`. The manifest now records, besides the kit files, every project-owned file the kit created (with its hash then, and whether it is a registry), the lines it added and the permission rules it added. A project installed with 2.5.0 or earlier has no such record: its `AGENTS.md`, `CLAUDE.md` and `clockwork.json` are kept and named. Documented in `docs/install.md` ("Remove Clockwork from a project", with the plugin's own folder for users without a clone) and the README. Tried on a throwaway git project with an isolated HOME: install 43 changes, remove 36, the 8 registries kept. Tests: four `Fix 5` tests in `test/installer.test.mjs`.

**Changed**
- The guards and the doctor treat every file `idPrefixes` names as a registry (written only through `registry.mjs`); a client project's own DECISIONS.md is untouched. `rules/registries.md` also loads for DECISIONS.md.
- `status` and `append` over `rowBudget` name the exact `compact` command when compacting makes room (`cd '<project>' && node '<project>/.claude/tools/registry.mjs' compact T-1 --keep 2`, which works pasted from any folder, with the smallest `--keep` that compact accepts and after which the write fits), and say to shorten the text when it would not. They do not compact on their own: one command, one write, each verified.
- ✅ VERIFIED evidence: a `<ID>-history.md` path is not accepted in any letter case (macOS folders ignore case), because compact writes that file for every compacted row; the refusal says so instead of "no such file".
- `rules/registries.md` lists `compact`; three lines reworded to stay under its 3,072-byte budget.
- 926 offline tests (923 pass, 3 skipped without `CLOCKWORK_LIVE=1`), run 2026-11-05; 914 (911 pass, 3 skipped) before the compact change. Each of 8 mutants of compact (rollback guard or undo removed, lock removed, case-sensitive history match, no date on the pointer, `due` not kept, hint fixed at `--keep 1`, hint without the `cd`) fails at least one test.

## 2.5.0 (2026-10-14)

**Added**
- The plugin is named `clockwork-sessions`, because the Claude directory already lists a connector called "clockwork". It carries a listing icon: the dial from the README figure. `PRIVACY.md` says what Clockwork stores (only in the project) and sends (only `git fetch`); `plugin.json` links it as `privacyPolicyUrl`.
- Clockwork installs as a Claude Code plugin: `claude plugin install clockwork-sessions --marketplace https://github.com/marykovziridze/clockwork`, then `/clockwork-sessions:onboard` in the project. The repository is its own marketplace (`.claude-plugin/marketplace.json`). The plugin carries one skill, the onboarding skill with the kit at `${CLAUDE_PLUGIN_ROOT}`. It adds no hooks, so a plugin install changes no project until it is onboarded. `plugin.mjs` writes `plugin.json` and `skills/onboard/SKILL.md` from `onboard/SKILL.md` and `VERSION`, and `--check` fails when they drift. `claude plugin validate --strict` passes. Installed into an isolated config folder, the installed copy ran `onboard.mjs discover` and the installer's dry run. `/clockwork-sessions:onboard` has not yet run end to end from the plugin.
- 901 offline tests (898 pass, 3 skipped without `CLOCKWORK_LIVE=1`), run 2026-10-14.

## 2.4.0 (2026-10-14)

**Added**
- `cleanup.mjs` removes finished task worktrees and the dev servers running in them. A worktree goes only when: it has no uncommitted or untracked files; every ignored file is build output or an identical copy of the main checkout's (a worktree-only `.env`, note or nested repository keeps it, because `git worktree remove` deletes ignored files without asking); every commit is on the default branch; nothing in it changed for an hour (`--idle-minutes`); no live claim names it; and no process works inside it apart from dev servers and the npm wrappers that started them. If the process list cannot be read in full, nothing is removed. `--apply` judges each folder again right before removing it, stops its dev servers (keeping the folder if one does not stop), then runs `git worktree remove` without `--force`; the branch is kept. `--path` limits it to one worktree. Session start reports how many are ready to go. On one real client project the dry run found 18 of 27 worktrees removable, 9.1 GB; `--apply` has run only on test repositories. Reviewed twice by a fresh agent. Its findings are fixed and tested: ignored files deleted, a stale check, a failed lsof read as "nothing running", any listener or a node-based agent killed, sessions that work by `cd` unseen, non-ASCII ignored file names, and a global prune. The second round of fixes was not reviewed again.
- Codex support: `install.mjs --codex` writes `.codex/hooks.json`, which runs the five kit hooks in Codex. Under Codex every "ask" becomes a refusal (a Codex hook cannot ask the user), and `guard-edit` checks every file an `apply_patch` names. Tested with recorded Codex-format inputs, not in a real Codex session.
- 896 offline tests (893 pass, 3 skipped without `CLOCKWORK_LIVE=1`), run 2026-10-14.

**Changed**
- AGENTS.md: the merge step ends with `cleanup.mjs --path <worktree> --apply`; the skills row points to CLAUDE.md for the Claude-only list, which keeps the file under its 7,000-byte warning.

## 2.3.4 (2026-10-09)

**Changed**
- Intake no longer files a client request as a commercial question on a guess. `new_scope` is true only when the source calls the work new or extra, prices it, or the signed quote leaves it out. With no quote on file and none of that, the request becomes a task and the user is asked whether the quote covers it. Same rule in `extractor.md`, `item.schema.json` and the large-source check in `workflows/intake.js`. Measured on the three Harbor Ceramics call notes, 3 intakes each: the gift card link became a task in 5 of 6 runs, against 1 of 3 before. The large-source path was not benchmarked.

**Added**
- `benchmarks/intake-score.mjs`: an answer key for the record an intake leaves (13 items, 3 kinds of stale row), separating what the intake asked the user from silent errors. Tests in `test/intake-score.test.mjs`.
- Benchmark switches: `BENCH_MODEL`, `BENCH_EFFORT`, `BENCH_TAG` and `BENCH_ROOT` for `build-quality.mjs`, which now resumes after a stop and stops cleanly at a usage limit; `BENCH_ROOT`, `BENCH_SUBAGENT_MODEL`, `BENCH_ARMS` and `BENCH_PATCH` for `client-memory.mjs`.
- 877 offline tests (874 pass, 3 skipped without `CLOCKWORK_LIVE=1`), run 2026-10-09.

## 2.3.3 (2026-10-02)

**Added**
- `docs/benchmarks.md` and `benchmarks/`: three benchmarks run on real Claude Code sessions, each with its script and cleaned results. Parallel and overnight: Clockwork took the bad outcome from 4 of 4 and 3 of 4 runs to 0 of 4. Client memory: no difference when the notes sit in the repository. Build quality: the same in all three set-ups; Clockwork's process costs more per task.

## 2.3.2 (2026-10-02)

**Fixed** (found by running intake on a real model for the first time)
- Intake gave every task the deploy class `tbd`, which `registry.mjs` does not accept. Tasks now carry `preview` or `ship`: the extractor may set `deploy_class`, and `preview` is the default. A project's own older routing.md with `tbd` is mended when the plan is made.
- A promise to send something read "User approves: We owe: …", and one without a date ended in an empty "due". It now reads "User approves: …", and no "due" appears without a date. The due date also kept its space ("Sam · due …", not "Sam· due …").
- `registry.mjs append <ID> "…"` without `--text` was refused. Sessions wrote it that way in two separate live runs; it now works.
- 872 offline tests (869 pass, 3 skipped without `CLOCKWORK_LIVE=1`), run 2026-10-02.

## 2.3.1 (2026-10-01)

**Changed**
- The cycle figure in README.md is redrawn in the style of the launch film: bar ticks, and a hand that ticks round the dial and stops red one tick before Guard and Stop check, the two steps that can refuse. The motion is CSS inside the SVG, with no script; with reduced motion the hand stands still at Guard.

## 2.3.0 (2026-10-01)

**Added**
- `LICENSE` (MIT) and a public front page. README.md is rewritten around the cycle; the detail moved to `docs/` (install, how it works, test status, sharing a copy). The cycle figure ships in light and dark (`docs/assets/`), with its text as outlines.
- `publishAllow` in the private file: exact strings `publish.mjs` lets through although they hold a private term or word, such as the author's name on the LICENSE and the repo URL. Case-sensitive; the rest of the line is still checked.
- A test for the public pages: every relative link resolves, the figures carry no live text, and README.md, docs/ and LICENSE hold no emoji or em dashes.

**Changed**
- `AGENTS.md` for new projects: in agents other than Claude Code, where `$CLOCKWORK_TOOLS` is not set, the session writes the tools path out. Existing projects keep their own AGENTS.md.
- 871 offline tests (868 pass, 3 skipped without `CLOCKWORK_LIVE=1`), run 2026-10-01.

## 2.2.0 — 2026-10-01

**Changed**
- The kit names no person, client or company, so it can be shared. Kit files call the person who approves "the user" (approvals, the user's look, handover, "User approves: …" intake rows), and the intake type for questions to them is `question_for_user`. Project-owned files are never rewritten, so older projects keep their wording and still work: intake reads a routing row named `question_for_<name>`, and the registry treats a named look ("Sam's look") as open work.
- Onboarding has no special case for one company's team-kit folder any more. A project that keeps its tasks in GitHub Issues is mapped as a link, never copied into TASKS.md.
- Test fixtures use invented names. The live smoke tests read real project paths from `~/.claude/clockwork-private.json` (`$CLOCKWORK_PRIVATE`), never from the kit.
- `/clockwork-onboard`'s source default kit path is a placeholder; `install.mjs --global-skill` writes the real path, as before.

**Added**
- `publish.mjs`: pushes the committed kit to a git remote as one commit. It refuses while any published file or file name holds a `privateTerms` entry (anywhere), a `privateWords` entry (as a whole word) or the home folder path, and leaves out `_archive/` and `publishExclude` paths. Dry run by default; `--fresh` starts a new history.
- 866 offline tests (863 pass, 3 skipped without `CLOCKWORK_LIVE=1`), run 2026-10-01.

## 2.1.0 — 2026-10-01

**Added**
- iCloud offload handling across tools and hooks: a file iCloud has offloaded (size but no blocks on disk) is never read, because that read can wait forever. Each tool says which file and how to download it (`brctl download`). The guard hooks fail open with a one-line warning; overnight, guard-bash still denies on its built-in production checks and denies a script it cannot read.
- Baseline design floors in `rules/design-system.md`: sourced minimums (Material 3, WCAG, Apple HIG, installed design skills) that hold each unfilled project row. Minimums only; any layout is fine. Blank is not skip: the verifier measures them, so a page with no padding cannot pass.
- Craft lens in the verify workflow: a fresh reader judges how well the design is executed, never the design choice itself.
- Onboarding design-coverage gate: `onboard.mjs apply` refuses while a line of an old design file has no checked destination. It covers every design document discover lists (style and brand guides, design-tokens docs, a "Design System" folder) and a project's own `design-system.md`. When it cannot check, it says so and apply refuses.

**Changed**
- Tests no longer read live projects by default (`CLOCKWORK_LIVE=1` opts in), and a hung test fails after 3 minutes (`--test-timeout=180000`).

## 2.0.0 — 2026-09-30

Rebuilt from the v1 playbook into installable files. Reasons: `WHY.md`.

**Added**
- `install.mjs`: dry run by default, `--apply`, `--adopt` for v1 projects, a manifest of kit files, backups before any replace, refuses synced folders unless `--allow-synced`.
- Hooks: `session-start` (location, behind-origin, live peers, claimed files, doctor summary), `guard-bash` (blocks `git add -A`, `git commit -a`, `--no-verify`, `git stash`, force-push to main; overnight also blocks production commands, deploy scripts and scripts that upload), `guard-edit` (asks before a code edit in the main checkout while other worktrees exist), `prompt-intake` (spots pasted client material).
- `tools/registry.mjs`: the only writer of registry rows (mint, next, append, status, backup, rotate, check, show, list, line, report, claim, release) with a lock. `✅ VERIFIED` on a task needs evidence and a BUILT/VERIFYING row.
- `tools/overnight.sh` and the overnight skill: preflight, awake, lock, heartbeat log, `/goal` with a stop time.
- Skills: intake, verify, overnight, handover, pre-send. Agents: verifier, checker, builder, extractor. Workflows: verify-change, intake, build-slices. `tools/measure.js` for rendered-page checks.
- Registries: OPEN-ASKS, APPROVAL-QUEUE; status marker `🚀 LIVE-UNVERIFIED`.
- `clockwork.json` project config; `rules/engineering.md` (code rules, every stack); stack profiles for Next.js and WordPress; `.worktreeinclude`.
- `install.mjs --apply` prints the exact commit (and push) command; worktrees hold only committed files.
- Onboarding for existing projects (D15, D16): the `/clockwork-onboard` skill, `onboard/onboard.mjs` (discover, stage, census, compare, migrate, sources, rebase, apply) and the `onboard.js` workflow. Cases A (v1), B (own documents), C (none), and sweep mode for a project already on 2.0. Works on a staging copy; the real folder changes only on the user's "apply it", after a backup with `RESTORE.txt`. `install.mjs --global-skill --apply` installs the skill in `~/.claude/skills/` for every project.
- 745 offline tests (744 pass, 1 skipped without `CLOCKWORK_LIVE=1`), run 2026-09-30 with `node --test "<kit>/test/"`.

**Changed**
- CLAUDE.md is now 2 KB and starts with `@AGENTS.md`; the rules moved to AGENTS.md.
- The design system is a table in `.claude/rules/design-system.md`, rewritten in place, no longer append-only.
- The doctor reads its config, exits non-zero on a crash, and blocks at Stop only on errors the session created.
- Parallel sessions: a worktree per code-editing session and a claim message replace "separate branches = zero collision".

**Removed**
- The 53 KB playbook and ENGINEERING template as the source of rules (moved unchanged to `_archive/v1/`, with the v1 doctor template; not in shared copies).
- The unsourced "42k chars" CLAUDE.md ceiling.

**Fixed before release (review round 2)**
- Installer and doctor name a `.gitignore` line that ignores kit paths; the doctor errors when CLAUDE.md does not import AGENTS.md, and lists new archive, report and PM files in the registry commit command, with a different message for a worktree session.
- Claims compare one file however it is spelled or from whichever worktree; folders and globs cover what is under them; guard-edit asks before editing a file another session holds. `registry.mjs dedupe` fixes a duplicate ID without a hand edit; `line` keeps table rows inside their table.
- guard-bash also judges Monitor commands, asks before `reset --hard`/`restore .`/`clean -f` in a shared main checkout, and overnight blocks direct uploads (`curl -T`, wp-json writes, scp, sftp, rsync to a host, `wp --ssh`, `make deploy`).
- Overnight: the `/goal` names the plan file actually checked; plan, ledger and scratch moved from `.claude/` (protected) to `PM/`; client connector names left the kit file for `~/.claude/clockwork-overnight-deny.json`; the MCP check no longer claims to see claude.ai connectors.
- Skills: verify closes with one evidence-carrying `status` call, briefs the design source and states the cost; overnight names `build-slices` and `verify-change`; intake resumes a source saved but never routed and keeps a client ask's due date. Design rows MO-2, MO-3, CO-1, BAN-1 no longer contradict the ratified project rules.

**Fixed before release (review round 3)**
- A project may keep `.claude/` gitignored (D13): `.worktreeinclude` now carries the kit files (not the registries) into each `claude -w` worktree; install and the doctor never advise un-ignoring, ignore `!pattern` re-include lines from `git check-ignore -v`, and the doctor warns when a worktree's copy of rules or hooks differs from main. session-start prints the tools' absolute path and sets `$CLOCKWORK_TOOLS`.
- `install --apply` refuses a live project with its own records; onboarding (`/clockwork-onboard`) is the only way in (D15).
- One row rule for `registry.mjs` and the doctor: pointer rows, `✖ VOID — duplicate of` rows, `T-12a` and `T-5 · update` rows are not second rows. `registry.mjs` exports its parser and reads old counter formats in `next`/`check`. A second `claim` adds files (`--replace-claim` drops them).
- Contested design rows (hover timing and movement, backplates, colour space) are "decide per project" with an unfilled value; verifiers and `verify-change` skip unfilled rows and list them apart (D14). AGENTS.md has a first-session "fill the design table" step.
- guard-edit and guard-bash ask before hand edits and shell writes onto registries (deny overnight); guard-bash asks before restoring any folder or registry file in a shared checkout and, overnight, blocks ssh, curl/wget/HTTPie writes and inline uploading code. guard-edit names the path-scoped rules for a newly written file. The registry commit command lists only tool-made files.
- `onboard.mjs` imports its row and counter rules from `registry.mjs`, so onboarding marks exactly the duplicates the kit tools report (it no longer marks pointer, `T-12a` or `T-3 (again)` rows).
- Overnight preflight fails when a settings file turns auto mode off and warns when there is no preview route; the night session builds in a worktree, never the main checkout.
- 798 offline tests (797 pass, 1 skipped without `CLOCKWORK_LIVE=1`), run 2026-09-30.

**Known gaps**: see the acceptance table in `README.md`. Live projects move to 2.0 only through onboarding.
