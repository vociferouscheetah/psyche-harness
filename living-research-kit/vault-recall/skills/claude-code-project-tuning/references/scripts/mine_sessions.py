"""Mine Claude Code session transcripts for evidence of repeated mistakes.

Turns gigabytes of session JSONL into a few megabytes of signal, in one pass:

  <group>-corrections.txt  user turns pushing back on Claude
  <group>-terse.txt        the SHORT ones — unmistakably the user's own voice
  <group>-admits.txt       assistant turns admitting error
  <group>-errors.txt       every failed tool call, paired to the call that caused it
  <group>-struggles.txt    runs of >=2 CONSECUTIVE failures on one target = a stuck loop
  SUMMARY.md               counts per group and per failure class

Usage:
    python mine_sessions.py OUTDIR [--root PROJECTS_DIR] [--group NAME=dir1,dir2 ...]

With no --group, each project directory under PROJECTS_DIR becomes its own group.
Default PROJECTS_DIR is ~/.claude/projects.
"""
import argparse, collections, glob, json, os, re, sys

# ---------------------------------------------------------------- patterns

CORRECTION = re.compile(
    r"\b(no,|nope|wrong|incorrect|that'?s not|not what|you (keep|always|still|already|just|never|didn'?t|broke|removed|deleted|ignored|forgot))"
    r"|\b(i (already|just) (told|said|asked))|\b(stop|revert|undo|rollback)\b"
    r"|\b(again\?|still (broken|failing|not|doesn'?t|wrong))|\bwhy did you\b|\bwhy are you\b"
    r"|\bdon'?t (do|use|add|write|create|make|touch|change)\b|\bdidn'?t work\b|\bbroke\b"
    r"|\bread the\b.*\b(rule|claude\.md|instruction)|\bas i said\b|\blike i said\b"
    r"|\byou were supposed to\b|\bthat'?s wrong\b|\bfix (it|this) properly\b"
    r"|\bover-?engineer|\btoo (verbose|many comments|much)\b|\bslop\b"
    r"|\bhallucinat|\bmade (that |it )?up\b|\bfabricat", re.I)

ADMIT = re.compile(
    r"you'?re (absolutely )?right|i apologi[sz]e|my (mistake|apologies|error)|i was wrong"
    r"|i (incorrectly|mistakenly|wrongly|falsely)|let me (fix|correct|revert)"
    r"|that was (wrong|incorrect|a mistake)|i should(n'?t| not) have|i missed (that|this)"
    r"|i (assumed|guessed) (wrong|incorrectly)|i didn'?t (actually|verify|check|read)", re.I)

# Ordered; first match wins.
CLASSES = [
    ("hook-blocked",        r"no-heredoc|PreToolUse:.*hook|blocked by classifier"),
    ("heredoc-quoting",     r"unexpected EOF|matching quote|here-?doc|unterminated (string|quote)"),
    ("bash-needs-approval", r"contains multiple operations|requires approval"),
    ("blocked-by-security", r"was blocked\. For security|path is protected|only concatenate files"),
    ("file-modified",       r"has been modified since read"),
    ("read-too-large",      r"exceeds maximum allowed (size|tokens)"),
    ("powershell-syntax",   r"ParserError|Unexpected token|Missing (closing|expression|argument)|is not recognized as|NativeCommandError"),
    ("edit-string-miss",    r"String to replace not found|not unique|Found \d+ matches"),
    ("file-not-read",       r"has not been read yet|must read the file"),
    ("cpp-compile",         r"\berror C\d{4}\b|LNK\d{4}|unresolved external|MSB\d{4}|CMake Error"),
    ("hlsl-shader",         r"error X\d{4}|ShaderMake|Failed to create a (compute |graphics )?pipeline|dxc"),
    ("shell-tool-syntax",   r"sed: -e|awk:|unknown command:|invalid option|usage:"),
    ("file-not-found",      r"No such file|cannot find the path|ENOENT|does not exist|Cannot find path"),
    ("python-node-error",   r"Traceback \(most recent|SyntaxError|ImportError|ModuleNotFoundError|ReferenceError|TypeError:"),
    ("model-unavailable",   r"temporarily unavailable|overloaded|529"),
    ("timeout",             r"timed out|timeout after"),
    ("permission-denied",   r"user doesn'?t want|denied|rejected|not allowed"),
    ("interrupted",         r"interrupted by user|aborted"),
    ("git-error",           r"^fatal:|CONFLICT|not a git repository"),
    ("nonzero-exit",        r"Exit code [1-9]"),
]


def classify(t):
    for n, p in CLASSES:
        if re.search(p, t, re.I | re.M):
            return n
    return "other"


# ---------------------------------------------------------------- helpers

def text_of(msg):
    c = msg.get("content")
    if isinstance(c, str):
        return c
    if not isinstance(c, list):
        return ""
    return "\n".join(b.get("text", "") for b in c
                     if isinstance(b, dict) and b.get("type") == "text")


def clean(t):
    t = re.sub(r"<system-reminder>.*?</system-reminder>", "", t, flags=re.S)
    t = re.sub(r"<local-command-[a-z]+>.*?</local-command-[a-z]+>", "", t, flags=re.S)
    t = re.sub(r"<command-(name|message|args)>.*?</command-\1>", "", t, flags=re.S)
    return t.strip()


def flat(x, cap=900):
    if isinstance(x, str):
        s = x
    elif isinstance(x, list):
        s = " ".join(b.get("text", "") if isinstance(b, dict) else str(b) for b in x)
    else:
        s = json.dumps(x) if isinstance(x, dict) else str(x)
    return " ".join(s.split())[:cap]


def cmd_of(inp):
    if not isinstance(inp, dict):
        return ""
    for k in ("command", "file_path", "pattern", "url", "prompt"):
        if k in inp:
            return flat(inp[k], 400)
    return flat(inp, 300)


def target_of(tool, inp):
    """A stable identity for 'the thing being worked on', for loop detection."""
    if not isinstance(inp, dict):
        return tool
    if tool in ("Edit", "Write", "Read", "NotebookEdit"):
        return os.path.basename(str(inp.get("file_path", "")))[:60]
    c = " ".join(str(inp.get("command", "")).split())
    if c:
        m = re.match(r"(?:cd\s+\S+\s*(?:&&|;)?\s*)?(\S+)", c)
        head = m.group(1) if m else c[:20]
        deep = re.search(r"([\w\-.]+\.(py|ps1|sh|js|mjs|cpp|hlsl|hlsli|h|md|json))", c)
        return (head + ":" + (deep.group(1) if deep else ""))[:60]
    return (str(inp.get("pattern", "")) or tool)[:60]


# skill-invocation banners and compaction notices are not user speech
NOISE = re.compile(r"^(Base directory for this skill|This session is being continued|Caveat:|<)", re.I)


# ---------------------------------------------------------------- main pass

def mine(group, dirs, root, out):
    users, corrs, terse, admits, errors, struggles = [], [], [], [], [], []
    cls = collections.Counter()
    nfiles = 0

    for d in dirs:
        base = os.path.join(root, d)
        if not os.path.isdir(base):
            continue
        for fp in sorted(glob.glob(os.path.join(base, "*.jsonl"))):
            nfiles += 1
            sid = os.path.basename(fp)[:8]
            uses, seq = {}, []
            try:
                fh = open(fp, "r", encoding="utf-8", errors="replace")
            except OSError:
                continue
            with fh:
                for ln, line in enumerate(fh, 1):
                    try:
                        o = json.loads(line)
                    except Exception:
                        continue
                    m = o.get("message")
                    if not isinstance(m, dict):
                        continue
                    ts = (o.get("timestamp") or "")[:16]
                    role = m.get("role")
                    tag = f"[{group}|{sid}|L{ln}|{ts}]"

                    t = clean(text_of(m))
                    if t and len(t) >= 3 and not NOISE.match(t):
                        if role == "user":
                            users.append(tag + " " + t[:2000])
                            if CORRECTION.search(t[:4000]):
                                corrs.append(tag + " " + t[:2000])
                                # short turns are the user's own voice, not pasted
                                # assistant prose from a cross-model workflow
                                if 8 <= len(t) <= 420:
                                    terse.append(tag + " " + " ".join(t.split()))
                        elif role == "assistant" and ADMIT.search(t[:3000]):
                            admits.append(tag + " " + t[:900])

                    for b in (m.get("content") if isinstance(m.get("content"), list) else []):
                        if not isinstance(b, dict):
                            continue
                        if b.get("type") == "tool_use":
                            uses[b.get("id")] = (b.get("name", "?"), cmd_of(b.get("input")),
                                                 target_of(b.get("name", "?"), b.get("input")))
                        elif b.get("type") == "tool_result":
                            tool, cmd, tgt = uses.get(b.get("tool_use_id"), (None, "", ""))
                            if not tool:
                                continue
                            err = bool(b.get("is_error"))
                            body = flat(b.get("content")) if err else ""
                            seq.append((ln, ts, tool, tgt, err, body))
                            if err and body:
                                k = classify(body + " " + cmd)
                                cls[k] += 1
                                errors.append(f"{tag} <{k}> TOOL={tool}\n  CMD: {cmd[:400]}\n  ERR: {body[:700]}")

            # consecutive failures on the same target, within 25 tool events
            bykey = collections.defaultdict(list)
            for i, e in enumerate(seq):
                bykey[(e[2], e[3])].append((i, e))
            for (tool, tgt), items in bykey.items():
                run = []
                for i, e in items:
                    if e[4]:
                        if run and i - run[-1][0] > 25 and len(run) >= 2:
                            struggles.append((group, sid, tool, tgt, run)); run = []
                        elif run and i - run[-1][0] > 25:
                            run = []
                        run.append((i, e))
                    else:
                        if len(run) >= 2:
                            struggles.append((group, sid, tool, tgt, run))
                        run = []
                if len(run) >= 2:
                    struggles.append((group, sid, tool, tgt, run))

    srows = []
    for g, sid, tool, tgt, run in sorted(struggles, key=lambda x: -len(x[4])):
        k = classify(" ".join(e[5] for _, e in run))
        srows.append(f"[{g}|{sid}|{run[0][1][1]}] <{k}> {tool} :: {tgt} — {len(run)} CONSECUTIVE FAILURES\n"
                     + "\n".join(f"    L{e[0]}: {e[5][:260]}" for _, e in run[:6]))

    for suffix, rows in (("user", users), ("corrections", corrs), ("terse", sorted(terse)),
                         ("admits", admits), ("errors", errors), ("struggles", srows)):
        with open(os.path.join(out, f"{group}-{suffix}.txt"), "w", encoding="utf-8") as fh:
            fh.write("\n\n".join(rows))

    return {"files": nfiles, "user": len(users), "corrections": len(corrs), "terse": len(terse),
            "admits": len(admits), "errors": len(errors), "struggles": len(struggles),
            "worst_chain": max([len(s[4]) for s in struggles], default=0), "classes": cls}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("outdir")
    ap.add_argument("--root", default=os.path.expanduser(r"~\.claude\projects"))
    ap.add_argument("--group", action="append", default=[],
                    help="NAME=dir1,dir2 — repeatable. Default: one group per project dir.")
    a = ap.parse_args()
    os.makedirs(a.outdir, exist_ok=True)

    if a.group:
        groups = {}
        for g in a.group:
            name, _, dirs = g.partition("=")
            groups[name] = [d.strip() for d in dirs.split(",") if d.strip()]
    else:
        groups = {d: [d] for d in sorted(os.listdir(a.root))
                  if os.path.isdir(os.path.join(a.root, d))}

    stats, grand = {}, collections.Counter()
    for name, dirs in groups.items():
        s = mine(name, dirs, a.root, a.outdir)
        if not s["files"]:
            continue
        stats[name] = s
        grand.update(s["classes"])
        print(f"{name}: files={s['files']} corrections={s['corrections']} terse={s['terse']} "
              f"admits={s['admits']} errors={s['errors']} struggles={s['struggles']} "
              f"worst-chain={s['worst_chain']}")

    with open(os.path.join(a.outdir, "SUMMARY.md"), "w", encoding="utf-8") as fh:
        fh.write("# Session mining summary\n\n")
        fh.write("| group | sessions | corrections | terse | admits | tool errors | struggle loops | worst chain |\n")
        fh.write("|---|--:|--:|--:|--:|--:|--:|--:|\n")
        for n, s in sorted(stats.items(), key=lambda kv: -kv[1]["errors"]):
            fh.write(f"| {n} | {s['files']} | {s['corrections']} | {s['terse']} | {s['admits']} "
                     f"| {s['errors']} | {s['struggles']} | {s['worst_chain']} |\n")
        fh.write("\n## Failure classes (all groups)\n\n| class | count |\n|---|--:|\n")
        for k, v in grand.most_common():
            fh.write(f"| {k} | {v} |\n")
    print("\nSUMMARY.md written to", a.outdir)


if __name__ == "__main__":
    main()
