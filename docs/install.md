# Install and upgrade

Needs Claude Code 2.1.295 or later, for two hook settings (Claude Code CHANGELOG.md, read 2026-11-17): `onFailure` (2.1.295; older versions ignore it, so a guard that cannot start or times out lets the command through) and the exec-form `args` every kit hook uses (2.1.139; older versions drop it and no kit hook runs at all). Overnight runs need 2.1.319 (`permissions.denyInsteadOfPrompting`, settings-reference): the preflight refuses older versions. Also git and Node.js 22 or later (onboarding refuses older; tested on 24.14). The offline tests pass on Linux in CI (GitHub Actions) and on macOS (in CI last on 2026-12-23, and by hand for the later commits of that day: [status.md](status.md)); on Windows 268 of 1,815 fail, so Windows (PowerShell, Git Bash) is not supported yet. Overnight runs need macOS or Linux (Linux: tmux, or a terminal on a desktop session; `systemd-inhibit` keeps the machine awake when it exists, otherwise turn suspend off yourself). On Windows the launcher refuses: run it inside WSL. Clone the kit outside iCloud, for example to `~/dev/clockwork`: git hangs on files iCloud has offloaded.

Closing a task (marking it VERIFIED) needs a fresh verifier. For a web project it drives a browser through an MCP server: the kit's instructions name Chrome DevTools MCP's calls (`new_page`, `emulate`, `evaluate_script`), and another browser server works with its equivalent calls; the verifier and builder agents inherit whatever servers your session has. A project with no web page (`--stack python` or `other`, a CLI or library) needs none: the verifier runs the task's closure command, tests and lint on the commit and writes `VERDICT: PASS · checks · <sha> · <date>`.

Every run of `install.mjs` is a dry run (it prints the plan and writes nothing) until you add `--apply`. Below, `K="<kit folder>/plugin/install.mjs"`: the installable part of the kit (installer, templates, onboarding) is its `plugin/` folder, the same folder the plugin installs.

From a clone (no plugin):

```sh
git clone https://github.com/marykovziridze/clockwork ~/dev/clockwork
node ~/dev/clockwork/plugin/install.mjs ~/dev/my-site --stack nextjs          # the plan
node ~/dev/clockwork/plugin/install.mjs ~/dev/my-site --stack nextjs --apply  # write it
```

| Goal | Command |
|---|---|
| Plugin | `claude plugin install clockwork-sessions --marketplace https://github.com/marykovziridze/clockwork` (Claude Code 2.1.292 or later; in a session: `/plugin install clockwork-sessions --marketplace https://github.com/marykovziridze/clockwork`), then `/clockwork-sessions:onboard` in the project. The plugin adds three skills: that one, `/clockwork-sessions:upgrade` and `/clockwork-sessions:learn`; hooks and rules land in the project it onboards, never in others. Update: `claude plugin update clockwork-sessions@clockwork`, then `/clockwork-sessions:upgrade` in each project: the update changes the plugin, not the hooks and rules already in a project. `/clockwork-sessions:upgrade` in a new empty project is a plain install |
| New project | `node "$K" "<project>" --stack nextjs` (or `wordpress`, `python`, `other`), then the same with `--apply` |
| Upgrade | `node "$K" "<project>" --apply` (plugin: `/clockwork-sessions:upgrade`, which shows this plan and waits for your yes). Unedited kit files are replaced; edited ones are kept as conflicts (`--force-managed` backs up, then replaces). A kit older than the project refuses to apply (`--allow-downgrade` rolls it back on purpose) |
| Remove from a project | `node "$K" "<project>" --remove` lists what goes; add `--yes` to do it. See "Remove Clockwork from a project" below |
| Existing project | "Bring an existing project in" below; `--apply` refuses a project with its own records (decision D15 in WHY.md) |
| Registries in a sub-folder | add `--registry-dir "site/.claude"` and `--site-dir site` |
| No client (solo) | add `--mode solo`: no client registries, decisions in `DECISIONS.md` (decision D17 in WHY.md). Onboarding asks |
| One model for every kit agent | add `--agent-model opus` (or `sonnet`, `haiku`, `fable`); kept in clockwork.json as `agentModel`. Every agent then runs on it: per token fable costs 2x opus, opus 2x sonnet (API list prices). Without it the verifier uses the session's model |
| Env files in every worktree | add `--worktree-env`: `.worktreeinclude` gets `.env` and `.env.local`, kept in clockwork.json as `worktreeEnv`. Off by default: Claude Code copies those files into every worktree it makes, subagent and overnight ones too (D13 in WHY.md). An install from 2.5.0 or earlier has `.env` and `.env.*` there; an upgrade names them and leaves them, so delete the two lines by hand unless you want them |
| Codex hooks too | add `--codex` (macOS and Linux: the hook commands are POSIX shell): writes `.codex/hooks.json` (then trust the project's `.codex/` folder and review the hooks with `/hooks` in Codex). Once the file exists, upgrades keep it current without the flag |
| Remove finished task folders | `node .claude/tools/cleanup.mjs` in the main checkout lists every worktree with its size and why it may or may not go; `--apply` removes the ones that may (you decide; the guard asks an agent first). macOS and Linux, with `lsof` |
| `/clockwork-onboard` in every project | `node "$K" --global-skill --apply` (copies `plugin/onboard/` to `~/.claude/skills/`; backs up a changed one) |

Also `--project "Name"`. `--apply` refuses a synced folder unless you add `--allow-synced`: iCloud Drive, Desktop with iCloud sync and `~/Library/CloudStorage` (OneDrive, Dropbox, Google Drive, Box) on macOS; the OneDrive folders Windows names (`%OneDrive%`, `%OneDriveCommercial%`); and on every system the default sync folders in your home folder (`Dropbox`, `OneDrive - <org>`, `Google Drive`, `iCloudDrive`, `Box`). Not detected: Google Drive mounted as its own drive letter on Windows, or a sync folder you moved elsewhere. Kit tools skip iCloud-offloaded files, because reading one can hang, and say so.

Exit codes: 0 ok, 1 refused or conflicts, 2 crashed. The installer never rewrites a project-owned file; it prints a `FIX` line instead. After an upgrade read those lines: an `AGENTS.md` from an older Clockwork may miss steps the tools now ask for, and a session that follows it can be refused at hand-in. The `FIX` line gives each line as it should read; the doctor repeats it as a warning (`OLDRULES`). An `AGENTS.md` you reworded or renumbered is not recognised: compare it with the kit's own.

**Commit (and push) before any `claude -w` session.** A worktree holds only committed files, from origin's default branch; `--apply` prints the command. A project may keep `.claude/` gitignored (D13): `.worktreeinclude` then copies the kit into each worktree.

**Sandbox and worktree sessions.** `registry.mjs` writes every row to the main copy, also from a `claude -w` session. With Claude Code's sandbox on, a sandboxed command may write only its own folder, the temp folder and added folders (https://code.claude.com/docs/en/sandboxing), so every registry write from a worktree is refused. `registry.mjs` then says so and names the setting: add the main copy's registry folder and `.claude/.state` to `"sandbox": {"filesystem": {"allowWrite": [...]}}` in `.claude/settings.local.json`, or write rows from a session in the main checkout. Not tried in a sandboxed session. The sandbox also refuses `git worktree add` and `remove` in a shell command (Claude Code 2.1.323 and later). `isolate.mjs checkout` works there all the same, tried on a Mac; `cleanup.mjs --apply` must run outside it.

## Bring an existing project in

Run `/clockwork-onboard` in the project. It handles three cases: a project on Clockwork v1, a project with its own documents, and a project with none. A project already on 2.0 or later gets sweep mode (documents only).

All work happens on a staging copy and ends in `ONBOARDING-PLAN.md` with questions. Before it copies anything, onboarding says where the copy goes (`~/dev/.clockwork-onboard/<project>-<time>/`) and how big it is, and waits for your yes. Files that look like secrets by name or folder (env files, keys, password and credential files, `secrets/` folders, database configs and dumps) and the project's git history are not copied; a secret written into an ordinary file, such as a config or a note, is, so read the list `stage` prints. Copies stay until you remove them: `node "<kit folder>/plugin/onboard/onboard.mjs" clean` (plugin: `<plugin folder>/onboard/onboard.mjs`) lists them with their size, with copies made with `--to` and leftover `discover --save` folders, and `clean --yes` removes them. A before/after count of every document line and ID checks that each one is still somewhere, or named in the plan as archived. The real folder changes only after you say "apply it", with a backup.

## What lands in a project

- **Project-owned** (created once, never overwritten): `AGENTS.md`, `CLAUDE.md` (line 1 `@AGENTS.md`), `.claude/clockwork.json`, the registries (TASKS, CLIENT, FACTS, MEETING-LOG, OPEN-ASKS, APPROVAL-QUEUE, DOC-MAP, ROUTING), `.claude/rules/design-system.md`, `.claude/skills/intake/routing.md`.
- **Kit-managed** (replaced on upgrade, listed in `.claude/.clockwork-manifest.json`, which also records the project-owned files the kit created and the lines and permission rules it added, for `--remove`): `.claude/hooks/` (7), `tools/` (6), `agents/` (4), `skills/` (5), `workflows/` (3), `rules/` (registries, engineering, `stack-nextjs` or `stack-wordpress`), `overnight-settings.json`.
- **Merged** (lines only added): `.worktreeinclude`, `.gitignore`, `.gitattributes` (the kit's own files stay LF on Windows checkouts). `.claude/settings.json` and `.codex/hooks.json` (with `--codex`): missing kit hooks are added; a kit hook entry still equal to an earlier kit default (listed in `hook-history.json`) is brought to the current one; an entry you changed is kept and named in a `NOTE` line with what the kit uses. Nothing else in the file is touched.
- **Overnight tools**: an allow-list in `.claude/clockwork.json` `overnight.mcpServers` (default `["chrome-devtools"]`). The night loads only those servers, copied from `~/.claude.json` or `.mcp.json`, with claude.ai connectors off and Claude in Chrome off (`--no-chrome`: it is a built-in server the allow-list does not cover); write tools to keep off go in `overnight.deny`. Needs Claude Code 2.1.319 or later.

## Every command is blocked

What you see: every Bash, Edit and Write call is refused with Claude Code's own text, `PreToolUse:Bash hook error: [node …/guard-bash.mjs]: failed; blocking because onFailure is "block"` (or `timed out` instead of `failed`). The guards are set to block when they cannot run (`onFailure: "block"`), so a guard that never starts stops everything, and the session cannot repair itself. Two causes: `node` is not on the PATH Claude Code was started with (common when it is started from the Dock, Start menu or an editor), or a guard ran past its time limit (git or a file waiting on iCloud).

See why, in a terminal in the project folder (not in Claude Code):

- macOS and Linux: `command -v node`, then `echo '{"tool_name":"Bash","cwd":".","tool_input":{"command":"ls"}}' | node .claude/hooks/guard-bash.mjs; echo "exit $?"`. "command not found" means node is not on the PATH; a long wait means something it reads is slow: run `git status` and see whether that hangs.
- Windows (PowerShell): `Get-Command node`, then `'{"tool_name":"Bash","cwd":".","tool_input":{"command":"ls"}}' | node .claude\hooks\guard-bash.mjs; "exit $LASTEXITCODE"`.

Recover:

1. Node not found: install Node.js (https://nodejs.org) or fix PATH, then quit Claude Code and start it again from a terminal where `node --version` works (macOS: open Terminal, `cd` to the project, run `claude`).
2. Too slow: on macOS, if the project sits in iCloud Drive, make it available offline (Finder: right-click the folder, Keep Downloaded) or move it out of iCloud; then start a new session.
3. To get working before the cause is fixed: open `.claude/settings.json` in a text editor (not in Claude Code, which is blocked) and change `"onFailure": "block"` to `"onFailure": "continue"` on the hook named in the message. That hook's failures then let calls through unchecked. Set it back to `"block"` once `node` runs it; the installer keeps a changed entry as yours and will not change it back. The overnight preflight checks that both guards answer a sample call and refuses the night if not.

## Remove Clockwork from a project

Uninstalling the plugin (`claude plugin uninstall clockwork-sessions`) does not remove Clockwork from any project: onboarding copied the hooks, tools and rules into the project, and they keep running there. To take them out, run in a terminal:

```sh
node "<kit folder>/plugin/install.mjs" "<project>" --remove         # lists what goes, changes nothing
node "<kit folder>/plugin/install.mjs" "<project>" --remove --yes   # does it
```

With the plugin, run `/clockwork-sessions:upgrade --remove` in a session in that project instead: it runs the same command from the plugin's own folder, shows the list and waits for your yes. Do it before you uninstall the plugin; afterwards, the plugin's copy is in `~/.claude/plugins/cache/clockwork/clockwork-sessions/<version>/` until Claude Code deletes it 14 days after the uninstall (https://code.claude.com/docs/en/plugins/loading, read 2026-11-17), and `node "<that folder>/install.mjs" "<project>" --remove` works from there.

What goes: every kit file still as the kit wrote it, `AGENTS.md`, `CLAUDE.md` and the other files the kit created if nobody changed them, the kit's hook entries in `.claude/settings.json` and `.codex/hooks.json`, the permission rules and the `.gitignore` and `.worktreeinclude` lines it added, and the install record (`.claude/.clockwork-manifest.json`). A settings or ignore file left with nothing else in it is deleted.

What stays, and is named: the registries (your records; `--include-data` removes them too), any kit file you changed since install, a kit hook entry you changed (unless its script is deleted: an entry that can only fail would block every edit, so it goes, with a copy in the backup), `.claude/.state/`, `.claude/.clockwork-backups/` and `.claude/reports/`. Every file the removal changes or deletes is copied first to `.clockwork-removed-<time>/` in the project; delete that folder when you are satisfied. The output ends with the `git add` command for the commit. A `.gitignore` line for a folder that stays (such as `.claude/.state/`) stays too, and git ignores the backup folder through `.git/info/exclude`, so `git add -A` picks up neither; delete the folder, then its line. A project installed with Clockwork 2.5.0 or earlier (before the record of created files) keeps `AGENTS.md`, `CLAUDE.md`, `.claude/clockwork.json`, `.claude/rules/design-system.md` and `.claude/skills/intake/routing.md`, each named, to delete by hand; its registries are named and `--include-data` removes them, and the `.env` and `.env.*` lines those versions put in `.worktreeinclude` go with the kit's other lines.
