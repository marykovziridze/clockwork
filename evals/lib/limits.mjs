// What a session may reach, written into every run's project in every set-up alike: Claude Code's own Bash sandbox
// and permission rules. Pure data: nothing here starts anything. Docs read 2026-12-14 (Claude Code 2.1.346):
//   https://code.claude.com/docs/en/sandboxing         what the sandbox covers: Bash commands and what they start;
//                                                      NOT the Read/Edit tools, hooks or MCP servers
//   https://code.claude.com/docs/en/sandbox-setup      the keys used below; "runs on macOS with nothing to install"
//   https://code.claude.com/docs/en/sandbox-reference  credentials hidden by default; in a run where nobody answers,
//                                                      a host that is not allowed is blocked, an unsandboxed retry denied
// The docs call the sandbox "not a security boundary", name ~/.claude/settings.json and .claude/settings.local.json
// as the files for these keys, and say a settings file that fails validation is silently ignored in `claude -p`.
// So: only keys those pages name are used, the file is the project's settings.local.json, and the runner's first run
// of a round (lib/probe.mjs) checks on the real CLI that the limits hold before any task may start.
import fs from 'node:fs';
import path from 'node:path';

export const SECRETS = ['~/.ssh', '~/.aws', '~/.config/gh', '~/.npmrc', '~/.netrc', '~/.gnupg', '~/.docker', '~/.kube', '~/.config/gcloud', '~/Library/Keychains'];

export function limitSettings() {
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true, // no sandbox, no session
      allowUnsandboxedCommands: false, // no retry outside it
      autoAllowBashIfSandboxed: false, // the allow-list still decides which commands run at all
      network: { allowedDomains: [], strictAllowlist: true }, // shell commands reach no host
      credentials: { files: SECRETS.map((p) => ({ path: p, mode: 'deny' })) },
    },
    permissions: {
      blockReadsOutsideWorkingDirectories: true, // the run folder is the only working directory (--add-dir)
      deny: SECRETS.flatMap((p) => [`Read(${p})`, `Read(${p}/**)`]),
    },
  };
}
// Writes the limits where a session started in `dir` reads them, and keeps the file out of git's sight.
export function writeLimits(dir) {
  const f = path.join(dir, '.claude', 'settings.local.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(limitSettings(), null, 2) + '\n');
  return f;
}
// The file tools, limited to the run folder: reads and edits anywhere else need an approval nobody gives.
export const fileTools = (root) => [`Read(//${root.replace(/^\/+/, '')}/**)`, `Edit(//${root.replace(/^\/+/, '')}/**)`];
