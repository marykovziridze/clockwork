# DECISIONS — what the user decided, and why
One row per decision, written only with `node "$CLOCKWORK_TOOLS/registry.mjs"` (formats: `.claude/rules/registries.md`). Solo mode: the user is the only one who decides.
**Last updated:** 2026-11-02
> **ID counter — next free: `D-1`**

## Decisions
Append-only: a reversal is a NEW row naming the row it replaces (`replaces D-<n>`); the old row's status becomes `✖ VOID replaced by D-<n>` via `registry.mjs status`.
Mint: `node "$CLOCKWORK_TOOLS/registry.mjs" mint D --title "<the decision>" --cells "<why>|<date>" --status "✅ VERIFIED"`

| ID | Decision | Why | Date | Status |
|---|---|---|---|---|
