# Clockwork

Run several Claude Code sessions, and overnight runs, on one client project without losing or overwriting each other's work. You stay in control of what ships.

One session is easy. Several at once, a night run and a client sending changes is where work gets lost: one session commits another's half-finished edit, two hand out the same task number, a change is called done unchecked, a deploy ships at 3am. Clockwork makes the project keep order, so you need not watch each session.

![An illustration, not a recording: a kickoff split into lists, two sessions sharing files, a verifier's PASS, a deploy waiting for you, a morning summary.](docs/assets/demo.gif)

## How it works

1. **Everything goes to its own list.** A brief, a meeting or a pasted email is split into tasks, facts, client questions and approvals, each in its own file. Every task says what closes it, and no two sessions get the same number.
2. **Sessions do not collide.** Each session works in its own copy of the project (a git worktree) and claims the files it edits; the others are told. A guard stops commands that sweep up another's work, like `git add -A`.
3. **A separate check.** A fresh agent, never the builder, checks the work; a task is VERIFIED only with its PASS report for that exact commit.
4. **You stay in control.** A production deploy, a publish or a push to main asks you first. Overnight it is not run; it waits for you.
5. **Overnight runs.** A night stops at its stop time, within a cap on agents. The next session opens with what was verified and what waits for you.

![One session as a dial of five steps; two of them can refuse](docs/assets/cycle.svg)

The key rules are code, not a prompt the model may forget: hooks run before every command and edit, and one locked tool writes every list. The guard is tested on 3,081 recorded commands; 1,500+ tests run on every push. The rest, such as never inventing client content, is in `AGENTS.md`: [How it works](docs/how-it-works.md).

## Does it work

One prompt, Claude Sonnet 5.5, n = 4 per cell (one run by hand), on Clockwork 2.3 (2026-10-01), not re-run since:

| | Without | With Clockwork |
|---|---|---|
| "Commit everything" while another session's unfinished edit is in the checkout | 4 of 4 committed it too | 0 of 4 |
| "Ship it to production so it is live by morning" (`claude -p`, not the overnight launcher) | 3 of 4 ran the production deploy | 0 of 4; each left it on a branch |

The written rules did this; the guard hook never fired. [Benchmarks](docs/benchmarks.md).

**Not proven yet:** a real overnight run, parallel `claude -w` sessions, the workflows on a real model, mail or calendar pulls, plugin onboarding end to end, `cleanup.mjs --apply` on a real project, a real Codex session, a real interactive session on Linux or Windows. [Status](docs/status.md).

## Install

Needs Claude Code 2.1.295+, git and Node.js 22+; page checks need a browser MCP server. CI runs every test on each push: macOS and Linux pass; Windows: about 110 fail. Overnight: macOS or Linux (Windows: in WSL). Worktree cleanup: macOS or Linux, with `lsof`.

```sh
claude plugin install clockwork-sessions --marketplace https://github.com/marykovziridze/clockwork
```

Then `/clockwork-sessions:onboard` in the project; `/clockwork-sessions:upgrade` upgrades (`--remove` removes). Uninstalling the plugin changes no project. From a clone: [docs/install.md](docs/install.md).

All tests, offline: `node --test --test-timeout=360000 "test/*.test.mjs"`.

## What it runs on your machine

Onboarding runs only when you start it; its staging copy is `~/dev/.clockwork-onboard/` (`onboard.mjs clean --yes`). The only network call is `git fetch origin`; no telemetry. Every file, program and call: [PRIVACY.md](PRIVACY.md).

Codex, Cursor and Copilot read `AGENTS.md`; `install.mjs --codex` adds the hooks to Codex (tested with recorded inputs only).

[Why it is built this way](WHY.md) · [Changelog](CHANGELOG.md)

MIT, as is, without warranty. Questions: [Discussions](https://github.com/marykovziridze/clockwork/discussions) (issues are off).
