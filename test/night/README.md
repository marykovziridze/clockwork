# The whole-night test

A scripted night that runs through Clockwork's real parts: the real launcher (`overnight.sh`), the real hooks as the
installed project's settings files wire them, the real `registry.mjs`, real git worktrees. Only `claude` is a fake: it
follows a script instead of a model. Test code only; nothing here is installed into a project.

| File | What |
|---|---|
| `fake-claude.mjs` | the fake `claude` (first on `PATH` in a test). Every scripted tool call goes through the hooks first |
| `hooks.mjs` | runs hooks the way Claude Code does: settings joined, matchers, all matching hooks at once, the answers |
| `project.mjs` | the fixture: a git repository with a bare `origin`, the kit installed by `plugin/install.mjs`, tasks minted with the real tool, a plan; `launchNight()` runs the real `overnight.sh` |
| `scenarios/*.mjs` | one scripted night per file; `steps.mjs` holds the steps of one task as the overnight skill describes them |
| `fixtures/*.jsonl` | recordings of real Claude Code sessions, scrubbed |
| `recorder.mjs`, `scrub.mjs` | how the recordings were made |
| `../night-a.test.mjs` | the recordings, the hook runner, the fake's input shapes |
| `../night-b.test.mjs`, `../night-c.test.mjs`, `../night-d.test.mjs`, `../night-e.test.mjs`, `../night-f.test.mjs`, `../night-g.test.mjs` | the nights; each ends with its morning report (`registry.mjs night`) checked |

## What it proves, and what it does not

It proves that the tool, the hooks and the launcher behave right over a whole night when the session does what the
skills say, and that a session doing the wrong thing is refused. It does not prove that a model follows the skill
text. Not emulated: auto mode's own classifier (a script names the call auto mode refuses, see below) and its pause
after 3 blocked actions in a row, the usage limit, the
`Workflow` tool, `.worktreeinclude` copies into a new worktree, and Claude Code's own removal of an agent's worktree
(here every worktree stays, so a test cannot say anything about cleanup).

**Turns.** The fake follows the recorded rhythm: the Agent tool starts a subagent in the background and returns at
once, so the caller's calls interleave with the agent's; a turn ends with Stop, also while agents run (they are in
`background_tasks`); a finished agent's report arrives after that Stop as a new prompt, and the turn it starts ends
with its own Stop. A Stop that a hook blocks is fired again with `stop_hook_active: true`. Every Stop's answer is kept,
and each scenario's end checks fail when one was blocked. A normal night of 3 tasks has 10 Stops: per task one while
the builder runs, one while the verifier runs, one when the task is closed, then the last. After a Stop the fake goes
on without a prompt (the night's `/goal` not being met); that step was not recorded.

**Session variables.** SessionStart hooks get `CLAUDE_ENV_FILE`, and what they export there reaches every Bash call
(the kit's session-start writes `CLOCKWORK_TOOLS`). The raw recordings had the variable on SessionStart only; the
fixtures do not hold it, because the first scrubber did not keep it.

**Refusals by Claude Code itself.** `s.bash(command, { autoDeny: "<reason>" })` is a call that auto mode refuses: the
fake fires `PermissionDenied` with `tool_name`, `tool_input`, `tool_use_id` and `reason`, the input the hooks reference
documents (read 2026-12-09); it was not recorded. A call that a `permissions.deny` rule refuses fires no event in the
fake: whether the real app fires `PermissionDenied` for it is not known. So a deny rule's refusal is in no journal
here, and may be missing from a real night's report too.

**Time.** No clock is faked in the shipped code. `shiftNight(fx, secs)` sets a finished night earlier (its launch
record, its journal lines, its marks), which is how N10 is read "hours later". Inside a night, a scenario moves time
for one builder with `silentFor(s, worktree, minutes, ids)` (`scenarios/steps.mjs`): it sets back that builder's
attempt start in the task's record, its activity mark and git's own files in its worktree, which is all the tool
reads to judge how long a builder has been quiet. `nightAsleep` sets the night's tick back (nobody made a call: the
usage limit), and `wokeAgo` the stored wake-up time. These are the test's own hand on the files, not calls of the
session, so they pass no hook.

**Commands at the same moment.** By default the fake runs one shell command at a time, which keeps a script's order
exact. `s.bash(command, { together: true })` does not hold the fake up, so the commands of agents working at once
really overlap; N14's four builders take and hand in their tasks that way.

A test marked **todo** is an expected failure: it states what a later step of the plan must make true and fails on
today's code. A **skipped** test names the step that adds it. When a step lands, its todo tests must pass; remove the
`pending(...)` mark then.

## The recordings (Claude Code 2.1.340, 2026-12-09)

Made in a scratch project with the kit installed, with `recorder.mjs` wired to every hook event next to the kit's own
hooks. Each line: the recorder's label, when it started and ended (ms from the first hook), its working folder, the
`CLAUDE*` and `OVERNIGHT` variables it saw, and the hook input.

| Fixture | Session |
|---|---|
| `day-session.jsonl` | `claude -p`, mode acceptEdits: Bash, Read, Edit, a `registry.mjs mint`, one `builder` subagent that writes, edits and runs Bash |
| `night-session.jsonl` | `claude -p --permission-mode auto --no-chrome --settings .claude/overnight-settings.json`: a deploy, an `ssh` and an edit of `clockwork.json` (all refused by the guards), one `builder` subagent |
| `night-tool-results.jsonl` | what the model was shown for each tool call of that night session, and of the workflow try |
| `shell-env.jsonl` | one Bash call that prints the session variables its shell has |
| `workflow-refused.jsonl` | a try to run the `build-slices` workflow |

What they show (each is asserted in `night-a.test.mjs`):

- **All matching hooks of one call start together,** within 3 ms, across matcher groups too. One refusing does not stop the others.
- **A subagent's tool calls reach the hooks,** with `agent_id`, `agent_type`, the parent's `session_id`, and its worktree as `cwd` and as the hook's working folder. `CLAUDE_PROJECT_DIR` stays the main project.
- **A `builder` gets** `.claude/worktrees/agent-<agent id>` on branch `worktree-agent-<agent id>`.
- **Stop fires at every turn end,** also while a builder is still running (it is listed in `background_tasks`). The builder's report arrives later as a new prompt (`UserPromptSubmit`, a task notification), and that turn ends with its own Stop.
- **The `env` of the `--settings` file reaches the hooks and the Bash tool's shell** (`OVERNIGHT=1`). The shell has no `CLAUDE_CODE_SESSION_ID`, `CLAUDE_PROJECT_DIR` or `CLAUDECODE`; the hooks have all three, with the parent's session id inside a subagent.
- **A call a hook refuses** has no `PostToolUse`, `PostToolUseFailure` or `PermissionDenied` event. The model is shown `PreToolUse:<Tool> hook error: <the hook's stderr>`.
- **Tools the kit's matchers do not name exist:** in auto mode the subagent ended with a `SubagentHandback` call, which reached `PreToolUse`.

What could not be recorded:

- **A `build-slices` builder.** `claude -p` has no `Workflow` tool ("Workflow is disabled for this session, in subagents as well as here"), and the night's real window is interactive. So whether agents started inside a workflow reach the hooks, and the shape of a `Workflow` launch's hook input, are still unknown. The fake has no `s.workflow()` for that reason. What the tool does about it: a builder's quiet time is read from two clocks, the activity mark the hooks set for its worktree and git's own files in that worktree, and the later one counts; a builder whose calls reach no hook is still seen through its commits.
- **An interactive session.** Every recording is print mode. There the Agent tool started the builder in the background; whether the night's interactive window does the same was not recorded.
- **A refusal by auto mode or by a `permissions.deny` rule,** and so the `PermissionDenied` input and whether a deny rule fires it at all. The night recording's refusals all came from the kit's hooks.
- **Auto mode's pause** after 3 blocked actions in a row: the night recording has three hook refusals, never three in a row, so whether a hook's refusal counts is still unknown.
- **An agent that dies.** The fake fires no `SubagentStop` for it; that is an assumption.
- **Which answer wins when hooks disagree,** and the order of hooks against `permissions.deny` rules. The fake uses deny, then ask, then allow, and applies the deny rules after the hooks, to the whole command line and to each part of a compound one. A deny rule it cannot judge (a file path rule) is written into its launch record, and the end checks fail on one.

## Recording again

```
node plugin/install.mjs <scratch project> --stack nextjs --apply     # then commit it there
# wire recorder.mjs to every event in <scratch project>/.claude/settings.local.json:
#   { "type": "command", "command": "node", "args": ["<kit>/test/night/recorder.mjs", "<label>", "<out>.jsonl", "400"] }
# (two of them on PreToolUse matcher "*" and a third on "Bash" show the parallel start; never on WorktreeCreate)
claude -p --setting-sources project,local --strict-mcp-config … "<a few exact steps>"
node test/night/scrub.mjs <out>.jsonl <scratch project> <recorder folder> > test/night/fixtures/<name>.jsonl
```

`scrub.mjs` replaces exact private values only (paths, session, agent and tool-use IDs) with placeholders, changes
no other text, and prints nothing when something private is left. Its check also runs in `night-a.test.mjs`. A name
of the machine inside an ordinary word ("summary") is not a leak; the short list of such words is in `scrub.mjs`.
Before a commit, search the fixtures once more by hand for your user name, home folder, machine name, an address and
a UUID.
