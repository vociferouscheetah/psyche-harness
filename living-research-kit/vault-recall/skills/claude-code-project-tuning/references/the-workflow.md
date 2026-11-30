# The workflow — the original brief, and how it was actually run

This skill exists because of a brief like the one below. The *shape* of the request is
reusable: it is a good template for auditing any agentic setup against its own history.
Swap in your own project names.

---

## The brief (template)

> Read through our development sessions for <project A>, <project B> and <project C> — the
> Claude Code sessions, development logs and commits — and look for the mistakes you made,
> especially the ones you made and repeated. Find the most common Claude Code mistakes, the
> ones that took a really long time to find the answer for, and the ones that keep recurring
> even when there is a rule for them (also check whether each rule should be universal or
> contextual).
>
> Also do a brief, high-level sentiment search online for what people complain about with
> LLMs for coding — code comments, verbosity, and especially the common mistakes the current
> Claude models make. Keep it to the last 6 months, because models improve quickly.
>
> Boris Cherny has said it can be useful to clear Claude's context, memory and markdown for a
> project, because sometimes the memory or CLAUDE.md is a hindrance and the model does better
> without it. Evaluate whether our own context, memory or rules ever tripped us up or led us
> in a wrong direction.
>
> Generate the report only, then a plan based on it (update memory, adjust config, add hooks,
> etc.). Save the findings and this brief into a skill. You can use up to 20 agents.

**Follow-up, mid-run — the correction that materially improved the audit:**

> Are the agents reading the Claude Code sessions themselves? Look for the failures that only
> show in the transcripts: a heredoc retried several ways, a script run again and again in the
> same failing form, a stray symbol that makes the compiler throw.

This was correct and it caught a real gap. The first pass mined **what the user said** and
**what Claude admitted** — both drawn from `type: "text"` blocks. It never touched
`tool_result` blocks with `is_error: true`, which is where every mechanical failure lives:
the heredocs, the compile errors, the retry loops. That correction added **891 failed tool
calls and 73 struggle loops** to the evidence base and produced the single strongest finding
in the report (memory → skill → hook, 28 → 0).

**Lesson worth carrying:** an audit of an agent that only reads prose will miss the half of
the failures that never became prose.

---

## How it was actually run

**Do not** point a generic web-research workflow at this. Half the task is local forensics
over gigabytes of JSONL and the canned research harnesses are web-only.

### Phase 0 — Scout inline (~10 min)

Map the terrain before spending an agent. Locate: project session dirs under
`~/.claude/projects`, every `CLAUDE.md`, `.claude/rules/`, `settings.json`, hooks, skills,
the memory dir, and the git repos. **Check transcript retention per project** — it silently
bounds what is knowable.

### Phase 1 — Build the digest (~15 min, and it pays for itself twentyfold)

1.8 GB of JSONL is unreadable by agents directly. `mine_sessions.py` reduces it to ~3 MB of
signal. Everything downstream reads the digest, not the transcripts, and drops back to the
raw JSONL only to verify a specific tag.

### Phase 2 — Fan out (18 agents)

Fourteen in parallel, then four cross-checkers behind a barrier:

| Agents | Job |
|--:|---|
| 8 | one per digest file — corrections, admissions, per project |
| 1 | git forensics across all repos |
| 1 | rule-surface audit (universal / contextual / dead / harmful) |
| 5 | web sentiment, last 6 months, one angle each |
| 1 | **rule-violation matching** — mistakes that happened despite a rule |
| 1 | **context-harm audit** — where following the context was wrong |
| 2 | adversarial verification, split over the finding list |

The barrier before the cross-checkers is genuinely required: rule-violation matching needs
the *complete* rule catalogue and the *complete* findings list to intersect them.

### Phase 3 — Mechanical wave (5 agents)

Added after the user's correction: shell/quoting forensics, build/compile forensics, harness
friction, struggle-loop taxonomy, and a bulk census of the largest error file.

### Phase 4 — Synthesis in the main loop

Do not delegate the report. By this point the orchestrator has read enough first-hand — the
CLAUDE.md structure, the terse corrections, the hook timeline — to judge which agent findings
are load-bearing and which are inflated.

---

## Schema notes

Force structured output. The fields that earned their place:

- `rule_existed` — quote the rule verbatim, or `"none"`. This is what makes Step 3 possible.
- `occurrences` + `date_span` — a pattern that recurs over 30 days is a different problem
  from three hits in one session.
- `evidence[]` as `{tag, quote}` where `tag` is `[project|session|Lline|timestamp]` — makes
  every claim checkable against the raw transcript.
- `guard` / `fix_type` — forces each finding to name its remedy, which is what turns a
  findings list into a plan.

## Cost

~23 agents, roughly 90 minutes wall-clock, over 178 session files / 693 commits / 100 web
sources. The digest step is the reason it fits at all.
