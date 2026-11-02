# Intake routing: item type → where it goes

Project-owned: change rows to fit this project, keep the columns. Solo mode: no client files; decisions go to DECISIONS.md, asks and calls waiting on the user to OPEN-ASKS.md. `intake.mjs` reads this table; `intake.mjs routes` checks it.
- **Prefix** set → a new row, minted by `node "$CLOCKWORK_TOOLS/registry.mjs" mint <Prefix> --file <File> --section "<Section>" --title "<Title>" --cells "<Cells>" [--status "<Status>"]`.
- **Prefix** `—` and File is a registry → one line, written by `intake.mjs landed … --write --line "…"` (through `registry.mjs line`; works from a worktree).
- File `reply` → no row: it goes in dispatch.md under "Held for the user" and in the answer to the user.
- Placeholders: `{summary}` `{speaker}` `{owner}` `{due}` `{due_note}` ("due <date>" after the owner, or nothing) `{date}` (meeting date) `{source}` (folder/file @ where) `{closes_when}` `{deploy_class}` (preview unless set) `{ref}`. Write `\|` for a cell break inside a table cell.
- A type may have two minting rows; both are minted (design_rule: the decision, then the task to rewrite the design table).

| Type | File | Section | Prefix | Title | Cells | Status |
|---|---|---|---|---|---|---|
| decision | DECISIONS.md | ## Decisions | D | {summary} | {source}\|{date} | ✅ VERIFIED |
| client_ask | OPEN-ASKS.md | ## Open | A | {summary} | {source}\| | ⬜ OPEN |
| commitment | TASKS.md | ## Open | T | We owe: {summary} | {closes_when}\|{deploy_class}\|{source} | ⬜ OPEN |
| task | TASKS.md | ## Open | T | {summary} | {closes_when}\|{deploy_class}\|{source} | ⬜ OPEN |
| risk | TASKS.md | ## Open | T | Risk: {summary} | resolved, or accepted by the user\|preview\|{source} | ⬜ OPEN |
| fact | FACTS.md | ## Facts | — | | | |
| deadline | FACTS.md | ## Facts | — | | | |
| question_for_user | reply | Held for the user | — | | | |
| commercial | OPEN-ASKS.md | ## Open | A | Commercial question: {summary} | {source}\| | ⬜ OPEN |
| design_rule | DECISIONS.md | ## Decisions | D | Design rule {ref}: {summary} | {source}\|{date} | ✅ VERIFIED |
| design_rule | TASKS.md | ## Open | T | Rewrite design-system.md row {ref} to: {summary}; list pages built under the old rule | row rewritten, pages listed\|preview\|{source} | ⬜ OPEN |
| client_approval | DECISIONS.md | ## Decisions | D | Approved {ref}: {summary} | {source}\|{date} | ✅ VERIFIED |

Rules the tool applies before this table (not editable here):
- An item with `new_scope: true` routes as `commercial`, never as a task.
- An item with `conflicts`, or a metric not proven producible, is held for the user instead of written.
- `outward: true` (send, publish, delete, share) gets the title prefix "User approves: " (in place of "We owe: "). No session sends it.
- A deadline that changes a FACTS line (launch date) is filed as `fact`.
- `client_approval` with `ref` Q-<n> sets a Q row; solo mode has no Q rows, so the D row is the whole record.
