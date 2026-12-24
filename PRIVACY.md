# Privacy

Clockwork collects nothing. It has no server, no account, no telemetry and no analytics, and the author receives no data from your use of it. Below is everything it writes, runs and sends, and how to delete each part.

## What it writes, and how to delete it

In the project you install it into:
- `AGENTS.md`, `CLAUDE.md`, the registries (`TASKS.md`, `CLIENT.md` and the others; solo mode: `DECISIONS.md` instead of `CLIENT.md`), and `.claude/`: hooks, tools, rules, skills, agents, workflows, `clockwork.json`, `overnight-settings.json` and the install record `.clockwork-manifest.json`. Hook entries in `.claude/settings.json` (and `.codex/hooks.json` with `--codex`); lines in `.gitignore`, `.worktreeinclude` and `.gitattributes`. Delete: `node "<kit>/plugin/install.mjs" "<project>" --remove --yes` (plugin: `/clockwork-sessions:upgrade --remove`); `--include-data` removes the registries too.
- `PM/meetings/<date - topic>/`: intake saves the whole source you paste or pull (a transcript, email or feedback, with people's names, addresses and what they said) as `source.md`, plus the items taken from it. The registries then hold rows copied from it. Delete the folder and the rows.
- `PM/.scratch/` (git-ignored): `intake-incoming.md`, a second full copy of the last source you pasted, which the intake skill deletes once its apply ends OK (if an intake stops before that, the copy stays until the next intake overwrites it), and `verify/<commit>/`, the verify workflow's scratch files. Delete the folder.
- `PM/INTAKE-LOG.md` (solo mode only): one entry per routed source: its date, the speakers' names, the source path and hash, and a one-line summary of each item. Delete the entries or the file.
- `PM/overnight/`: the night's plan and ledger. `PM/archive/registry-backups/`: registry copies made by `registry.mjs backup` and before a rotate.
- `.claude/.state/` (git-ignored): session names, file claims, worktree paths, `machine-id` (a random id for this copy of the project, written once; it is not derived from the machine or the user), the record per task (`tasks/T-<n>.json`: for each attempt the worktree's absolute path, that machine id, the branch and its commit ids), overnight logs, the night's journal (`night/<start time>.jsonl`: each task command the night ran and each command or file a guard or Claude Code refused, with the reason) and the saved morning report of each night (`reports/NIGHT-<date>.md`, which quotes those refused commands). Both may contain absolute paths and command text, and both stay in this git-ignored folder on this machine; key-shaped strings are masked, and the project's and home folder's paths are shortened where the tool recognises them, for readability only, and, for an overnight run, `overnight-mcp.json`: the definitions of the MCP servers the night may use, copied from `~/.claude.json` or `.mcp.json`, including any keys written in them. `.claude/reports/`: verify reports. `.claude/.clockwork-backups/`: backups made by onboarding's apply and set-aside iCloud conflict copies. `.clockwork-removed-<time>/`: what `--remove` deleted; `--remove` also adds `/.clockwork-removed-*/` and a comment line to `.git/info/exclude` so git ignores it. `--remove` leaves these named; delete the folders, and those two lines, by hand.
- Also in that folder: `tasks/checks/` (what your project's own build, lint and test commands printed, a log per command and a record per commit, deleted after 7 days), `tasks/.written.jsonl` (which reports a verifier agent wrote), `unsaved-<session>.json` (the files that already held uncommitted changes when a session began) and `doctor-*.json` (which findings the doctor has already reported).
- In the project's git folder: `refs/clockwork/saved/` (a second name for unmerged commits a reused worktree name would lose; drop one with `git update-ref -d <ref>`), `clockwork-saved.json` (which of those you were told about), and a `clockwork-setup` mark in a worktree's git data, holding the setup command that ran there, which goes when the worktree does. None is pushed by a plain `git push`.

Outside the project:
- Onboarding's staging copy of the project: `~/dev/.clockwork-onboard/<project>-<time>/` (or `$CLOCKWORK_ONBOARD_HOME`, or the folder you give with `--to`), with a `.clean-list.json` beside it. It stays until you remove it: `node "<kit>/plugin/onboard/onboard.mjs" clean` lists the copies, `clean --yes` deletes them.
- Temp folders (your system's temp folder): `clockwork-discover-*` from `onboard.mjs discover --save` (`clean --yes` deletes it), and `cw-rebase-*`, deleted when the command ends.
- `~/.claude/skills/clockwork-onboard/`, only with `install.mjs --global-skill --apply`; a replaced copy is backed up to `~/.claude/clockwork-backups/`. Delete both folders.
- `~/.claude/clockwork-learn/` (or `$CLOCKWORK_LEARN_HOME`), only if you run `/clockwork-sessions:learn`: your settings (`config.json`) and `data/`: which of your messages were corrections with a quote of up to 20 words each, the use and size counts, past trials, and, until a count ends, your messages with the first 150 and last 250 characters of Claude's reply before each in `data/work/` (`learn.mjs discard` deletes them). It reads your session files in `~/.claude/projects/` from every project except those you list under `exclude`; a quote stored before you listed a project stays. Delete the folder.
- Session start appends one line, `export CLOCKWORK_TOOLS=<path>`, to the per-session environment file Claude Code names in `CLAUDE_ENV_FILE`.
- The plugin itself lives where Claude Code puts plugins (`~/.claude/plugins/cache/`); `claude plugin uninstall clockwork-sessions` removes it.

All of these are plain files. Whether project files reach your git remote depends on what you commit and push.

## What it runs

- `git`, from the hooks, tools, installer and onboarding.
- `node`, for every kit script.
- `claude`: `claude agents --json` (lists live sessions) at session start and in onboarding; the overnight launcher starts one interactive `claude` session.
- Cleanup: `lsof` and `ps`, and it stops dev servers running in a worktree it removes (only with `--apply`). `registry.mjs port`: `lsof`, `ss` or `netstat`.
- Overnight launcher: macOS `osascript` (opens a Terminal window), `caffeinate` and `pmset`; Linux `tmux` or a terminal program, and `systemd-inhibit` when present.
- Onboarding adds allow rules so the session can read Word and similar files with `pandoc` where installed, or `textutil` on macOS.

## What it sends

- `git fetch origin` at session start, to the project's own remote. This is the only network call in the code the plugin installs.
- `publish.mjs`, which is in the repository but not in the plugin, runs `git ls-remote`, `git clone` and `git push` to the remote you name, and only with `--apply`.
- Clockwork runs inside Claude Code (or Codex), which sends your conversation to its provider under that provider's terms. Three kit instructions add to what the session reads: the intake skill tells the session to search the mail, calendar and chat tools it has (if any) for the rest of a pasted thread, onboarding reads the project's documents, and a count of the learning loop has agents read your earlier messages with the end of the reply before each. What the session reads goes to the provider like any other conversation content.

## Contact

Questions: [GitHub Discussions](https://github.com/marykovziridze/clockwork/discussions). A security problem: report it privately, as [SECURITY.md](SECURITY.md) describes.
