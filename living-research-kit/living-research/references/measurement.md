# Measurement — two zero-token signals and one shelved test

The subjective signal is inverted: a memory system that feels great may be doing nothing, and the
owner cannot tell from the inside. The first version of this system measured itself with sixteen
hand-scored questions and a secret answer key. It was scored twice and then never, because the cost
sat on the owner, and its own run logs leaked the key. What replaced it costs nothing and runs from
real work.

## 1. The usage line: one per session

A stop hook (runs once when a session ends) reads the session's transcript once and writes one line:

```
<date>  <session>  <project>  <prompts>  <surfaced>  <opened>  <surfaced_then_opened>  <opened_and_surfaced>
```

- `surfaced`: distinct paths the recall hook put in front of the model during the session.
- `opened`: distinct files the model read (read tool, plus grep and glob targets).
- `surfaced_then_opened`: how many pointers were actually followed. **This is the number.** Over
  weeks, its ratio to `surfaced` says whether recall is saving re-search or just costing 350 tokens.
- `opened_and_surfaced`: of the files the model opened, how many had been pointed at first. Its ratio
  to `opened` says how much of what the session needed the hook already knew.

About a hundred bytes per session. Nothing per tool call. Never a model.

The hook's stdin carries the transcript path; print its keys once before writing the counter, and
print one transcript line, because formats drift. Pointers are recognisable in the transcript by the
hook's own header text; reads are tool calls with a file path input.

Sketch (Node, for a harness whose hooks are shell commands reading JSON on stdin; untested starting point):

```js
#!/usr/bin/env node
// Stop hook: one usage line per session. Always exits 0.
const fs = require("fs"), path = require("path");
const LOG = path.join(process.env.VAULT || ".", "99-Meta", "logs", "recall-usage.log");
const HEADER = "Possibly-relevant notes from the vault"; // the recall hook's own header text
let input = ""; process.stdin.on("data", d => input += d).on("end", () => {
  try {
    const { session_id, transcript_path, cwd } = JSON.parse(input || "{}");
    const lines = fs.readFileSync(transcript_path, "utf8").split("\n");
    const surfaced = new Set(), opened = new Set(); let prompts = 0;
    for (const l of lines) {
      let m; try { m = JSON.parse(l); } catch { continue; }
      const content = (m.message && m.message.content) || [];
      if (m.type === "user" && !Array.isArray(content)) prompts++;
      const text = typeof content === "string" ? content : JSON.stringify(content);
      if (text.includes(HEADER))
        for (const p of text.match(/^- ([^\n\\"]+\.md)/gm) || []) surfaced.add(p.slice(2).trim());
      if (Array.isArray(content)) for (const b of content)
        if (b.type === "tool_use" && b.input && (b.input.file_path || b.input.path))
          opened.add(String(b.input.file_path || b.input.path).replace(/\\/g, "/"));
    }
    const norm = s => s.toLowerCase().replace(/^.*?(raw|wiki|ethos|\+inbox)\//, "$1/");
    const o = new Set([...opened].map(norm)), s = new Set([...surfaced].map(norm));
    const followed = [...s].filter(p => o.has(p)).length;
    const known = [...o].filter(p => s.has(p)).length;
    fs.appendFileSync(LOG, [new Date().toISOString().slice(0, 10), session_id, path.basename(cwd || ""),
      prompts, s.size, o.size, followed, known].join("\t") + "\n");
  } catch (e) { /* never block the session */ }
  process.exit(0);
});
```

## 2. The slate check: on change only

A file of twenty real development prompts, each with the set of paths any one of which should be in
the slate's top five. No answers, so nothing to leak. Kept in the machinery folder with an extension
the index does not read.

```json
{"prompt": "the second retry fires too early after a timeout", "expect": ["Raw/papers-text/author2015-exponential-backoff/", "Wiki/sessions/2026-09-01-"]}
```

The check prints hits out of twenty and, per miss, the prompt and what surfaced instead. It runs when
the index script or the hook changes, when a corpus lands (pages, a mirrored folder, a backlog of
session notes), and once at the end of every distillation. Never nightly. A change that lowers the
number does not ship.

This is what makes the two hook improvements safe to try: vocabulary-restricted seeds and task terms
from the working set are each measured against the same twenty prompts before and after.

## 3. The lift test: shelved, one use

A paired headless test: the same questions answered by a cold agent with and without a corpus
visible, scored deterministically (expected source opened or cited; must-contain literals present;
any read of the question file is a fail), reads counted, the model pinned and recorded so arms are
comparable. A judge model is optional and off by default.

It is worth running exactly once, to decide whether paper cards earn their tokens over pages alone.
It is not a standing instrument: it costs model runs, and the usage line already answers the
standing question from real work. Questions and expected answers live outside the vault, and the
test's own outputs are treated as part of the key.

## 4. What was dropped and why

| Dropped | Why |
|---|---|
| hand-scored regression questions | never scored after the second run; the cost sat on the owner |
| a secret answer key | leaked twice: into the index as its own top hit, and into run logs |
| a judge model by default | the deterministic checks answer the question; the judge is a cost |
| nightly checks | noise; a check belongs to a change |
| per-tool-call logs | megabytes nobody reads; one line per session is the signal |
