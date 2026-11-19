# ROUTING — when X arrives, it goes HERE
No outcome ends a session as prose only: it leaves as a row with an ID, a FACTS line or a log entry. Solo mode: no client files.
**Last updated:** 2026-11-17

## Routes
| When this arrives | It goes | How |
|---|---|---|
| Notes, research, a transcript, an email | PM/INTAKE-LOG.md entry + rows it implies | `intake` skill, same session |
| The user asks for something in chat | OPEN-ASKS | mint A |
| Someone else asks for something (in a source) | OPEN-ASKS, titled "Source asks (who): …" | `intake` mints A |
| The user decides, or reverses a decision | DECISIONS (reversal = new row naming the old one) | mint D |
| A decision found in a source | DECISIONS, ⬜ OPEN until the user confirms it | `intake` mints D |
| Recurring or dated commitment | FACTS | edit the line |
| A volatile fact changes | FACTS, same session | edit the line |
| Work to build, incl. follow-ups | TASKS | mint T |
| Defect outside the current task | TASKS, its own row | mint T, report it |
| Launch-day switch (DEV endpoint, mail recipient, noindex) | TASKS, own row next to the cutover | mint T |
| Waiting on the user (a sign-off, a taste call) | OPEN-ASKS | mint A |
| Detail too long for a row | reports/, linked from the row | |
| Files and media | DOC-MAP location; media never in git | |
| Anything published or sent | the user's go in this session | |
| Ending with work in flight | reports/ handover | `handover` skill |
