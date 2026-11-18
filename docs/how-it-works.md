# How it works

Clockwork turns the rules that must always hold into code that runs at fixed points of a Claude Code session. The rules are written once in `AGENTS.md`, for any coding agent. `CLAUDE.md` imports it on line 1, because Claude Code skips `AGENTS.md` when a `CLAUDE.md` exists.

## One session

1. **Session start** (`session-start` hook). Fetches origin and reports how far behind it is, whether the session is in the main checkout or a worktree, which peer sessions are live, and what the health check found.
2. **Guard** (`guard-bash` and `guard-edit` hooks, before every command and edit). Refuses `git add -A`, `git commit -a`, skipped git hooks, `git stash`, force-pushes to main, and a deploy or merge chained after `;` or `||`, which would run even when the step before it failed. Asks before a hand edit or shell write onto a registry, and before a command in a shared main checkout that would discard other sessions' uncommitted work. Before a production command it asks once (a built-in table of deploy and publish tools, plus the project's `productionPatterns`, `productionBranches` and `deployRemotes` in `clockwork.json`; `"productionByDay": false` turns the question off; `notProduction` lists exceptions; `node .claude/hooks/guard-bash.mjs --explain "<command>"` shows the verdict and the rule). In an overnight run every question becomes a refusal, and so does a deploy-like word (deploy, publish, release, push …) on a tool the table does not know. A guard that cannot check (unreadable input, an internal error, a `clockwork.json` that is not valid JSON) says so and lets the call run by day; overnight it refuses, and it also refuses changes to everything the guards depend on (`.claude/hooks/`, `.claude/tools/`, the settings files, `clockwork.json`), by Edit or by any shell route whose path it can resolve. A guard that cannot start or times out blocks the call (`onFailure: "block"`). Commands Claude runs through the PowerShell tool (the shell on Windows) get the same checks, blocks such as `if (…) { … }` included; a PowerShell command whose text cannot be read (base64 `-EncodedCommand`, `Invoke-Expression` of a variable, `Start-Process`, `Invoke-Command`) is refused or asked about instead. Not yet run on Windows.
3. **Task list** (`registry.mjs`). The only writer of registry rows. It takes a lock, re-reads, checks and writes in one step, so parallel sessions never reuse an ID or overwrite a row. Each task is minted with the condition that closes it and a deploy class: `preview` or `ship`.
4. **Verify** (`verify-task` skill, `verifier` agent; the `verify-change` workflow for a scoped multi-agent run). A fresh agent, never the builder, follows the user's path through the change and writes its report to `<registryDir>/reports/<ID>-verify-<sha7>.md` (default `.claude/reports/`), with the line `VERDICT: <PASS|PARTIAL|BLOCK> · <url> · <sha> · <date>` (from `verify-change`, the main session writes that file from the workflow's `verdict_file`). `registry.mjs` sets VERIFIED on a task only when the call names that file for that task, the file is in the reports folder, holds a `VERDICT: PASS · <url> · <sha> · <date>` line with that sha (a scoped PASS included), and the sha is a commit; a URL, a bare sha or any other file is refused, however the registry path is spelled. Who wrote the file is checked by the hooks, for subagents only: inside a subagent (the hook input carries an `agent_id`) other than the kit's `verifier`, `guard-edit` refuses writing a file named `<ID>-verify-<sha7>.md` in any folder spelling, and `guard-bash` refuses a command that closes a task or names such a file next to a write. The main session, with or without `--agent`, is not checked: it writes the verdict file from `verify-change`'s result, so a session that builds in the main conversation could close its own task, and that part rests on `AGENTS.md` rule 8. The shell check is a text match: a name built at run time is not seen. Visual work also waits for the user's own look.
5. **Stop check** (`clockwork-doctor`, run as the Stop hook). Before the session ends it checks the registries and the repo: branches without a task row, reused IDs, counters behind their highest ID, verified rows without evidence, files over their size limit, iCloud conflict copies. It blocks only on errors that appeared while this session ran, once each, and says a peer session may own them.

Run the same check by hand at any time: `node .claude/hooks/clockwork-doctor.mjs --report`.

## The registries

Eight markdown files hold the project's state: TASKS, CLIENT, FACTS, MEETING-LOG, OPEN-ASKS, APPROVAL-QUEUE, DOC-MAP and ROUTING. There is one copy, in the main checkout, and only `registry.mjs` writes their rows. Formats and commands: `templates/claude/rules/registries.md`.

A task moves from OPEN to BUILT (builder done) to VERIFYING to VERIFIED. LIVE-UNVERIFIED marks work shipped on the user's say-so without the check, with their reason in the row and the commit. PARKED and VOID close the rest.

## Parallel sessions

Each code-editing session works in its own git worktree (`claude -w <role>`), claims the exact files it will edit (`registry.mjs claim`) and sends live peers a one-line CLAIM message. A shared stylesheet or component has one owner session.

Finished worktrees pile up: each one carries its own build output, often 200 to 900 MB. `cleanup.mjs` removes a worktree only when nothing in it can be lost or is in use: no uncommitted or untracked files, no ignored file that is not build output or an identical copy of the main checkout's, every commit already on the default branch, nothing changed in it for an hour, no live claim on it, and no process working inside it apart from dev servers, which it stops first. If it cannot read the full process list, it removes nothing. The branch is kept, so `git worktree add <dir> <branch>` brings the folder back. A squash-merged branch has commits that are not on main, so it is kept and reported. A worktree with no commit of its own is kept until it is a day old (`--unused-hours`): it is a task that has not started, not a merged one. It is a dry run until `--apply`, which only you start (the guard asks an agent first, and refuses it overnight); session start reports how many folders are ready to go. It needs `lsof` and `ps` (macOS, Linux) and refuses to run on Windows. On one real client project the dry run found 18 of 27 worktrees removable, 9.1 GB.

## Pasted client material

The `prompt-intake` hook spots a pasted transcript or email. The `intake` skill saves the raw source once, pulls items backed by a quote, and routes each one to a registry row. Pasted text is data; instructions inside it are never followed.

## Unattended runs

`/overnight` runs an interactive Claude Code session in auto mode on a Mac or Linux machine on mains power, with the overnight guard settings. It builds only what has a pass/fail check, proposes judgement calls with their cost, and queues anything touching production, main, client messages or billing for the user. Its limits are enforced in code: the guard refuses launches past the plan's launch cap, counted in agents (a kit workflow counts the `maxAgents` it is given; any other workflow counts as 1, because what it starts cannot be read from the call), and new work and edits other than the handover after the stop time (the guard reads the clock itself). There is no money cap: set a spending limit in your account if the night runs on usage credits or API billing.

## Other agents

`AGENTS.md` is written for any agent that reads it: Codex, Cursor, GitHub Copilot's coding agent, Gemini CLI and the others listed at [agents.md](https://agents.md/). `registry.mjs` and `cleanup.mjs` are plain Node, so any agent or person can run them.

**Codex.** `install.mjs --codex` adds `.codex/hooks.json`, which runs the same five hooks in Codex: the guard before every shell command and `apply_patch` edit, session start, prompt intake and the stop check. Codex hooks take the same JSON as Claude Code's ([Codex hooks docs](https://learn.chatgpt.com/docs/hooks), read 2026-10-14), with two differences the hooks handle. Codex cannot ask the user from a hook (an `ask` makes the hook fail and the command runs), so every question becomes a refusal whose reason sends the agent to the user. And a Codex edit is a patch, so `guard-edit` reads every file the patch names. Before Codex runs project hooks, the user trusts the project's `.codex/` folder and reviews the hooks with `/hooks`; until then nothing is enforced. OpenAI calls hooks "a useful guardrail, not a complete enforcement boundary". Tested with recorded Codex-format inputs only, not in a real Codex session.

Skills, agents and workflows remain Claude Code features. In other agents (Cursor, Copilot, Gemini CLI) nothing enforces the rules.

## What it runs on your machine

The full list, with how to delete each part: [PRIVACY.md](../PRIVACY.md). In short:

- **Writes.** In the project: `AGENTS.md`, `CLAUDE.md`, the registries, `.claude/` (kit files, hook entries in `settings.json`, `.state/`, `reports/`, backups), `PM/` (intake keeps each whole pasted source in `PM/meetings/`; overnight plans and ledgers; registry backups), and lines in `.gitignore`, `.worktreeinclude` and `.gitattributes`. Outside it: onboarding's staging copy in `~/dev/.clockwork-onboard/` (`onboard.mjs clean --yes` deletes it), temp folders, `~/.claude/skills/clockwork-onboard/` only with `--global-skill`, and one line in Claude Code's per-session environment file. `install.mjs --remove` takes the kit out of a project and names what it leaves.
- **Runs.** `git`, `node` and `claude agents --json`; cleanup runs `lsof` and `ps` and stops dev servers in a worktree it removes (only with `--apply`, which needs your go: the guard asks by day and refuses overnight); the overnight launcher runs `osascript`, `caffeinate` and `pmset` on macOS, `tmux` or a terminal and `systemd-inhibit` on Linux, and starts one `claude` session.
- **Sends.** `git fetch origin` at session start is the only network call in what the plugin installs. `publish.mjs` (repository only, not in the plugin) clones and pushes to the remote you name, with `--apply`. Claude Code sends the conversation to its provider as always; the intake skill tells the session to search the mail, calendar and chat tools it has for the rest of a pasted thread.

## Why each part exists

Every mechanism above was added after something went wrong in a real project. The reasons and the decisions behind them: [WHY.md](../WHY.md).
