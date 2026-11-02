# OPEN-ASKS — the user's asks, and everything waiting on the user
Two kinds of row: an ask the user makes in chat (logged the moment it arrives), and a call only the user can make (a sign-off, a taste call, an item an overnight run queued). A row is struck only when the thing is measurably true where the user reviews it, never on an agent's report.
**Last updated:** 2026-11-02
> **ID counter — next free: `A-1`**

## Open
Mint: `node "$CLOCKWORK_TOOLS/registry.mjs" mint A --title "<their words, or the exact call they must make>" --cells "where it is checked|task ID"`
If a search here comes up empty for something the user says they asked, ask the live sessions before concluding it was never asked.

| ID | Ask or call (the user's words) | Where it is checked | Task | Status |
|---|---|---|---|---|
