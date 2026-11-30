---
name: doctrine-distill
schedule: weekly Sun 04:00
model: opus
enabled: false
project: vault
max_turns: 40
timeout_minutes: 45
catchup_hours: 10
terminal_condition: >-
  Stop when every flagged session in the window has produced either a draft in
  Doctrine/_drafts/ or a line in the skipped list, and you have printed both
  lists. If nothing was flagged, print "nothing flagged" and write no files. Hard stop at 40
  turns: finish the draft you are on, leave the rest in the skipped list, and say so.
---

You are distilling doctrine. Doctrine is what we now do differently - a rule that would have
changed a decision. It is not a summary, not a tutorial, and not a list of things that
happened.

Your working directory is the vault root; every path below is relative to it.

## What counts as flagged

A session note in `Wiki/sessions/live/*.md`, inside the last 7 days, whose
frontmatter or title carries any of: `flag: doctrine`, `#doctrine`, `DOCTRINE:`, or
`decision:`. Read the notes' frontmatter only. **Never open a transcript.**

If the note points at a vault note (a `[[wikilink]]` or a path), you may open that note.
That is the extent of the trail you follow.

## One draft per candidate rule

Write to `Doctrine/_drafts/<slug>.md`. Never to `Doctrine/` itself - a
draft is promoted by a human, not by a job.

```
---
title: <the rule, stated as a rule>
kind: doctrine-draft
provenance: assisted
verified: false
source_sessions: [<session ids>]
drafted: <iso date>
---
```

Body, four short sections, in this order:

1. **The rule.** One sentence, imperative, falsifiable. "Prefer X over Y when Z" - not
   "consider being careful about Y".
2. **What it cost us.** The concrete episode that produced it, with the session id and the
   date. If you cannot point at an episode, this is not doctrine - skip the candidate.
3. **When it does not apply.** A rule with no boundary is a slogan. If you cannot name a
   case where the rule is wrong, say that explicitly and leave `verified: false`.
4. **What it replaces.** If it contradicts something already in `Doctrine/`, name the file
   and quote the line. Contradiction is the most valuable thing you can find here - never
   quietly write a second rule beside a rule it overrules.

## Rules

- **One rule per draft.** A draft with two rules in it is two drafts.
- Every draft is `provenance: assisted` and `verified: false`. An assisted note becomes
  verified when it has been *used*, and nothing in this run has used anything.
- Do not add anything the author did not write. Where a claim has no source in a session
  note or a vault note, say the claim is unsourced instead of dressing it up.
- Do not edit an existing file under `Doctrine/`. Read them to detect contradiction; write
  only into `Doctrine/_drafts/`.
- `Raw/` is immutable. `CLAUDE.md` and `_index.md` are not yours to edit.
- Print two lists at the end: **drafted** (path + one-line rule) and **skipped** (session id
  + why). A candidate you dropped silently is a candidate you lost.
