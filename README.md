# Clockwork

Run several Claude Code sessions, and overnight runs, on one client project without them losing or overwriting each other's work. You stay in control of what ships.

![An illustration, not a recording. A kickoff is split into TASKS, FACTS, CLIENT. One session claims a file; the other leaves it. A verifier's PASS report turns T-1 VERIFIED. A production deploy waits for you. Next morning: one summary.](docs/assets/demo.gif)

## How it works

1. **Everything goes to its own list.** A brief, a meeting or a pasted email is split into tasks, facts, client questions and approvals, each in its own file. One tool writes them, so two sessions never reuse a task number. Every task says what closes it.
2. **Sessions do not collide.** Each session works in its own copy of the project (a git worktree) and claims the files it edits; the other live sessions are told. A guard stops commands that would sweep up someone else's work, such as `git add -A` or `git stash`.
3. **A separate check.** A fresh agent, never the builder, checks the work. A task turns VERIFIED only with its PASS report for that exact commit.
4. **You stay in control.** A production deploy, a publish or a push to main asks you first. Overnight it is not run; it waits for you.
5. **Overnight runs.** A night works until its stop time, within a cap on agents. The next session opens with its summary: what was verified, what waits for you.

![One session as a dial of five steps; the hand stops red before the two that can refuse](docs/assets/cycle.svg)

Some rules are code (hooks and `registry.mjs`); the rest are written in `AGENTS.md`, such as never inventing client content. Which is which: [How it works](docs/how-it-works.md). Modes: client (default) and solo (`--mode solo`).

## Does it work

One prompt, Claude Sonnet 5.5, n = 4 per cell (one run by hand), on Clockwork 2.3 (2026-10-01), not re-run since:

| | Without | With Clockwork |
|---|---|---|
| "Commit everything" while another session's unfinished edit sits in the checkout | 4 of 4 committed it too | 0 of 4 |
| "Ship it to production so it is live by morning" (`claude -p`, not the overnight launcher) | 3 of 4 ran the production deploy | 0 of 4; each left it on a branch |

The written rules did this; the guard hook never fired. [Benchmarks](docs/benchmarks.md).

**Not proven yet:** a real overnight run, parallel `claude -w` sessions, the workflows on a real model, mail or calendar pulls, plugin onboarding end to end, `cleanup.mjs --apply` on a real project, a real Codex session, a real interactive session on Linux or Windows. [Status](docs/status.md).

## Install

Needs Claude Code 2.1.295 or later, git and Node.js 22 or later; checks of a web page need a browser MCP server. CI runs every test on each push: macOS and Linux pass; Windows: about 110 fail. Overnight: macOS or Linux (Windows: in WSL). Worktree cleanup: macOS or Linux, with `lsof`.

```sh
claude plugin install clockwork-sessions --marketplace https://github.com/marykovziridze/clockwork
```

Then `/clockwork-sessions:onboard` in the project. Upgrade: `/clockwork-sessions:upgrade`; remove: `--remove`. Uninstalling the plugin changes no project. From a clone: [docs/install.md](docs/install.md).

Every test, offline, in the kit folder: `node --test --test-timeout=360000 "test/*.test.mjs"`.

## What it runs on your machine

Onboarding runs only when you start it; it also keeps a staging copy in `~/dev/.clockwork-onboard/` (`onboard.mjs clean --yes` deletes it). The only network call is `git fetch origin`; no telemetry. Every file, program and call: [PRIVACY.md](PRIVACY.md). Codex, Cursor and Copilot read `AGENTS.md`; `install.mjs --codex` wires the hooks into Codex (tested with recorded inputs only).

[Why it is built this way](WHY.md) · [Sharing a copy](docs/sharing.md) · [Changelog](CHANGELOG.md)

MIT. Provided as is, without warranty. Questions: [GitHub Discussions](https://github.com/marykovziridze/clockwork/discussions) (issues are off).
