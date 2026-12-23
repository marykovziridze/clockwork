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
| `exclude` | parts of project folder names to leave out |
| `prices` | list prices with their date and source; check them now and then |

To take it to another computer, copy `config.json`. Leave `data/` behind: it quotes your sessions.

## What it can't tell you

- It sees only what you correct, not mistakes you never mention.
- Small effects stay invisible. The report says how large a drop your numbers can show.
- It does not know that one week held more design work than another.
- Judges differ. Each count reads about 300 earlier messages again; if the new judge marks far more or fewer, the verdict can be "can't tell".
- Claude Code deletes session files after 30 days by default (`cleanupPeriodDays`), so count at least monthly.
- Counting uses tokens: agents read every new message.

**Not proven yet:** no change has finished a trial with it.
