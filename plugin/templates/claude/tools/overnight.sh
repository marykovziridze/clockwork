#!/usr/bin/env bash
# Clockwork overnight launcher (macOS and Linux; Windows: inside WSL only). Managed by Clockwork: do not edit in a project.
#
# Opens ONE interactive `claude` session in auto mode (macOS: a Terminal.app window; Linux: a tmux session, or a
# terminal window when tmux is missing and a display is there), keeps the machine awake (macOS: caffeinate on AC power;
# Linux: systemd-inhibit when it exists, else nothing and the preflight says so), and writes a heartbeat log. It never uses bypassPermissions and never
# uses `claude -p`/--bg: auto-continue after a usage-limit reset exists only in interactive
# claude.ai sessions (https://code.claude.com/docs/en/interactive-mode#wait-for-a-usage-limit-to-reset).
#
# Usage: overnight.sh --project <dir> --plan <file> [--until HH:MM] [--name <n>] [--dry-run] [--allow-battery] [--allow-servers a,b]
# Exit: 0 = ok (dry-run: all preflight passed / launched), 1 = preflight or launch failed, 2 = usage/crash.
# Env (tests): CLOCKWORK_OSASCRIPT (default osascript), CLOCKWORK_UNAME (default `uname -s`), CLOCKWORK_TERMINAL (Linux:
#              a program that opens the window, given the command), CLOCKWORK_POWER_SUPPLY (/sys/class/power_supply),
#              CLOCKWORK_HEARTBEAT_SECS (300),
#              CLOCKWORK_TICK_SECS (10), CLOCKWORK_STOP_EPOCH (override computed stop time),
#              CLOCKWORK_STALL_SECS (3600: no ledger change for this long = a STALLED line in the log),
#              CLOCKWORK_STOP_GRACE_SECS (1800: after the stop time plus this, caffeinate is ended).
# At the stop time the heartbeat writes .claude/.state/overnight-stop; from then on guard-bash refuses new work (any
# command except reading, date, git add/commit, registry.mjs and the doctor) and every agent or workflow launch. After
# the grace period it ends caffeinate, so the Mac can sleep (cross-check C-10).
#
# Flags verified with `claude --help` (2.1.285): -n/--name, --permission-mode auto, --settings <file>.
# Verified in raw docs 2026-09-30:
#  - Claude Code >= 2.1.295: hook onFailure (2.1.295), exec-form hook args (2.1.139), auto-continue (2.1.234,
#    interactive-mode.md "Wait for a usage limit to reset").
#  - `claude "/goal ..."` as the initial prompt runs /goal (tested: `claude "/goal"` opened the goal panel).
#  - autoContinueAtUsageLimit is read from user settings, --settings and managed settings only; a
#    project/local file that sets it while none of those does turns the feature OFF (settings-reference.md).
#  - Background Bash commands stop after a time limit: default 30 min, max 2 h, set by the `timeout`
#    Claude passes with run_in_background (changelog 2.1.285). No setting/env var found that raises it.
#  - Auto mode pauses and prompts after 3 classifier blocks in a row or 20 in total; not configurable
#    (permission-modes.md "When auto mode falls back").
#  - A Remote Control session does not start the usage-limit wait on its own (interactive-mode.md);
#    remoteControlAtStartup false is honoured from any settings file (settings-reference.md).
#  - /goal condition: at most 4,000 characters (goal.md).
#  - Tools: an allow-list, not a deny-list of names (cross-check C-2; read 2026-11-17 at code.claude.com/docs/en/...):
#    the night gets only the MCP servers clockwork.json overnight.mcpServers names. At launch this script writes
#    .claude/.state/overnight-mcp.json (those servers' definitions, copied from ~/.claude.json or .mcp.json) and
#    .claude/.state/overnight-settings.json (the kit file plus allowedMcpServers for those names, overnight.deny, and a
#    git push deny pair per production branch), and starts claude with --strict-mcp-config --mcp-config <that file>
#    (cli-reference: "Skip the MCP servers configured in places such as .mcp.json, ~/.claude.json, or a plugin") and
#    ENABLE_CLAUDEAI_MCP_SERVERS=false (mcp#disable-claude-ai-connectors). The settings file also sets
#    disableClaudeAiConnectors (settings-reference: "Any file") and permissions.denyInsteadOfPrompting
#    (settings-reference: v2.1.319, honoured from --settings). Under a managed-mcp.json --strict-mcp-config makes
#    Claude Code exit at startup (managed-mcp "Servers passed with --mcp-config or --strict-mcp-config"), so there the
#    two MCP flags are left out and the settings keys carry it.
#  - The plan, ledger and verify scratch live under PM/, not .claude/: writes into .claude/ are "protected paths",
#    never auto-approved and routed to the auto-mode classifier (permission-modes.md "Protected paths").
set -euo pipefail

# 2.1.319: permissions.denyInsteadOfPrompting (settings-reference, read 2026-11-17: "Requires Claude Code v2.1.319 or
# later"), which keeps the unattended window from waiting at a prompt. It includes 2.1.295 (hook onFailure "block":
# a guard that cannot start or times out blocks the call), 2.1.139 (exec-form hook args) and 2.1.234 (auto-continue
# after a usage-limit reset). Below 2.1.295 the guards fail OPEN, so the night is refused (verify-g1 N6, N12).
MIN_CLAUDE="2.1.319"
SELF="${BASH_SOURCE[0]}"
case "$SELF" in /*) ;; *) SELF="$PWD/$SELF" ;; esac

PROJECT=""; PLAN=""; UNTIL=""; NAME=""; DRY=0; ALLOW_BATTERY=0; ALLOW_SERVERS=""
HB_MODE=0; HB_PID=""; HB_STOP=""; HB_LOG=""; HB_LEDGER=""; HB_LOCK=""; HB_CAFF=""

usage() {
  cat <<'EOF'
Usage: overnight.sh --project <dir> --plan <file> [--until HH:MM] [--name <n>] [--dry-run] [--allow-battery]
  --project        project root (has .claude/clockwork.json)
  --plan           overnight plan file (default place: PM/overnight/OVERNIGHT-PLAN.md; template:
                   .claude/skills/overnight/plan-template.md). The night follows exactly this file.
  --until HH:MM    stop time; overrides the plan's "Stop time:" line
  --name <n>       session name (default: clockwork.json overnight.sessionName, else <folder>-overnight)
  --dry-run        run every preflight check, print PASS/WARN/FAIL, launch nothing (it runs the project's checks, which leave their record)
  --allow-battery  allow a run on battery (WARN instead of FAIL; the Mac will sleep when the battery dies)
  --allow-servers  comma-separated MCP server names from overnight.mcpServers that are not a browser and that you
                   trust whole for this night (a server on the night's list can use every tool it has)
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT="${2:-}"; shift 2 ;;
    --plan) PLAN="${2:-}"; shift 2 ;;
    --until) UNTIL="${2:-}"; shift 2 ;;
    --name) NAME="${2:-}"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --allow-battery) ALLOW_BATTERY=1; shift ;;
    --allow-servers) ALLOW_SERVERS="${2:-}"; shift 2 ;;
    --_heartbeat) HB_MODE=1; shift ;;
    --_pid) HB_PID="${2:-}"; shift 2 ;;
    --_stop) HB_STOP="${2:-}"; shift 2 ;;
    --_log) HB_LOG="${2:-}"; shift 2 ;;
    --_ledger) HB_LEDGER="${2:-}"; shift 2 ;;
    --_lock) HB_LOCK="${2:-}"; shift 2 ;;
    --_caff) HB_CAFF="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ERR unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

OSA="${CLOCKWORK_OSASCRIPT:-osascript}"
OS_NAME="${CLOCKWORK_UNAME:-$(uname -s)}"
POWER_DIR="${CLOCKWORK_POWER_SUPPLY:-/sys/class/power_supply}"
# file mtime and epoch formatting differ between BSD (macOS) and GNU (Linux) tools
mtime() { if [ "$OS_NAME" = "Darwin" ]; then stat -f %m "$1" 2>/dev/null || echo 0; else stat -c %Y "$1" 2>/dev/null || echo 0; fi; }
epoch_fmt() { if [ "$OS_NAME" = "Darwin" ]; then date -r "$1" "$2"; else date -d "@$1" "$2"; fi; }
HB_SECS="${CLOCKWORK_HEARTBEAT_SECS:-300}"
TICK_SECS="${CLOCKWORK_TICK_SECS:-10}"
STALL_SECS="${CLOCKWORK_STALL_SECS:-3600}"
GRACE_SECS="${CLOCKWORK_STOP_GRACE_SECS:-1800}"

stamp() { date '+%Y-%m-%d %H:%M:%S'; }

# ---------------------------------------------------------------- heartbeat (runs detached)
# Streams every line straight to the log file; nothing is collected in a variable.
heartbeat() {
  local next=0 stop_logged=0 grace_done=0 now left mt last_change stalled=0
  hb() { printf '%s %s\n' "$(stamp)" "$*" >> "$HB_LOG"; }
  last_change=$(date +%s)
  hb "HEARTBEAT START monitor_pid=$$ claude_pid=$HB_PID stop_epoch=$HB_STOP"
  while :; do
    if ! kill -0 "$HB_PID" 2>/dev/null; then
      hb "CLAUDE EXITED pid=$HB_PID (heartbeat ends)"
      break
    fi
    now=$(date +%s)
    if [ "$stop_logged" -eq 0 ] && [ "$now" -ge "$HB_STOP" ]; then
      # the guard refuses new work once this file exists (C-10: the stop time is enforced in code, not only logged)
      [ -n "$HB_LOCK" ] && printf 'stop=%s\n' "$(stamp)" > "$(dirname "$HB_LOCK")/overnight-stop"
      hb "STOP TIME REACHED: overnight-stop written; the guard now refuses new work and new agents (claude pid=$HB_PID still alive, writing its handover)"
      stop_logged=1
    fi
    if [ "$grace_done" -eq 0 ] && [ "$now" -ge $(( HB_STOP + GRACE_SECS )) ]; then
      if [ -n "$HB_CAFF" ] && kill -0 "$HB_CAFF" 2>/dev/null; then kill "$HB_CAFF" 2>/dev/null || true; fi
      hb "STOP GRACE OVER: the keep-awake helper ended (pid=${HB_CAFF:-none}); the machine may sleep now. The window stays open for you to read"
      grace_done=1
    fi
    mt=$(mtime "$HB_LEDGER")
    if [ "$mt" -gt "$last_change" ]; then last_change=$mt; stalled=0; fi
    if [ "$stalled" -eq 0 ] && [ $(( now - last_change )) -ge "$STALL_SECS" ]; then
      hb "STALLED? no ledger change for $(( (now - last_change) / 60 )) min: the window may be waiting at a prompt (auto mode pauses after 3 blocks in a row or 20 in total). Look at the Terminal window."
      stalled=1
    fi
    if [ "$now" -ge "$next" ]; then
      left=$(( (HB_STOP - now) / 60 ))
      hb "heartbeat claude_pid=$HB_PID alive=yes minutes_to_stop=$left"
      if [ -f "$HB_LEDGER" ]; then
        tail -n 2 "$HB_LEDGER" | sed "s/^/    ledger: /" >> "$HB_LOG"
      else
        printf '    ledger: (none at %s)\n' "$HB_LEDGER" >> "$HB_LOG"
      fi
      next=$(( now + HB_SECS ))
    fi
    sleep "$TICK_SECS"
  done
  # release the lock only if it is still ours
  if [ -n "$HB_LOCK" ] && [ -f "$HB_LOCK" ] && grep -q "^pid=$$\$" "$HB_LOCK" 2>/dev/null; then
    rm -f "$HB_LOCK"
  fi
}

if [ "$HB_MODE" -eq 1 ]; then
  [ -n "$HB_PID" ] && [ -n "$HB_STOP" ] && [ -n "$HB_LOG" ] || { echo "ERR heartbeat needs --_pid --_stop --_log" >&2; exit 2; }
  heartbeat
  exit 0
fi

# ---------------------------------------------------------------- preflight helpers
FAILS=0; WARNS=0; PASSES=0
pass() { printf 'PASS  %s\n' "$*"; PASSES=$((PASSES + 1)); }
fail() { printf 'FAIL  %s\n' "$*"; FAILS=$((FAILS + 1)); }
warn() { printf 'WARN  %s\n' "$*"; WARNS=$((WARNS + 1)); }

plan_field() { # $1 = key at line start ("Goal", "Stop time"...), optional "- " bullet; prints trimmed value
  grep -iE "^[[:space:]]*(-[[:space:]]+)?$1[[:space:]]*:" "$PLAN" 2>/dev/null | head -n1 | sed -E 's/^[^:]*:[[:space:]]*//; s/[[:space:]]+$//' || true
}
is_placeholder() { # empty, <angle placeholder>, TODO/TBD/FIXME
  [[ -z "$1" || "$1" =~ \<[^\>]*\> || "$1" =~ (TODO|TBD|FIXME) ]]
}
section_lines() { # $1 = text the "## " heading contains; prints the count of filled bullet lines under it (-1 = no such heading)
  awk -v pat="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" '
    /^##[[:space:]]/ { on = (index(tolower($0), pat) > 0); found = found || on; next }
    on && $0 ~ /^[[:space:]]*([-*]|[0-9]+\.)[[:space:]]+[^[:space:]]/ && $0 !~ /<[^>]*>/ && $0 !~ /(TODO|TBD|FIXME)/ { n++ }
    END { if (!found) print -1; else print n + 0 }' "$PLAN"
}
abs_dir() { (cd "$1" 2>/dev/null && pwd -P) || true; }
as_escape() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }
pid_is_ours() { # alive AND looks like overnight.sh / claude (guards against a recycled PID)
  local p="$1" cmd
  [[ "$p" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$p" 2>/dev/null || return 1
  cmd=$(ps -p "$p" -o command= 2>/dev/null || true)
  [[ "$cmd" == *overnight.sh* || "$cmd" == *claude* ]]
}

echo "== Clockwork overnight preflight $(stamp) =="

# 0. platform + arguments (fix 22, verify C-8: Linux too; Windows is refused, WSL is Linux)
LINUX=0
case "$OS_NAME" in
  Darwin) ;;
  Linux) LINUX=1 ;;
  MINGW*|MSYS*|CYGWIN*|Windows*) fail "overnight runs on macOS and Linux only; this is Windows ($OS_NAME). Run the night inside WSL (wsl, then this command from the Linux side), or run the plan by day" ;;
  *) fail "overnight runs on macOS and Linux only; this is $OS_NAME" ;;
esac
[ -n "$PROJECT" ] || { echo "ERR --project is required" >&2; usage >&2; exit 2; }
[ -n "$PLAN" ] || { echo "ERR --plan is required" >&2; usage >&2; exit 2; }

PROJECT_ABS=$(abs_dir "$PROJECT")
if [ -z "$PROJECT_ABS" ]; then
  echo "FAIL  project folder not found: $PROJECT"; echo "PREFLIGHT FAILED (1 FAIL)"; exit 1
fi
PROJECT="$PROJECT_ABS"
case "$PLAN" in /*) ;; *) [ -f "$PLAN" ] || PLAN="$PROJECT/$PLAN" ;; esac
[ -f "$PLAN" ] && PLAN="$(cd "$(dirname "$PLAN")" && pwd -P)/$(basename "$PLAN")"
STATE="$PROJECT/.claude/.state"
LOCK="$STATE/overnight.lock"
SETTINGS_REL=".claude/overnight-settings.json"
MERGED_REL=".claude/.state/overnight-settings.json"
MCP_REL=".claude/.state/overnight-mcp.json"
if [ "$OS_NAME" = "Darwin" ]; then MANAGED_DIR="/Library/Application Support/ClaudeCode"; else MANAGED_DIR="/etc/claude-code"; fi; MANAGED_MCP="${CLOCKWORK_MANAGED_MCP:-$MANAGED_DIR/managed-mcp.json}" # an administrator's folder: managed-settings.md, read 2026-12-24
USE_MCP_FLAGS=1
# the plan as the night session will read it: relative to the project when it is inside it
case "$PLAN" in "$PROJECT"/*) PLAN_REL="${PLAN#"$PROJECT"/}" ;; *) PLAN_REL="$PLAN" ;; esac

if [ -f "$PROJECT/.claude/clockwork.json" ]; then
  pass "project: $PROJECT (has .claude/clockwork.json)"
  # verify-g1 N5: a file that does not parse passes every other check, then the guards refuse EVERY command all night.
  CFG_ERR=$(node -e 'try { const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); if (!j || typeof j !== "object" || Array.isArray(j)) console.log("NOTOBJ"); } catch (e) { console.log(String(e.message).replace(/\s+/g, " ")); }' "$PROJECT/.claude/clockwork.json" 2>&1 || true)
  if [ "$CFG_ERR" = "NOTOBJ" ]; then
    fail ".claude/clockwork.json is not a JSON object: overnight the guards would refuse every command. Fix the file (it holds { ... } settings), then run this again"
  elif [ -n "$CFG_ERR" ]; then
    fail ".claude/clockwork.json is not valid JSON ($CFG_ERR): overnight the guards would refuse every command. Fix the file (one stray comma is enough), then run this again"
  fi
else
  warn "project has no .claude/clockwork.json; Clockwork is not installed here (run install.mjs)"
fi

# session name
if [ -z "$NAME" ] && [ -f "$PROJECT/.claude/clockwork.json" ]; then
  NAME=$(sed -nE 's/.*"sessionName"[[:space:]]*:[[:space:]]*"([^"]*)".*/\1/p' "$PROJECT/.claude/clockwork.json" | head -n1 || true)
fi
if [ -z "$NAME" ]; then
  NAME="$(basename "$PROJECT" | tr '[:upper:] ' '[:lower:]-')-overnight"
fi
if [[ "$NAME" =~ ^[A-Za-z0-9._-]+$ ]]; then
  pass "session name: $NAME"
else
  fail "session name '$NAME' has characters outside A-Z a-z 0-9 . _ - (pass --name)"
fi

# 1. claude version
CLAUDE_BIN=$(command -v claude || true)
if [ -z "$CLAUDE_BIN" ]; then
  fail "claude not found on PATH"
else
  CLAUDE_VER=$("$CLAUDE_BIN" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n1 || true)
  if [ -z "$CLAUDE_VER" ]; then
    fail "could not read the claude version (claude --version printed nothing usable)"
  elif [ "$(printf '%s\n%s\n' "$MIN_CLAUDE" "$CLAUDE_VER" | sort -V | head -n1)" = "$MIN_CLAUDE" ]; then
    pass "claude $CLAUDE_VER (>= $MIN_CLAUDE: denyInsteadOfPrompting, so nothing waits at a prompt; hook onFailure, so a guard that cannot run blocks; auto-continue after a usage-limit reset)"
  else
    fail "claude $CLAUDE_VER is older than $MIN_CLAUDE: older versions ignore permissions.denyInsteadOfPrompting (the window would wait at the first prompt), and below 2.1.295 the hooks' onFailure, so a guard that cannot start lets the command through (below 2.1.139 no kit hook runs at all). Run: claude update"
  fi
fi

# 2. power
if [ "$LINUX" -eq 1 ]; then
  # /sys/class/power_supply: a Mains (or USB-C) supply with online=1 is AC; no battery at all is a desktop or server
  HAS_BATT=0; ON_AC=0
  for d in "$POWER_DIR"/*; do
    [ -f "$d/type" ] || continue
    case "$(cat "$d/type" 2>/dev/null)" in
      Battery) HAS_BATT=1 ;;
      Mains|USB|USB_C|USB_PD) [ "$(cat "$d/online" 2>/dev/null)" = "1" ] && ON_AC=1 ;;
    esac
  done
  if [ "$HAS_BATT" -eq 0 ] || [ "$ON_AC" -eq 1 ]; then BATT="AC Power ($([ "$HAS_BATT" -eq 0 ] && echo 'no battery' || echo 'mains online'))"
  else BATT="Battery Power"; fi
else
  BATT=$(pmset -g batt 2>/dev/null | head -n1 || true)
fi
if [[ "$BATT" == *"AC Power"* ]]; then
  pass "AC power connected ($BATT)"
elif [[ "$BATT" == *"Battery Power"* ]]; then
  if [ "$ALLOW_BATTERY" -eq 1 ]; then
    warn "ON BATTERY, allowed by --allow-battery: caffeinate -s is ignored on battery, the Mac can sleep and the run stops"
  else
    fail "on battery power: plug in the charger (caffeinate -s only works on AC) or pass --allow-battery"
  fi
else
  fail "cannot tell the power source from 'pmset -g batt' (got: ${BATT:-nothing}); plug in and retry"
fi
warn "keep the lid OPEN all night (closing it sleeps a laptop even with a keep-awake helper). Clamshell only with power + external display + keyboard: unsure, untested here"

# 3. tools used at launch
KEEP_AWAKE=""; OPENER=""
if [ "$LINUX" -eq 1 ]; then
  # systemd-inhibit [OPTIONS] COMMAND holds a sleep/idle lock while COMMAND runs
  # (https://www.freedesktop.org/software/systemd/man/latest/systemd-inhibit.html, read 2026-11-18)
  if command -v systemd-inhibit >/dev/null 2>&1; then KEEP_AWAKE=systemd-inhibit; pass "systemd-inhibit found (keeps the machine from sleeping while the night runs)"
  else warn "no systemd-inhibit: nothing keeps this machine awake. Turn off automatic suspend for the night yourself (desktop: Settings > Power; server: usually none)"; fi
  if [ -n "${CLOCKWORK_TERMINAL:-}" ]; then OPENER="$CLOCKWORK_TERMINAL"
  elif command -v tmux >/dev/null 2>&1; then OPENER=tmux
  elif [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then for t in x-terminal-emulator gnome-terminal konsole xterm; do command -v "$t" >/dev/null 2>&1 && { OPENER="$t"; break; }; done; fi
  if [ -n "$OPENER" ]; then pass "window opener found: $OPENER$( [ "$OPENER" = tmux ] && printf ' (the night runs in tmux session %s: tmux attach -t %s)' "$NAME" "$NAME")"
  else fail "no way to open the night's window: install tmux (Debian/Ubuntu: sudo apt install tmux; Fedora: sudo dnf install tmux), or run this from a desktop session with a terminal"; fi
else
  command -v caffeinate >/dev/null 2>&1 && { KEEP_AWAKE=caffeinate; pass "caffeinate found"; } || fail "caffeinate not found"
  if command -v "$OSA" >/dev/null 2>&1 || [ -x "$OSA" ]; then
    OPENER="$OSA"; pass "window opener found: $OSA"
  else
    fail "osascript not found ($OSA)"
  fi
fi

# 4. overnight settings file (deny rules + OVERNIGHT=1)
if [ -f "$PROJECT/$SETTINGS_REL" ]; then
  if node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' "$PROJECT/$SETTINGS_REL" 2>/dev/null; then
    pass "$SETTINGS_REL exists and is valid JSON (no claude.ai connectors, no prompts, deny rules for outward actions)"
  else
    fail "$SETTINGS_REL is not valid JSON"
  fi
else
  fail "$SETTINGS_REL is missing: without it the night has every tool you have by day. Re-run install.mjs"
fi

# 4b. Remote Control: a Remote Control session never starts the usage-limit wait by itself
RC_USER=0
[ -f "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json" ] && grep -Eq '"remoteControlAtStartup"[[:space:]]*:[[:space:]]*true' "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json" && RC_USER=1
if [ -f "$PROJECT/$SETTINGS_REL" ] && grep -Eq '"remoteControlAtStartup"[[:space:]]*:[[:space:]]*false' "$PROJECT/$SETTINGS_REL"; then
  pass "Remote Control off for the night window ($SETTINGS_REL sets remoteControlAtStartup false)"
elif [ "$RC_USER" -eq 1 ]; then
  fail "user settings turn Remote Control on at startup and $SETTINGS_REL does not turn it off: a Remote Control session does not wait for a usage-limit reset on its own. Re-run install.mjs to restore $SETTINGS_REL"
else
  warn "$SETTINGS_REL does not set remoteControlAtStartup false; if Remote Control connects, the night will not wait for a usage-limit reset"
fi

# 4c. the night's tools: an allow-list (cross-check C-2). Only the servers clockwork.json overnight.mcpServers names
#     load; claude.ai connectors are switched off as a group. A server on the list is trusted whole (an allow rule cannot
#     limit a server to some of its tools), so anything but a browser server needs --allow-servers on this launch.
MCP_CHECK=$(node -e '
  const fs = require("fs"), path = require("path");
  const [project, home, allowArg, managed, kitSettings, userSettings] = process.argv.slice(1);
  const read = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
  const cfg = read(path.join(project, ".claude/clockwork.json")) || {};
  const o = cfg.overnight && typeof cfg.overnight === "object" ? cfg.overnight : {};
  const names = Array.isArray(o.mcpServers) ? o.mcpServers.filter((x) => typeof x === "string") : null;
  const uj = read(path.join(home, ".claude.json")) || {};
  const defs = { ...(uj.mcpServers || {}), ...(((uj.projects || {})[project] || {}).mcpServers || {}), ...((read(path.join(project, ".mcp.json")) || {}).mcpServers || {}) };
  const allow = new Set(String(allowArg || "").split(",").map((x) => x.trim()).filter(Boolean));
  // verify-g4 N17: the name, or the program and package that start it; not any text (a --no-browser flag is not a browser)
  const isBrowser = (n) => { const d = defs[n] || {}; const words = [n, d.command, d.url, ...(Array.isArray(d.args) ? d.args : []).filter((a) => typeof a === "string" && !a.startsWith("-"))]; return words.some((w) => typeof w === "string" && /chrome|playwright|puppeteer|browser/i.test(w.replace(/^.*[\\/]/, ""))); };
  const k = read(kitSettings) || {};
  const userSet = read(userSettings) || {};
  console.log(JSON.stringify({ set: names !== null, names: names || [], missing: (names || []).filter((n) => !defs[n]), extra: (names || []).filter((n) => defs[n] && !isBrowser(n) && !allow.has(n)),
    allowed: (names || []).filter((n) => allow.has(n)), managed: fs.existsSync(managed),
    kitOk: k.disableClaudeAiConnectors === true && !!(k.permissions && k.permissions.denyInsteadOfPrompting === true),
    userAllow: Array.isArray(userSet.allowedMcpServers) ? userSet.allowedMcpServers.length : -1 }));
' "$PROJECT" "$HOME" "$ALLOW_SERVERS" "$MANAGED_MCP" "$PROJECT/$SETTINGS_REL" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json" 2>/dev/null || echo '{"error":true}')
mcp_get() { printf '%s' "$MCP_CHECK" | node -e 'let t="";process.stdin.on("data",(c)=>t+=c).on("end",()=>{const j=JSON.parse(t||"{}");const v=j[process.argv[1]];console.log(Array.isArray(v)?v.join(", "):String(v))})' "$1" 2>/dev/null || true; }
case "$MCP_CHECK" in
  *'"error"'*) fail "could not read the MCP server lists (~/.claude.json, .mcp.json, clockwork.json)" ;;
  *)
    if [ "$(mcp_get kitOk)" = "true" ]; then pass "claude.ai connectors off and no prompts for the night ($SETTINGS_REL: disableClaudeAiConnectors, permissions.denyInsteadOfPrompting)"
    else fail "$SETTINGS_REL does not set disableClaudeAiConnectors true and permissions.denyInsteadOfPrompting true: every connector you use by day would reach the night. Re-run install.mjs"; fi
    if [ "$(mcp_get set)" != "true" ]; then
      warn "clockwork.json has no overnight.mcpServers: the night gets no MCP server at all (no browser, so a verifier cannot look at pages). Add the browser server's name, e.g. \"overnight\": { \"mcpServers\": [\"chrome-devtools\"] }"
    elif [ -z "$(mcp_get names)" ]; then
      pass "MCP servers for the night: none (overnight.mcpServers is empty)"
    fi
    MISSING=$(mcp_get missing); EXTRA=$(mcp_get extra)
    # verify-g4 C10c: a command one can paste (claude mcp add [options] <name> -- <command> [args...], https://code.claude.com/docs/en/mcp)
    if [ -n "$MISSING" ]; then
      ADD_HINT=""
      for m in $(printf '%s' "$MISSING" | tr ',' ' '); do
        if [ "$m" = "chrome-devtools" ]; then ADD_HINT="$ADD_HINT claude mcp add --scope user chrome-devtools -- npx chrome-devtools-mcp@latest ;"
        else ADD_HINT="$ADD_HINT claude mcp add --scope user $m -- <the command that starts it> ;"; fi
      done
      fail "overnight.mcpServers names server(s) configured in neither ~/.claude.json nor .mcp.json: $MISSING. Add each one, then run this again:${ADD_HINT%;} — or take it off the list in .claude/clockwork.json"
    fi
    [ -z "$EXTRA" ] || fail "overnight.mcpServers holds server(s) that are not a browser: $EXTRA. The night can use every tool such a server has (send, publish, write). Take it off the list, or pass --allow-servers $EXTRA on this launch if you trust it whole for the night"
    if [ -n "$(mcp_get names)" ] && [ -z "$MISSING" ] && [ -z "$EXTRA" ]; then pass "MCP servers for the night, and only these: $(mcp_get names)$( [ -n "$(mcp_get allowed)" ] && printf ' (trusted whole by --allow-servers: %s)' "$(mcp_get allowed)")"; fi
    if [ "$(mcp_get managed)" = "true" ]; then
      USE_MCP_FLAGS=0
      warn "a managed MCP file is deployed ($MANAGED_MCP): --strict-mcp-config would make Claude Code exit at startup, so the night starts without it; disableClaudeAiConnectors and allowedMcpServers still limit the servers, and the servers your organization delivers stay on"
    fi
    if [ "$(mcp_get userAllow)" != "-1" ] && [ "$(mcp_get userAllow)" != "0" ] && [ "$(mcp_get managed)" = "true" ]; then warn "your user settings have their own allowedMcpServers; allowlists from every settings file merge, so those servers are allowed at night too"; fi
    ;;
esac

# 4d. production deploy paths: every deploy script and commands.productionDeploy must be blocked by guard-bash overnight
GUARD="$PROJECT/.claude/hooks/guard-bash.mjs"
if [ ! -f "$GUARD" ]; then
  fail "$GUARD is missing: nothing would block production deploys overnight. Re-run install.mjs"
else
  DEPLOY_CHECK=$(node --input-type=module -e '
    import fs from "node:fs"; import path from "node:path"; import { pathToFileURL } from "node:url";
    const [guard, root] = process.argv.slice(2); // argv[1] is a placeholder: with -e it would equal the guard path and run its main()
    const g = await import(pathToFileURL(guard).href);
    let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(root, ".claude/clockwork.json"), "utf8")); } catch {}
    const skip = new Set(["node_modules", ".git", "worktrees", "vendor", "wp-admin", "wp-includes", "archive", ".clockwork-backups"]);
    const cands = [];
    const walk = (d, depth) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) { const p = path.join(d, e.name);
        if (e.isDirectory()) { if (!skip.has(e.name) && depth < 4) walk(p, depth + 1); continue; }
        const m = /deploy/i.test(e.name) && /\.(py|sh|js|mjs|php|rb)$/.exec(e.name);
        if (m) cands.push(`${{ py: "python3", sh: "bash", js: "node", mjs: "node", php: "php", rb: "ruby" }[m[1]]} ${path.relative(root, p)}`); } };
    walk(root, 0);
    // verify-g4 N6: package.json scripts, make targets and shell files are judged by what they run, not only their name
    const rep = g.deployScriptReport ? g.deployScriptReport(root, cfg) : { blocked: [], open: [] };
    const prod = (cfg.commands || {}).productionDeploy || "";
    cands.push(...g.commandTexts(prod));
    // C-2: the platforms this project deploys to, from its files (deploy-guard-design.md section 5), each with one
    // production command that the guard must refuse overnight.
    const has = (rel) => fs.existsSync(path.join(root, rel));
    const any = (re, dir = root, depth = 0) => { let es = []; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
      return es.some((e) => (e.isDirectory() ? !skip.has(e.name) && !e.name.startsWith(".") && depth < 3 && any(re, path.join(dir, e.name), depth + 1) : re.test(e.name))); };
    const ROUTES = [
      ["Vercel", ["vercel.json", ".vercel"], "vercel --prod"], ["Netlify", ["netlify.toml"], "netlify deploy --prod"],
      ["Cloudflare", ["wrangler.toml", "wrangler.json", "wrangler.jsonc"], "wrangler deploy"], ["Fly", ["fly.toml"], "fly deploy"],
      ["Firebase", ["firebase.json"], "firebase deploy"], ["Heroku", ["Procfile"], "git push heroku main"], ["Render", ["render.yaml"], "render deploys create srv"],
      ["Railway", ["railway.json", "railway.toml"], "railway up"], ["AWS CDK", ["cdk.json"], "cdk deploy"], ["AWS SAM", ["samconfig.toml"], "sam deploy"],
      ["Amplify", ["amplify"], "ampx pipeline-deploy --branch main --app-id x"], ["App Engine", ["app.yaml"], "gcloud app deploy"], ["Azure", ["azure.yaml"], "azd up"],
      ["Helm", ["Chart.yaml"], "helm upgrade --install app ."], ["Pulumi", ["Pulumi.yaml"], "pulumi up --yes"], ["Supabase", ["supabase/config.toml"], "supabase db push"],
      ["Prisma", ["prisma/schema.prisma"], "prisma migrate deploy"], ["WP-CLI", ["wp-cli.yml"], "wp plugin update --all --ssh=live"],
    ];
    const routes = [];
    for (const [name, files, sample] of ROUTES) { const f = files.find(has); if (f) routes.push({ name, file: f, sample }); }
    if (any(/\.tf$/)) routes.push({ name: "Terraform", file: "*.tf", sample: "terraform apply" });
    try { for (const w of fs.readdirSync(path.join(root, ".github/workflows"))) if (/deploy|release|publish/i.test(w)) routes.push({ name: "GitHub Actions", file: `.github/workflows/${w}`, sample: `gh workflow run ${w}` }); } catch {}
    const preview = g.previewTextsOf(cfg);
    const ctx = g.ctxFromConfig ? g.ctxFromConfig(cfg, { cwd: root, projectDir: root, overnight: true }) : { cwd: root, overnight: true, productionPatterns: () => g.productionPatternsOf(cfg), previewTexts: () => preview };
    const denied = (c) => g.evaluate(c, ctx).findings.some((f) => f.deny);
    const open = [...new Set(cands)].filter((c) => !preview.includes(c) && !denied(c)).concat(rep.open);
    const blocked = [...new Set(cands)].filter((c) => !preview.includes(c) && denied(c)).concat(rep.blocked);
    const openRoutes = routes.filter((r) => !denied(r.sample)).map((r) => `${r.name} (${r.sample})`);
    const ov = cfg.overnight || {};
    console.log(JSON.stringify({ n: blocked.length, open, blocked, prod: !!prod.trim(), routes: routes.map((r) => `${r.name} (${r.file})`), openRoutes, none: ov.noDeployRoute === true, shape: g.configShapeError ? g.configShapeError(cfg) : null }));
  ' _ "$GUARD" "$PROJECT" 2>&1 || echo '{"error":true}')
  case "$DEPLOY_CHECK" in
    *'"error"'*|'') fail "could not check deploy scripts against guard-bash ($DEPLOY_CHECK)" ;;
    *'"open":[]'*)
      B_LIST=$(printf '%s' "$DEPLOY_CHECK" | node -e 'let t="";process.stdin.on("data",(c)=>t+=c).on("end",()=>{const j=JSON.parse(t||"{}");console.log((j.blocked||[]).join(", "))})' 2>/dev/null || true)
      if [ -n "$B_LIST" ]; then pass "deploy scripts refused overnight by guard-bash (each checked by what it runs, not only its name): $B_LIST"
      else pass "no package.json script, make target or shell script here deploys (judged by its name and by what it runs)"; fi ;;
    *) fail "production deploy command(s) NOT blocked overnight: $(printf '%s' "$DEPLOY_CHECK" | sed -E 's/.*"open":\[([^]]*)\].*/\1/'). Add them to clockwork.json productionPatterns or commands.productionDeploy" ;;
  esac
  # verify-g4 N19: a wrong type in clockwork.json, named in full (the sample call below cuts its text short)
  SHAPE=$(printf '%s' "$DEPLOY_CHECK" | node -e 'let t="";process.stdin.on("data",(c)=>t+=c).on("end",()=>{const j=JSON.parse(t||"{}");console.log(j.shape||"")})' 2>/dev/null || true)
  [ -z "$SHAPE" ] || fail ".claude/clockwork.json holds a wrong value: $SHAPE. Overnight the guards would refuse every command until it is fixed"
  ROUTES_FOUND="$DEPLOY_CHECK"
  R_LIST=$(printf '%s' "$ROUTES_FOUND" | node -e 'let t="";process.stdin.on("data",(c)=>t+=c).on("end",()=>{const j=JSON.parse(t||"{}");console.log((j.routes||[]).join(", "))})' 2>/dev/null || true)
  R_OPEN=$(printf '%s' "$ROUTES_FOUND" | node -e 'let t="";process.stdin.on("data",(c)=>t+=c).on("end",()=>{const j=JSON.parse(t||"{}");console.log((j.openRoutes||[]).join(", "))})' 2>/dev/null || true)
  if [ -n "$R_OPEN" ]; then
    fail "deploy route(s) the guard does NOT refuse overnight: $R_OPEN. A notProduction pattern clears them; remove it, or set the real command in clockwork.json commands.productionDeploy"
  elif [ -n "$R_LIST" ]; then
    pass "deploy routes refused overnight: $R_LIST"
  elif printf '%s' "$ROUTES_FOUND" | grep -q '"prod":true'; then
    pass "deploy route: clockwork.json commands.productionDeploy, refused overnight"
  elif [ -n "${B_LIST:-}" ]; then
    pass "deploy route: this project's own scripts ($B_LIST), refused overnight"
  elif printf '%s' "$ROUTES_FOUND" | grep -q '"none":true'; then
    pass "no deploy route: clockwork.json overnight.noDeployRoute is true (you said this project has none)"
  else
    # C-2: this used to say "PASS ... (0 found)" on a project the guard knew nothing about
    fail "no deploy route found: no platform file (vercel.json, netlify.toml, wrangler.toml, fly.toml, firebase.json, Procfile, *.tf, …) and clockwork.json commands.productionDeploy is empty, so nothing shows how this project reaches production. Set commands.productionDeploy to the exact command, or \"overnight\": { \"noDeployRoute\": true } if it has none. Check one: node .claude/hooks/guard-bash.mjs --explain \"<command>\""
  fi
fi

# 4e. the guards answer a sample call (verify-g1 N11). The hooks use onFailure "block": a guard that cannot start
# (node not on PATH) or times out blocks EVERY call of the night, with Claude Code's own text that names no cause.
for HOOKF in guard-bash.mjs guard-edit.mjs; do
  HP="$PROJECT/.claude/hooks/$HOOKF"
  [ -f "$HP" ] || continue
  PROBE=$(node -e '
    const { spawnSync } = require("node:child_process");
    const [hook, root] = process.argv.slice(1);
    const input = hook.endsWith("guard-bash.mjs")
      ? { session_id: "preflight", cwd: root, tool_name: "Bash", tool_input: { command: "ls" } }
      : { session_id: "preflight", cwd: root, tool_name: "Edit", tool_input: { file_path: root + "/PM/overnight/preflight-probe.md", old_string: "a", new_string: "b" } };
    const env = Object.assign({}, process.env, { OVERNIGHT: "1", CLAUDE_PROJECT_DIR: root });
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [hook], { input: JSON.stringify(input), encoding: "utf8", env, cwd: root, timeout: 9000 });
    const ms = Date.now() - t0;
    if (r.error && r.error.code === "ETIMEDOUT") console.log("TIMEOUT " + ms);
    else if (r.status !== 0) { const lines = String(r.stderr || r.stdout || (r.error && r.error.message) || "").split("\n").map((l) => l.trim()).filter(Boolean); console.log("EXIT " + r.status + " " + (lines.find((l) => /^\w*Error\b/.test(l)) || lines[0] || "no output").slice(0, 200)); }
    else console.log("OK " + ms);' "$HP" "$PROJECT" 2>&1 || true)
  case "$PROBE" in
    "OK "*) pass "$HOOKF answers a sample call overnight (${PROBE#OK } ms)" ;;
    "TIMEOUT "*) fail "$HOOKF took over 9 s on a sample call: overnight Claude Code would block every call it guards (\"timed out; blocking because onFailure is block\"). See docs/install.md \"Every command is blocked\"" ;;
    *) fail "$HOOKF does not answer a sample call (${PROBE:-no output}): overnight Claude Code would block every call it guards. See docs/install.md \"Every command is blocked\"" ;;
  esac
done

# 5. the plan
PLAN_OK=1
if [ ! -f "$PLAN" ]; then
  fail "plan file not found: $PLAN"; PLAN_OK=0
else
  GOAL=$(plan_field "Goal"); VERIFY=$(plan_field "Verification command"); PSTOP=$(plan_field "Stop time")
  LAUNCHCAP=$(plan_field "Launch cap"); LEDGER_REL=$(plan_field "Ledger")
  if is_placeholder "$GOAL"; then fail "plan: 'Goal:' is missing or still a placeholder"; PLAN_OK=0; else pass "plan: goal set"; fi
  if is_placeholder "$VERIFY"; then fail "plan: 'Verification command:' is missing or still a placeholder (the run needs a pass/fail command)"; PLAN_OK=0
  else
    # C-10: a command whose every step only prints or exits 0 (echo looks good, true, exit 0) passes whatever the code does
    NOOP=$(node -e '
      const NOOP = new Set(["echo", "printf", "true", ":", "exit", "sleep", "date", "pwd", "ls", "cat", "whoami", "yes", "test", "[", "[[", "cd", "export", "set"]);
      const words = process.argv[1].split(/&&|\|\||;|\||\n/).map((x) => x.trim().split(/\s+/)[0]).filter(Boolean);
      console.log(words.length && words.every((w) => NOOP.has(w.replace(/^.*\//, ""))) ? "yes" : "no");' "$VERIFY" 2>/dev/null || echo no)
    if [ "$NOOP" = "yes" ]; then fail "plan: the verification command \`$VERIFY\` proves nothing (it only prints or exits 0, whatever the code does). Name a test, build or check that fails while the goal is not met"; PLAN_OK=0
    else pass "plan: verification command set ($VERIFY)"; fi
  fi
  if is_placeholder "$PSTOP" || ! [[ "$PSTOP" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]]; then
    if [ -n "$UNTIL" ]; then warn "plan: 'Stop time:' is missing or not HH:MM; using --until $UNTIL"; else fail "plan: 'Stop time:' must be HH:MM (24 h), got '${PSTOP:-nothing}'"; PLAN_OK=0; fi
  else
    pass "plan: stop time $PSTOP"
  fi
  # C-1: the old turn and money caps were text nothing measured. The launch cap is counted by the guard.
  if is_placeholder "$LAUNCHCAP" || ! [[ "$LAUNCHCAP" =~ ^[0-9]+$ ]]; then fail "plan: 'Launch cap:' needs a number (for example 40): the most agent and workflow launches this night may start"; PLAN_OK=0
  else pass "plan: launch cap $LAUNCHCAP (enforced: the guard counts agents and refuses a launch past it; a kit workflow counts the maxAgents it is given, any other workflow counts as 1)"; fi
  warn "no money cap: Claude Code has none for an interactive session (--max-budget-usd is print mode only). On a subscription the night is limited by the plan's usage limits; with usage credits or API billing, set a spending limit in your account before the night"
  n=$(section_lines "authority")
  if [ "$n" -gt 0 ]; then pass "plan: authority scope written"; else fail "plan: '## Authority scope' section is missing or empty"; PLAN_OK=0; fi
  for b in 1 2 3; do
    n=$(section_lines "bucket $b")
    if [ "$n" -gt 0 ]; then pass "plan: bucket $b has content"; else fail "plan: '## Bucket $b' section is missing or empty (write 'none' if truly nothing)"; PLAN_OK=0; fi
  done
fi

# 5b. files the night session writes itself must not sit in .claude/ (protected path: classifier-judged in auto mode,
#     and each block counts toward the 3-in-a-row / 20-total pause)
for f in "$PLAN_REL" "${LEDGER_REL:-}"; do
  case "$f" in .claude/*|*/.claude/*) warn "$f is under .claude/: every write there goes to the auto-mode classifier and no allow rule pre-approves it. Keep the plan and ledger in PM/overnight/" ;; esac
done

# 6. stop time -> epoch
EFFECTIVE_STOP="${UNTIL:-${PSTOP:-}}"
STOP_EPOCH=""
if [ -n "$EFFECTIVE_STOP" ]; then
  if ! [[ "$EFFECTIVE_STOP" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]]; then
    fail "stop time '$EFFECTIVE_STOP' is not HH:MM (24 h)"
  else
    [ -z "$UNTIL" ] || [ -z "${PSTOP:-}" ] || [ "$UNTIL" = "$PSTOP" ] || warn "--until $UNTIL overrides the plan's stop time $PSTOP (the plan file is not edited)"
    if [ -n "${CLOCKWORK_STOP_EPOCH:-}" ]; then
      STOP_EPOCH="$CLOCKWORK_STOP_EPOCH"
    else
      # the next HH:MM in local time (today, or tomorrow when it has passed); node, so BSD and GNU date agree
      STOP_EPOCH=$(node -e 'const [h, m] = process.argv[1].split(":").map(Number); const d = new Date(); d.setHours(h, m, 0, 0); if (d <= new Date()) d.setDate(d.getDate() + 1); console.log(Math.floor(d / 1000))' "$EFFECTIVE_STOP" 2>/dev/null || true)
      [ -n "$STOP_EPOCH" ] || fail "could not compute the stop time from '$EFFECTIVE_STOP'"
    fi
    if [ -n "$STOP_EPOCH" ]; then
      HOURS=$(( (STOP_EPOCH - $(date +%s)) / 3600 ))
      pass "stop time $EFFECTIVE_STOP = $(epoch_fmt "$STOP_EPOCH" '+%a %H:%M'), in about ${HOURS} h (from date, not estimated)"
      if [ "$HOURS" -gt 14 ]; then warn "stop time is more than 14 h away; check the time and the date"; fi
    fi
  fi
else
  fail "no stop time (plan 'Stop time:' or --until HH:MM)"
fi

# 7. lock with live-PID check
STALE_LOCK=0
if [ -f "$LOCK" ]; then
  LOCK_PID=$(sed -nE 's/^pid=([0-9]+)$/\1/p' "$LOCK" | head -n1 || true)
  LOCK_CLAUDE=$(sed -nE 's/^claude_pid=([0-9]+)$/\1/p' "$LOCK" | head -n1 || true)
  LOCK_NAME=$(sed -nE 's/^name=(.*)$/\1/p' "$LOCK" | head -n1 || true)
  if pid_is_ours "${LOCK_PID:-}" || pid_is_ours "${LOCK_CLAUDE:-}"; then
    fail "another overnight run is live (lock $LOCK: name=${LOCK_NAME:-?} pid=${LOCK_PID:-?} claude_pid=${LOCK_CLAUDE:-?}). Do not start a second one"
  else
    STALE_LOCK=1
    warn "stale lock from a dead run (pid=${LOCK_PID:-?}); it will be replaced at launch"
  fi
else
  pass "no overnight lock (no other run)"
fi

# 8. autoContinueAtUsageLimit: a project/local value (with none in user/--settings/managed) turns it OFF
AC_PROBLEM=0
USER_SETTINGS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"
SET_ON_LAUNCH=0
if [ -f "$PROJECT/$SETTINGS_REL" ] && grep -Eq '"autoContinueAtUsageLimit"[[:space:]]*:[[:space:]]*true' "$PROJECT/$SETTINGS_REL"; then SET_ON_LAUNCH=1; fi
for f in "$PROJECT/.claude/settings.json" "$PROJECT/.claude/settings.local.json"; do
  if [ -f "$f" ] && grep -q '"autoContinueAtUsageLimit"' "$f"; then
    if [ "$SET_ON_LAUNCH" -eq 1 ]; then
      warn "$(basename "$f") sets autoContinueAtUsageLimit, but $SETTINGS_REL sets it true and the flag file wins over project files; remove it from $(basename "$f") anyway"
    else
      fail "$f sets autoContinueAtUsageLimit: a project/local value turns auto-continue OFF. Delete that key (set it only in user settings or $SETTINGS_REL)"
      AC_PROBLEM=1
    fi
  fi
done
if [ -f "$USER_SETTINGS" ] && grep -Eq '"autoContinueAtUsageLimit"[[:space:]]*:[[:space:]]*false' "$USER_SETTINGS"; then
  fail "user settings ($USER_SETTINGS) turn autoContinueAtUsageLimit OFF: the night stops at the first usage limit. Set it true or remove it"
  AC_PROBLEM=1
fi
[ "$AC_PROBLEM" -eq 1 ] || pass "no settings file turns autoContinueAtUsageLimit off"

# 8b. auto mode: a session launched with --permission-mode auto starts in MANUAL when auto mode is unavailable, and the
# night then waits at its first prompt (permission-modes.md). A settings file with disableAutoMode "disable" (top level
# or under permissions; settings-reference.md) is one cause the preflight can see. Managed file: managed-settings.md.
MANAGED_SETTINGS="${CLOCKWORK_MANAGED_SETTINGS:-$MANAGED_DIR/managed-settings.json}"
AUTO_OFF=$(node -e '
  const fs = require("fs"); const hits = [];
  for (const f of process.argv.slice(1)) { let j; try { j = JSON.parse(fs.readFileSync(f, "utf8")); } catch { continue; }
    if (j && (j.disableAutoMode === "disable" || (j.permissions && j.permissions.disableAutoMode === "disable"))) hits.push(f); }
  console.log(hits.join(" · "));' "$USER_SETTINGS" "$PROJECT/.claude/settings.json" "$PROJECT/.claude/settings.local.json" "$PROJECT/$SETTINGS_REL" "$MANAGED_SETTINGS" 2>/dev/null || echo "?")
if [ "$AUTO_OFF" = "?" ]; then
  warn "could not read the settings files for disableAutoMode; check that none sets it to \"disable\""
elif [ -n "$AUTO_OFF" ]; then
  fail "auto mode is turned off by disableAutoMode \"disable\" in: $AUTO_OFF. The window would start in Manual and wait at the first prompt all night. Remove that key (a managed file needs its admin)"
else
  pass "no settings file turns auto mode off (disableAutoMode)"
fi
warn "auto mode can still be unavailable (the model, the plan, or turned off server-side): 2 min after launch, look at the window and confirm its mode shows auto; if it shows Manual, close it"

# 8b2. workflows (cross-check C-24): the night builds with the build-slices workflow and verifies with verify-change.
# They are off with "disableWorkflows": true in a settings file or CLAUDE_CODE_DISABLE_WORKFLOWS=1, and on a Pro plan
# until turned on in /config (https://code.claude.com/docs/en/workflows "Turn workflows off", read 2026-11-17).
WF_OFF=$(node -e '
  const fs = require("fs"); const hits = [];
  for (const f of process.argv.slice(1)) { let j; try { j = JSON.parse(fs.readFileSync(f, "utf8")); } catch { continue; }
    if (j && j.disableWorkflows === true) hits.push(f); }
  console.log(hits.join(" · "));' "$USER_SETTINGS" "$PROJECT/.claude/settings.json" "$PROJECT/.claude/settings.local.json" "$PROJECT/$SETTINGS_REL" "$MANAGED_SETTINGS" 2>/dev/null || echo "?")
if [ -n "${CLAUDE_CODE_DISABLE_WORKFLOWS:-}" ] && [ "${CLAUDE_CODE_DISABLE_WORKFLOWS}" != "0" ]; then
  fail "CLAUDE_CODE_DISABLE_WORKFLOWS is set: the night cannot run build-slices or verify-change. Unset it before launching"
elif [ "$WF_OFF" = "?" ]; then
  warn "could not read the settings files for disableWorkflows; check that none sets it to true"
elif [ -n "$WF_OFF" ]; then
  fail "workflows are turned off by \"disableWorkflows\": true in: $WF_OFF. The night builds and verifies with workflows; remove that key (a managed file needs its admin)"
else
  pass "no settings file turns workflows off (disableWorkflows)"
fi
warn "on a Pro plan workflows stay off until turned on in /config (Dynamic workflows); check that row once before the first night"

# 8c. a preview to verify on: a fresh verifier passes an item on a preview of its sha (no web page: on the project's checks, see verify-task)
PREVIEW=$(node -e 'try { const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(((c.commands || {}).previewDeploy || "").trim() ? "set" : (c.stack || "unknown")); } catch { console.log("unknown"); }' "$PROJECT/.claude/clockwork.json" 2>/dev/null || echo unknown)
if [ "$PREVIEW" = "set" ]; then pass "clockwork.json commands.previewDeploy is set (the verifier gets a preview of each sha)"
elif [ "$PREVIEW" = "other" ] || [ "$PREVIEW" = "python" ]; then warn "clockwork.json commands.previewDeploy is empty (stack ${PREVIEW}): fine for a project without a web page (a CLI, library, API or script), where the verifier runs the project's checks on the sha. With pages, an item needs a preview of its sha: set previewDeploy, or push the named branch if your host builds one for it (git push -u origin <branch>); else it ends FLAGGED"
else
  warn "clockwork.json commands.previewDeploy is empty (stack ${PREVIEW}): a Bucket 1 item reaches VERIFIED only on a preview of its sha. If your host builds a preview for each pushed branch, pushing the named branch makes one (git push -u origin <branch>). WordPress or no preview route: set previewDeploy or a staging URL first, or every item ends FLAGGED"
fi

# 9. workspace trust (internal file format, not documented: WARN only)
TRUST=$(node -e '
  try {
    const p=(JSON.parse(require("fs").readFileSync(process.env.HOME+"/.claude.json","utf8")).projects)||{};
    let d=process.argv[1];
    for(;;){ if(p[d]&&p[d].hasTrustDialogAccepted===true){console.log("yes");break}
      const up=require("path").dirname(d); if(up===d){console.log("no");break} d=up }
  } catch(e){console.log("unknown")}' "$PROJECT" 2>/dev/null || echo unknown)
case "$TRUST" in
  yes) pass "project folder is already trusted (no trust prompt to block the night)" ;;
  no) fail "project folder is not trusted yet: open 'claude' in it once by hand and accept the trust prompt, or the window waits at that prompt all night and /goal is unavailable (C-24)" ;;
  *) warn "could not read trust state; make sure you have opened claude in this folder once" ;;
esac

# 9b. the /goal line (at most 4,000 characters of condition, goal.md)
EFFECTIVE_STOP_TXT="${UNTIL:-${PSTOP:-}}"
GOAL_TEXT=$(
  printf '%s' "${GOAL:-}"
  printf ' | Done when: every Bucket 1 item in %s has a ledger line' "$PLAN_REL"
  printf ' saying VERIFIED (its check, `%s` or the item'"'"'s own, run with the full output printed and passing, then a fresh verifier) or FLAGGED because the tool parked it or answered exit 3' "${VERIFY:-}"
  printf ' | OR the stop time %s arrives (run `date`; do not guess; the guard refuses new work from then on), after which you write the handover' "$EFFECTIVE_STOP_TXT"
  printf ' | OR the guard refuses a launch because the launch cap of %s agents is used up' "${LAUNCHCAP:-}"
  printf ' | Follow %s exactly (authority scope, three buckets, caps; ledger %s).' "$PLAN_REL" "${LEDGER_REL:-PM/overnight/OVERNIGHT-LEDGER.md}"
  printf ' Run `date` at the start of every turn and print it. Print proof (command + output) for every claim.'
)
GOAL_LEN=${#GOAL_TEXT}
if [ "$GOAL_LEN" -gt 4000 ]; then fail "the /goal condition is $GOAL_LEN characters, over the 4,000 limit: shorten the plan's Goal line"; else pass "/goal condition is $GOAL_LEN characters (limit 4,000)"; fi

echo "RUN   the project's checks (node .claude/tools/isolate.mjs check): this takes as long as they do. Over 10 minutes: start this command in the background (run_in_background) and read its output when it ends"; CHK=$( (cd "$PROJECT" && node .claude/tools/isolate.mjs check 2>/dev/null | tail -n1) || true); CHK="${CHK%% · *}"; if [[ "$CHK" == OK* ]]; then pass "the project's checks before the night starts: ${CHK#OK checks: }"; elif [ -z "$CHK" ]; then warn "the project's checks were not run before the night (no answer from .claude/tools/isolate.mjs check)"; elif [[ "$(plan_field 'Red checks at launch')" =~ ^[Aa]llowed ]]; then warn "the project's checks are RED before the night starts (${CHK#ERR checks: }); the plan allows it, and no task is handed in overnight while they are red: each one waits for you in the morning, and the report says what had already failed"; else fail "the project's checks are RED before the night starts ($CHK): overnight no task is handed in on red checks. Make them green (node .claude/tools/isolate.mjs check shows which and why), or add the plan line 'Red checks at launch: allowed'"; fi # 9c. isolate.mjs check on the commit the night starts from; its run is what "already failed" in a refusal and the morning report goes by
# 10. things that cannot be checked here
warn "weekly usage limit: check /usage first. A weekly reset more than 24 h away does NOT auto-continue (the night ends there)"
warn "auto-continue re-arms at most twice in a row, and only while the window stays open; after >30 min of Mac sleep it waits for you to press Enter"
warn "background commands stop after 30 min by default (2.1.285); Claude can ask for up to 2 h with the timeout on run_in_background. No setting raises the default, and a subagent's command ends when the subagent finishes, so split long builds"
warn "auto mode pauses and waits for a person after 3 blocked actions in a row or 20 in total (not configurable). A STALLED line in the log means no ledger change for $(( STALL_SECS / 60 )) min: look at the window"
warn "the first launch of each saved workflow in auto mode asks for consent once: run /verify-change and /build-slices by hand in this project and pick Yes before the first night"

echo "== $PASSES PASS, $WARNS WARN, $FAILS FAIL =="
if [ "$FAILS" -gt 0 ]; then
  echo "PREFLIGHT FAILED: fix the FAIL lines above. Nothing was launched."
  exit 1
fi
if [ "$DRY" -eq 1 ]; then
  echo "DRY-RUN OK: all preflight checks passed; nothing launched. Written: only the record and log of the project's checks (.claude/.state/tasks/checks)."
  exit 0
fi

# ---------------------------------------------------------------- launch
mkdir -p "$STATE"
TODAY=$(date +%F)
LOG="$STATE/overnight-$TODAY.log"
PIDFILE="$STATE/overnight-claude.pid"
PROMPTFILE="$STATE/overnight-prompt.txt"
LAUNCHER="$STATE/overnight-launch.sh"
LEDGER_REL="${LEDGER_REL:-PM/overnight/OVERNIGHT-LEDGER.md}"
case "$LEDGER_REL" in /*) LEDGER="$LEDGER_REL" ;; *) LEDGER="$PROJECT/$LEDGER_REL" ;; esac
mkdir -p "$(dirname "$LEDGER")"

# take the lock (atomic create); replace a stale one
[ "$STALE_LOCK" -eq 1 ] && rm -f "$LOCK"
if ! ( set -o noclobber; printf 'pid=%s\nname=%s\nstarted=%s\nplan=%s\n' "$$" "$NAME" "$(stamp)" "$PLAN" > "$LOCK" ) 2>/dev/null; then
  echo "FAIL  could not take the lock $LOCK (another launch started at the same moment)"; exit 1
fi
release_lock() { rm -f "$LOCK"; }
trap 'release_lock' ERR

# the guard's limits for this night (launch cap, stop time), its start time and plan for the morning report (registry.mjs night); a clean slate
rm -f "$STATE/overnight-stop" "$STATE/overnight-launches"
node -e 'const [f, cap, stop, plan, ledger] = process.argv.slice(1); require("fs").writeFileSync(f, JSON.stringify({ launchCap: cap === "" ? null : Number(cap), stopEpoch: Number(stop), startEpoch: Math.floor(Date.now() / 1000), plan, ledger }) + "\n")' "$STATE/overnight-limits.json" "$LAUNCHCAP" "$STOP_EPOCH" "$PLAN" "$LEDGER"

# initial prompt: /goal is processed as a command when it is the initial prompt (tested on 2.1.285)
printf '/goal %s' "$GOAL_TEXT" > "$PROMPTFILE"

# the window's settings and MCP servers (gitignored, never committed): the kit file plus allowedMcpServers for the
# night's servers, overnight.deny, and a git push deny pair for each production branch; the servers' definitions only
if ! node -e '
  const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");
  const [kitF, project, home, outS, outM] = process.argv.slice(1);
  const read = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
  const s = JSON.parse(fs.readFileSync(kitF, "utf8")); s.permissions = s.permissions || {};
  const cfg = read(path.join(project, ".claude/clockwork.json")) || {};
  const o = cfg.overnight && typeof cfg.overnight === "object" ? cfg.overnight : {};
  const names = Array.isArray(o.mcpServers) ? o.mcpServers : [];
  const uj = read(path.join(home, ".claude.json")) || {};
  const defs = { ...(uj.mcpServers || {}), ...(((uj.projects || {})[project] || {}).mcpServers || {}), ...((read(path.join(project, ".mcp.json")) || {}).mcpServers || {}) };
  const servers = {}; for (const n of names) if (defs[n]) servers[n] = defs[n];
  s.allowedMcpServers = Object.keys(servers).map((serverName) => ({ serverName }));
  const branches = new Set(["main", "master", ...(Array.isArray(cfg.productionBranches) ? cfg.productionBranches : [])]);
  try { const h = execFileSync("git", ["-C", project, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); if (h) branches.add(h.replace(/^origin\//, "")); } catch {}
  const deny = [...(s.permissions.deny || []), ...(Array.isArray(o.deny) ? o.deny : [])];
  for (const b of branches) deny.push(`Bash(git push * ${b})`, `Bash(git push *:${b})`);
  s.permissions.deny = [...new Set(deny)];
  const w = (f, j) => { fs.writeFileSync(f + ".tmp", JSON.stringify(j, null, 2) + "\n"); fs.renameSync(f + ".tmp", f); };
  w(outS, s); w(outM, { mcpServers: servers });' "$PROJECT/$SETTINGS_REL" "$PROJECT" "$HOME" "$PROJECT/$MERGED_REL" "$PROJECT/$MCP_REL"; then
  echo "FAIL  could not write $MERGED_REL and $MCP_REL"; release_lock; exit 1
fi
MCP_FLAGS=""
[ "$USE_MCP_FLAGS" -eq 1 ] && MCP_FLAGS=$(printf ' --strict-mcp-config --mcp-config %q' "$MCP_REL")

rm -f "$PIDFILE"
{
  echo '#!/usr/bin/env bash'
  printf 'cd %q || exit 1\n' "$PROJECT"
  printf 'echo $$ > %q\n' "$PIDFILE"
  echo 'export CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1'
  echo 'export ENABLE_CLAUDEAI_MCP_SERVERS=false'
  # --no-chrome: "Disable Chrome browser integration for this session" (https://code.claude.com/docs/en/cli-reference, read
  # 2026-11-18). Claude in Chrome is a built-in server, "exempt from the allowlist" (settings-reference
  # allowedMcpServers), so only this flag keeps a browser logged in to the user's accounts out of the night (verify-g4 N16).
  printf 'exec %q -n %q --permission-mode auto --no-chrome --settings %q%s "$(cat %q)"\n' "$CLAUDE_BIN" "$NAME" "$MERGED_REL" "$MCP_FLAGS" "$PROMPTFILE"
} > "$LAUNCHER"
chmod +x "$LAUNCHER"

CMD=$(printf 'bash %q' "$LAUNCHER")
open_window() {
  if [ "$LINUX" -eq 0 ]; then "$OSA" -e 'tell application "Terminal"' -e 'activate' -e "do script \"$(as_escape "$CMD")\"" -e 'end tell' >/dev/null; return; fi
  case "$OPENER" in
    tmux) tmux new-session -d -s "$NAME" "$CMD" ;;
    gnome-terminal) gnome-terminal -- bash -c "$CMD" ;;
    x-terminal-emulator|konsole|xterm) nohup "$OPENER" -e bash -c "$CMD" </dev/null >/dev/null 2>&1 & ;;
    *) "$OPENER" "$CMD" ;;
  esac
}
echo "Launching the night's window ($OPENER): $CMD"
if ! open_window; then
  if [ "$LINUX" -eq 0 ]; then echo "FAIL  opening the Terminal window failed. If macOS asked to let 'osascript' control Terminal, allow it (System Settings > Privacy & Security > Automation) and retry."
  else echo "FAIL  opening the night's window with $OPENER failed (a tmux session named $NAME may exist already: tmux ls). Fix that and retry."; fi
  release_lock; exit 1
fi

CLAUDE_PID=""
for _ in $(seq 1 90); do
  if [ -s "$PIDFILE" ]; then CLAUDE_PID=$(tr -dc '0-9' < "$PIDFILE"); break; fi
  sleep 1
done
if [ -z "$CLAUDE_PID" ] || ! kill -0 "$CLAUDE_PID" 2>/dev/null; then
  echo "FAIL  the claude session did not start within 90 s (no live PID in $PIDFILE). Look at the Terminal window, close it, fix the cause, retry."
  release_lock; exit 1
fi

CAFF_PID=""
if [ "$KEEP_AWAKE" = caffeinate ]; then
  nohup caffeinate -i -s -w "$CLAUDE_PID" </dev/null >/dev/null 2>&1 &
  CAFF_PID=$!
elif [ "$KEEP_AWAKE" = systemd-inhibit ]; then
  nohup systemd-inhibit --what=idle:sleep --who=clockwork --why="overnight run $NAME" --mode=block bash -c "while kill -0 $CLAUDE_PID 2>/dev/null; do sleep 30; done" </dev/null >/dev/null 2>&1 &
  CAFF_PID=$!
fi

{
  printf '%s OVERNIGHT START name=%s project=%s\n' "$(stamp)" "$NAME" "$PROJECT"
  printf '%s claude_pid=%s caffeinate_pid=%s stop=%s plan=%s\n' "$(stamp)" "$CLAUDE_PID" "$CAFF_PID" "$EFFECTIVE_STOP" "$PLAN"
} >> "$LOG"

nohup bash "$SELF" --_heartbeat --_pid "$CLAUDE_PID" --_stop "$STOP_EPOCH" --_log "$LOG" --_ledger "$LEDGER" --_lock "$LOCK" --_caff "$CAFF_PID" </dev/null >/dev/null 2>&1 &
HB=$!
printf 'pid=%s\nclaude_pid=%s\ncaffeinate_pid=%s\nname=%s\nstarted=%s\nplan=%s\n' "$HB" "$CLAUDE_PID" "$CAFF_PID" "$NAME" "$(stamp)" "$PLAN" > "$LOCK"
trap - ERR

echo "LAUNCHED name=$NAME claude_pid=$CLAUDE_PID caffeinate_pid=$CAFF_PID heartbeat_pid=$HB stop=$EFFECTIVE_STOP"
echo "Log: $LOG   (watch it: tail -f \"$LOG\")"
if [ "$OPENER" = tmux ]; then echo "Watch or stop it: tmux attach -t $NAME (detach again with Ctrl-b d; /exit in it ends the night)."
else echo "Lid open, charger in. Stop early: close the window (or press Esc then /exit in it)."; fi
