# Ethos — charters, proposals, ideas

The one surface where the owner rules. It replaces the decision queue that a first version of this
system grew and that the owner stopped reading. The lesson: put the human gate on a few charters,
never on volume. Small decisions live where they already live, in the project's progress log,
commit messages and code. The vault keeps knowledge and charters.

## 1. Charters

Five living documents in the owner's words, one per project plus one for how the owner and the
agent work together. `Ethos/<slug>.md`:

```markdown
---
title: <project> — charter
kind: charter
provenance: authored
verified: true
updated: <date>
---
## Principles
## Architecture conventions     # or Voice, Brand, Business for non-code charters
## Open ideas                   # filled from the idea box; cleared when a line above absorbs them
```

The working-together charter is where model rules, sub-agent allowances and budget preferences
live, so they stop being scattered across instruction files, memory and notes. Instruction files
get shorter as a result.

The index gives `Ethos/` the curated bonus, so a charter line surfaces in the hook when a prompt
touches it. Agents never edit `Ethos/`. They propose.

## 2. Proposals

Written by distillation when a run finds something that bears on a charter: a decision in a session,
a measurement that contradicts a convention, an idea the owner dropped. One drop per proposal:

```markdown
---
title: <the proposed change as a claim>
kind: proposal
charter: <slug>
anchor: <an exact existing line in the charter>
line: <the exact line to insert after the anchor>      # or remove: <exact line to delete>
receipt: <path, or session id and a verbatim quote>
date: <date>
---
<one paragraph of why>
```

A proposal without a receipt is not written. Applying one is exact-string surgery: the anchor must
match exactly once, the line must not already exist, a dry-run diff is shown, one log line is
appended before the file changes. Strike moves the drop to trash with a log line. The log is the
only record and it is enough.

## 3. Ideas

The owner's drops toward a project or toward "new":

```markdown
---
title: <the idea, one line>
kind: idea
project: <slug | new>
provenance: authored
date: <date>
---
<in the owner's words>
```

The next distillation reads open ideas and either writes a proposal or leaves them. The page lists
them until a charter line absorbs them or the owner strikes them.

## 4. The page

If a cockpit app exists, Ethos is one page in it, replacing the old queue page, with three regions
and nothing else:

1. **Charters** in full, rendered. Edit toggles a plain text editor over the file; save writes the
   file and one log line. Discuss dispatches an agent session briefed on that charter: open it, the
   owner wants to talk it through, propose edits as a diff, apply nothing without the owner's word.
2. **Proposals**, each showing the charter, the line and the receipt, with apply and strike.
3. **Ideas**: the box, and the open list with strike.

No counts, no queues, nothing that accumulates unless the owner put it there. If there is no cockpit
app, the same three things work as files: edit the charter in any editor, apply a proposal with the
surgery script, drop an idea as a file in the inbox.

## 5. The write contract

An app that sits over the vault may write through exactly three doors, and nothing else, ever:

1. **Inbox drops**, always with provenance frontmatter.
2. **The live-session feed**, written by the bridge alone, excluded from the index.
3. **The owner's hand through the UI**: save a charter, apply or strike a proposal, drop an idea.
   Every action appends one line to a log before the mutation.

The raw folders, the charters' bodies (except through door 3) and every protected file stay
untouchable by all three doors. The contract is checkable: only the modules behind those three
doors import a write primitive.

## 6. A review rhythm that is not a schedule

The owner runs distillation when it feels due, reads the run note, opens Ethos, applies or strikes,
drops ideas, edits a charter if a conversation changed their mind. Weekly is a good habit; skipping
three weeks costs nothing but a longer run. Nothing reminds, nothing nags, nothing expires except
transcripts, and those are backed up nightly for free.
