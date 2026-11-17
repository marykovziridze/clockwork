# Onboarding without the Workflow tool (slow path)

For a session with no Workflow tool (Pro with Dynamic workflows off in `/config`, `disableWorkflows`, or `CLAUDE_CODE_DISABLE_WORKFLOWS=1`). Same STOP RULE, staging copy, census and checks as SKILL.md; only step 5 changes: you do the workflow's stages yourself, one after another, in this session. It takes much longer than the workflow and starts about the same number of agents, one at a time; tell the user that before you begin, with the `estimate` line.

The stages, their prompts and their rules are in `$KIT/onboard/workflows/onboard.js` (read it once; `GUARD` binds every step: write only in staging).
1. **Inventory**: list every source as the "Discover" prompt says; save it as `<staging>/.clockwork-onboard/inventory.json`.
2. **Plan**: write `<staging>/ONBOARDING-PLAN.md` from plan-template.md by mapping.md, `approved: false`.
3. **Install and migrate in staging**: `node "$KIT/install.mjs" "<staging>" <flags>` (the "Install" prompt names them), then `--apply` with the same flags; then `node "$KIT/onboard/onboard.mjs" migrate "<staging>" --dry-run`, and the same without `--dry-run`.
4. **Condense**: one Agent tool call per condense job, briefed with the "Condense" prompt for that job. Originals are archived verbatim first.
5. **Sweep**: per document piece (≤ 400 lines), one subagent whose brief holds the piece's text and the "Extract" rules of `$KIT/templates/claude/agents/extractor.md` (the project has no kit agents before install, and that agent reads only its brief); keep an item only when `onboard.mjs quotes` finds its quote in the piece; write rows one at a time through `registry.mjs mint` with `CLOCKWORK_ROOT="<staging>"`, each citing `path:line`.
6. **Result**: write `<staging>/.clockwork-onboard/workflow-result.json` saying what ran and what did not, then go on at SKILL.md step 6.
