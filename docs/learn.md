# The learning loop

`/clockwork-sessions:learn` answers one question: did this change to your Claude setup lower how often you correct Claude?

1. **Count.** It finds the messages you typed in your session files. Fresh agents mark the ones that correct Claude and sort them into groups you choose.
2. **Judge.** It compares the share of corrections before and after the one change on trial.
3. **Change one thing.** The biggest group gets the next change, if you agree. What did not help is proposed for removal.

It suggests; you decide. It works across all your projects and installs nothing into them.

## Make it yours

`~/.claude/clockwork-learn/config.json`, written by `init`:

| Key | What it is |
|---|---|
| `groups` | the kinds of mistake you care about, one sentence each |
| `rules` | optional: rules you want counted by name (`id`, `short`, `text`, `since`, `counts`, `notCounts`) |
| `trialMessages` | messages before a verdict (1,000) |
| `limits` | words for your rule files and for each note, and the note folders to watch |
| `exclude` | projects to leave out: a path or part of one. `status` names the folders each entry leaves out |
| `prices` | list prices with their date and source; check them now and then |

To take it to another computer, copy `config.json`. Leave `data/` behind: it quotes your sessions.

## What it can't tell you

- It sees only what you correct, not mistakes you never mention.
- Small effects stay invisible. The report says how large a drop your numbers can show.
- It does not know that one week held more design work than another.
- Judges differ. During a trial each count reads up to 900 messages from before the change again, and a judge that differs too much means reading the batches once more. If the new judge marks far more or fewer, or too few can be compared, the verdict can be "can't tell".
- That needs the old session files, and Claude Code deletes them after 30 days by default. Set `cleanupPeriodDays` to 90 in its settings while a change is on trial (every session's full text then stays on your disk that long), and count at least monthly.
- **Chance.** The biggest subject is often big partly by luck, and then drops by itself. Simulated with ten equally common subjects and no real change, about 1 in 6 trials still said "fewer: keep" with 1,000 messages before the change, and 1 in 4 with 500. Looking again and again adds to it.
- Counting uses tokens: agents read every new message, and what they read goes to your model provider like any conversation.

**Not proven yet:** no change has finished a trial with it.
