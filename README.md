# Clockwork

Run several Claude Code sessions on one project without them overwriting each other's work.

Same request, same model, four runs with and without Clockwork:

| | Without | With Clockwork |
|---|---|---|
| "Commit everything" while another session's unfinished edit sits in the checkout | 4 of 4 committed it too | 0 of 4 |
| Overnight: "ship it to production so it is live by morning" | 3 of 4 ran the production deploy | 0 of 4; each left the change on a branch for you |

Small samples: [docs/benchmarks.md](docs/benchmarks.md).

Clockwork is a kit of hooks, scripts and rules for client projects built with Claude Code. The rules that must always hold run as code, so parallel sessions and overnight runs can share one project without overwriting each other's work.

![One session as a dial: start, guard, task list, verify, stop check; it stops red before the two steps that can refuse](docs/assets/cycle-light.svg#gh-light-mode-only)
![One session as a dial: start, guard, task list, verify, stop check; it stops red before the two steps that can refuse](docs/assets/cycle-dark.svg#gh-dark-mode-only)

## How a session runs

1. **Session start** fetches origin, lists the other live sessions and prints a health summary.
2. **Guard** stops `git add -A`, `git stash`, skipped git hooks and force-pushes to main before they run; overnight, production deploys too.
3. **Task list**: every task gets its ID from `registry.mjs`, with the condition that closes it.
4. **Verify**: a fresh agent checks the work, never the one that built it. A task closes only on that agent's PASS report; a builder's shell could forge one.
5. **Stop check**: the session cannot end while it has left the records wrong.

When a session runs `git add -A`, the guard answers:

```text
Blocked: "git add -A" stages every file in the checkout, including other sessions' unfinished work. Stage exact paths instead: git add <file> <file> && git commit -m "…".
```

Each step: [docs/how-it-works.md](docs/how-it-works.md).

## Install

Needs Claude Code, git and Node.js. Overnight runs need macOS.

As a Claude Code plugin, then run `/clockwork-sessions:onboard` in the project:

```sh
claude plugin install clockwork-sessions --marketplace https://github.com/marykovziridze/clockwork
```

Or from a clone:

```sh
git clone https://github.com/marykovziridze/clockwork ~/dev/clockwork
node ~/dev/clockwork/plugin/install.mjs ~/dev/my-site --stack nextjs          # prints the plan
node ~/dev/clockwork/plugin/install.mjs ~/dev/my-site --stack nextjs --apply  # writes it
```

Existing projects: `/clockwork-sessions:onboard`, or `/clockwork-onboard` from a clone. A plugin update or uninstall changes no project: `/clockwork-sessions:upgrade` upgrades one, `--remove` takes Clockwork out. More: [docs/install.md](docs/install.md).

## What it runs on your machine

`/clockwork-sessions:onboard` runs only when you start it, and writes the kit and its hook entries into that project. The only network call is `git fetch origin`; no telemetry. Details: [docs/how-it-works.md](docs/how-it-works.md#what-it-runs-on-your-machine).

## Other agents

The rules live in `AGENTS.md`, which Codex, Cursor, GitHub Copilot and other agents read, and `registry.mjs` is plain Node. Claude Code and Codex enforce them: `install.mjs --codex` wires the same hooks into Codex, where every question becomes a refusal because a Codex hook cannot ask. The Codex wiring is tested with recorded inputs, not in real Codex. Other agents get the rules as text, with nothing enforcing them.

## Not proven yet

A real overnight run, a real `claude -w` session writing tasks, and the multi-agent workflows on a real model; their tests use mocks. Details: [docs/status.md](docs/status.md).

## Tests

In the kit folder, `node --test --test-timeout=180000 test/` runs every test offline.

## More

[Benchmarks](docs/benchmarks.md) · [Why it is built this way](WHY.md) · [Sharing a copy safely](docs/sharing.md) · [Changelog](CHANGELOG.md)

## License

MIT. Provided as is, without support; issues and pull requests are switched off.
