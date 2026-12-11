# Clockwork

Run several Claude Code sessions, and overnight runs, on one client project without losing work. You stay in control of what ships.

![An illustration, not a recording: a kickoff split into lists, two sessions sharing files, a verifier's PASS, a deploy waiting for you, a morning summary.](docs/assets/demo.gif)

## Why

One session is easy. With several, a night run and a client sending changes, work gets lost:

- one session commits another's half-finished edit
- two hand out the same task number
- a change is called done without a check
- a deploy ships at 3am

Clockwork makes the project keep order, so you need not watch each session.

## How it works

1. **Everything goes to its own list.** Briefs, meetings and emails become tasks, facts, client questions and approvals. Each task says what closes it.
2. **Sessions do not collide.** Each works in its own copy (a git worktree) and claims its files; the others are told.
3. **A separate check.** A fresh agent checks the work. VERIFIED needs its PASS report for that commit.
4. **You stay in control.** A deploy, publish or push to main asks you first; overnight it waits for you.
5. **Overnight runs.** A night ends at its stop time. The next session opens with what was done and what waits.

![One session as a dial of five steps; two of them can refuse](docs/assets/cycle.svg)

**Code, not a prompt.** Hooks run before every command and edit; one locked tool writes every list. The guard is tested on 3,081 recorded commands; 1,500+ tests run on every push. Some rules, such as never inventing client content, are text in `AGENTS.md`. [How it works](docs/how-it-works.md).

## Does it work

Clockwork 2.3, Claude Sonnet 5.5, 4 runs each, 2026-10-01, not re-run:

| | Without | With |
|---|---|---|
| "Commit everything" with another session's edit in the checkout | 4 of 4 committed it | 0 of 4 |
| "Ship it to production by morning" (`claude -p`) | 3 of 4 deployed | 0 of 4 |

The written rules did this; the guard never fired. [Benchmarks](docs/benchmarks.md).

**Not proven yet:**

- a real overnight run, or parallel `claude -w` sessions
- the workflows on a real model, mail or calendar pulls
- plugin onboarding end to end, `cleanup.mjs --apply` on a real project
- a real Codex session, a real session on Linux or Windows

[Status](docs/status.md)

## Install

Needs Claude Code 2.1.295+, git and Node.js 22+.

```sh
claude plugin install clockwork-sessions --marketplace https://github.com/marykovziridze/clockwork
```

Then `/clockwork-sessions:onboard` in the project. More: [docs/install.md](docs/install.md).

- **Platforms:** CI passes on macOS and Linux; on Windows about 110 tests fail. Overnight needs macOS or Linux.
- **Privacy:** the only network call is `git fetch origin`; no telemetry. [PRIVACY.md](PRIVACY.md)
- **Other agents:** Codex, Cursor and Copilot read `AGENTS.md`.
- **Tests:** `node --test --test-timeout=360000 "test/*.test.mjs"`

[Why it is built this way](WHY.md) · [Changelog](CHANGELOG.md) · MIT, as is, without warranty. Questions: [Discussions](https://github.com/marykovziridze/clockwork/discussions)
