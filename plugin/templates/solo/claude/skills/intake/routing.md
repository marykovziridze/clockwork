# Intake routing: item type → where it goes

Project-owned: change rows to fit this project, keep the columns. Solo mode: no client files; decisions go to DECISIONS.md, asks and calls waiting on the user to OPEN-ASKS.md. `intake.mjs` reads this table; `intake.mjs routes` checks it.
- **Prefix** set → a new row, minted by `registry.mjs mint <Prefix> --file <File> --section "<Section>" --title "<Title>" --cells "<Cells>" --status "<Status>"`.
- **Prefix** `—` and File is a registry → one line, written by `intake.mjs landed … --write --line "…"` (through `registry.mjs line`; works from a worktree).
- File `reply` → no row: dispatch.md "Held for the user" and the answer to the user.
- Placeholders: `{summary}` `{speaker}` `{owner}` `{due}` `{due_note}` ("due <date>" after the owner, or nothing) `{date}` (meeting date) `{source}` (folder/file @ where) `{closes_when}` `{deploy_class}` (always preview) `{ref}`. `\|` is a cell break.
- A type may have two minting rows; both are minted (design_rule: the decision, then the task to rewrite the table).

| Type | File | Section | Prefix | Title | Cells | Status |
|---|---|---|---|---|---|---|
| decision | DECISIONS.md | ## Decisions | D | {summary} | {source}\|{date} | ⬜ OPEN |
| client_ask | OPEN-ASKS.md | ## Open | A | Source asks ({speaker}): {summary} | {source}\| | ⬜ OPEN |
| commitment | TASKS.md | ## Open | T | We owe: {summary} | {closes_when}\|{deploy_class}\|{source} | ⬜ OPEN |
| task | TASKS.md | ## Open | T | {summary} | {closes_when}\|{deploy_class}\|{source} | ⬜ OPEN |
| risk | TASKS.md | ## Open | T | Risk: {summary} | resolved, or accepted by the user\|preview\|{source} | ⬜ OPEN |
| fact | FACTS.md | ## Facts | — | | | |
| deadline | FACTS.md | ## Facts | — | | | |
| question_for_user | reply | Held for the user | — | | | |
| commercial | OPEN-ASKS.md | ## Open | A | Commercial question: {summary} | {source}\| | ⬜ OPEN |
| design_rule | DECISIONS.md | ## Decisions | D | Design rule {ref}: {summary} | {source}\|{date} | ⬜ OPEN |
| design_rule | TASKS.md | ## Open | T | Rewrite design-system.md row {ref} to: {summary}; list pages built under the old rule | row rewritten, pages listed\|preview\|{source} | ⬜ OPEN |
| client_approval | DECISIONS.md | ## Decisions | D | Approved {ref}: {summary} | {source}\|{date} | ⬜ OPEN |

Rules the tool applies before this table (not editable here):
- An item with `new_scope: true` routes as `commercial`, never as a task.
- Held for the user, not written: an item with `conflicts`, a metric not proven producible, and a decision, fact, deadline, design rule or approval without `conflicts_checked: true`.
- `outward: true` (send, publish, delete, share): title prefix "User approves: " (not "We owe: "). No session sends it.
- A deadline changing a FACTS line is a `fact`.
- A source settles nothing: decision, design_rule and client_approval rows are `⬜ OPEN to confirm with the user`, FACTS lines wait for the user's yes, tasks are `preview`. Only the user's answer sets `✅ VERIFIED` or ship.
