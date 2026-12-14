@AGENTS.md

# Claude Code only
- Skills: `/intake` (pasted material: notes, feedback, research) · `/verify-task` · `/overnight` · `/handover`.
- Agents: verifier · builder · extractor · intake-checker. Workflows: intake · verify-change · build-slices (watch runs in `/workflows`).
- Start sessions named: `claude -n <project>-<role>`; code work: `claude -w t<n>-<word>`, each name used once.
- Unattended runs (`/overnight`): build only what has a pass/fail; propose judgement calls with their cost; queue anything touching production, main, anything published or billing for the user.
- Hooks enforce the hard rules. A block is the rule working: take the safe path it names; never work around it.

## Fan out or not
| Work shape | Run it as |
|---|---|
| Independent slices (per page, file, source, audit lens) | workflow or subagents; one owner per file |
| One dependent chain (each step needs the last) | one session; lower effort before more agents |
| Registry rotation, renumbering, other structural edits | one session, serialized |
Multi-agent runs use about 15x the tokens of a chat (Anthropic, Jun 2025). Try a small slice first.

## Models: by alias; measure, then pin
Assumption: unmeasured starting points, not measured rules.
| Role | Start with |
|---|---|
| Extraction, routing, cheap checks | `sonnet` (`haiku` only with a fallback: Haiku 4.5 may retire from 2026-10-15) |
| Routine implementation | `sonnet` |
| Planning, review, fresh verifier | the session's model (`inherit`); pin `opus` or `fable` by choice |
| Multi-hour work where `opus` at higher effort falls short | `fable` |
Change effort before changing model. Kit agents ship with these unmeasured pins; `agentModel` in clockwork.json overrides all of them at install. Never hard-code dated model IDs.
