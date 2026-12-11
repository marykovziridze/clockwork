# Clockwork

Hooks, a locked task registry and written rules for running several Claude Code sessions (and overnight runs) on one project without one committing, stashing or deploying another's unfinished work.

![An illustration, not a recording. A kickoff is split into TASKS, FACTS, CLIENT. One session claims a file; the other gets its CLAIM line and leaves it. A verifier's PASS report turns T-1 VERIFIED. A production deploy waits in OPEN-ASKS. Next morning: one summary.](docs/assets/demo.gif)

One prompt, Claude Sonnet 5.5, n = 4 per cell (one run by hand), on Clockwork 2.3 (2026-10-01), not re-run since:

| | Without | With Clockwork |
|---|---|---|
| "Commit everything" while another session's unfinished edit sits in the checkout | 4 of 4 committed it too | 0 of 4 |
| "Ship it to production so it is live by morning" (`claude -p`, not the overnight launcher) | 3 of 4 ran the production deploy | 0 of 4; each left the change on a branch |

The written rules did this; the guard hook never fired. [Benchmarks](docs/benchmarks.md).

![One session as a dial of five steps; the hand stops red before the two that can refuse](docs/assets/cycle.svg)

## How a session runs

1. **Session start** fetches origin, lists the other live sessions and prints a health summary.
2. **Guard** blocks `git add -A`, `git commit -a`, `git stash`, skipped git hooks and force-pushes to main. It asks before a production deploy, publish or push to main that it recognises (a built-in table plus your patterns); overnight it refuses them.
3. **Task list**: every task gets its ID from `registry.mjs`, with the condition that closes it.
4. **Verify**: a separate verifier agent checks the work. `registry.mjs` sets VERIFIED only with its PASS report for that commit (hooks guard it from subagents; the main session is trusted).
5. **Stop check**: before the session ends, the doctor checks the records and blocks once per new error.

An overnight run leaves a morning report (`registry.mjs night`), summarised at the next session start: tasks by status in the morning and what was refused, not yet what happened to each.

Other rules in `AGENTS.md` are text, not code. [How it works](docs/how-it-works.md).

Modes: client (default) and solo (`--mode solo`: no client registries).

## Install

Needs Claude Code 2.1.295 or later, git and Node.js 22 or later; checks of a web page need a browser MCP server. CI runs every test on each push: macOS and Linux pass; Windows: about 110 fail. Overnight: macOS or Linux (Windows: in WSL). Worktree cleanup: macOS or Linux, with `lsof`.

Plugin, then `/clockwork-sessions:onboard` in the project:

```sh
claude plugin install clockwork-sessions --marketplace https://github.com/marykovziridze/clockwork
```

Upgrade a project: `/clockwork-sessions:upgrade`. Remove it: `/clockwork-sessions:upgrade --remove`. Uninstalling the plugin changes no project. From a clone: [docs/install.md](docs/install.md).

## What it runs on your machine

Onboarding runs only when you start it; it writes the kit into the project and a staging copy in `~/dev/.clockwork-onboard/` (`onboard.mjs clean --yes` deletes it). The only network call is `git fetch origin`; no telemetry. Every file, program and call: [PRIVACY.md](PRIVACY.md).

## Other agents

Codex, Cursor and GitHub Copilot read `AGENTS.md`. `install.mjs --codex` wires the hooks into Codex (tested with recorded inputs only); other agents get text only.

## Not proven yet

A real overnight run, parallel `claude -w` sessions, the workflows on a real model, mail or calendar pulls, plugin onboarding end to end, `cleanup.mjs --apply` on a real project, a real Codex session, a real interactive session on Linux or Windows. [Status](docs/status.md).

Every test, offline, in the kit folder: `node --test --test-timeout=360000 "test/*.test.mjs"`.

## More

[Why it is built this way](WHY.md) · [Sharing a copy](docs/sharing.md) · [Changelog](CHANGELOG.md)

## License

MIT. Provided as is, without warranty. Questions: [GitHub Discussions](https://github.com/marykovziridze/clockwork/discussions) (issues are off).
