#!/usr/bin/env python3
"""Mechanical evidence check for a vault's Wiki/: the receipt lint. Report only.

A vault-shaped wrapper around the MIT checker vendored at vendor/check_evidence.py
(origin: the karpathy-llm-wiki skill). The vendored checker assumes a lowercase raw/ tree
of .md files and resolves links with Path.is_file(). This wrapper keeps its parsing,
candidate extraction and containment logic and re-implements three things:

1. Capitalised Raw/ and Wiki/ directories.
2. Raw sources may be .json, .html, .txt, .csv, .yaml as well as .md.
3. Casing is checked component by component against real directory listings, never by
   stat(), because a link whose casing is wrong passes on Windows and 404s on a
   case-sensitive checkout.

WHAT IT CHECKS
(a) Every `> Raw:` link in every Wiki article resolves on disk with exact casing, any
    extension. Links escaping Raw/ are errors: evidence lives in the immutable tree.
(b) Source fidelity: high-signal literals in each article (numbers with units or 4+
    digits, ISO dates, quotes of 15+ characters) must appear verbatim in the text of
    that article's linked raws. Suspects are candidates for human judgment, not verdicts.
(c) Inventory: raw files no article references.

STANDING EXCEPTIONS: articles allowed to carry no Raw field are listed in
evidence-exceptions.txt next to this script, one `<vault-relative path or glob><TAB><reason>`
per line. Two are built in: Wiki/sessions/session-index.md (machine-written from
transcripts outside the vault) and Wiki/sessions/live/*.md (a live feed, if your setup
has one). Notes whose provenance is a receipted class with receipts outside the vault
(`measured`, `owner-ruled`) are reported as such, not as errors.

Usage:
    python check_wiki_evidence.py [vault-root] [article ...]
    --md-only     restrict the fidelity haystack to .md raws
    --inventory   list unreferenced raw files individually (default: counts)

Vault root defaults to VAULT_PATH, else the vault this script lives in. The exit code
carries no information; the report is the interface.
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import re
import sys
from fnmatch import fnmatch
from pathlib import Path
from urllib.parse import unquote

SKILL_CHECKER = Path(
    os.environ.get("WIKI_CHECKER",
                   str(Path(__file__).resolve().parent / "vendor" / "check_evidence.py")))

WIKI_DIR = "Wiki"
RAW_DIR = "Raw"
SKIP_FILES = {"index.md", "log.md"}
RECEIPTED_OUTSIDE_RAW = ("measured", "owner-ruled")

BUILTIN_EXCEPTIONS = [
    ("Wiki/sessions/session-index.md", "machine-written from transcripts outside the vault"),
    ("Wiki/sessions/live/*.md", "live session feed, machine state, not knowledge"),
]


def load_exceptions() -> list[tuple[str, str]]:
    path = Path(__file__).resolve().parent / "evidence-exceptions.txt"
    rules = list(BUILTIN_EXCEPTIONS)
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            pattern, _, reason = line.partition("\t")
            rules.append((pattern.strip(), reason.strip() or "listed in evidence-exceptions.txt"))
    return rules


EXCEPTIONS = load_exceptions()


def no_raw_reason(rel: str) -> str | None:
    for pattern, reason in EXCEPTIONS:
        if rel == pattern or fnmatch(rel, pattern):
            return reason
    return None


RAW_LINK_RE = re.compile(r"\]\(\s*(?:<([^>]+)>|([^)\s]+))\s*\)")
RAW_FIELD_RE = re.compile(r"^>\s*Raw:", re.IGNORECASE)
TEXT_SUFFIXES = {".md", ".json", ".html", ".htm", ".txt", ".csv", ".yaml", ".yml"}


def load_skill_checker():
    if not SKILL_CHECKER.is_file():
        sys.exit(f"checker not found at {SKILL_CHECKER}\n"
                 "restore vendor/check_evidence.py, or set WIKI_CHECKER to another copy")
    spec = importlib.util.spec_from_file_location("_check_evidence", SKILL_CHECKER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ce = load_skill_checker()


# (a) link extraction and exact-casing resolution

def raw_links_of(article_text: str) -> list[str]:
    links: list[str] = []
    for line in ce.parse_document(article_text).header:
        if RAW_FIELD_RE.match(line.strip()):
            for angle, bare in RAW_LINK_RE.findall(line):
                target = (angle or bare).strip()
                if target and not target.startswith(("http://", "https://", "#", "mailto:")):
                    links.append(unquote(target))
    return links


def resolve_exact(base: Path, relative: str) -> tuple[Path | None, str | None]:
    current = base.resolve()
    parts = [p for p in Path(relative.replace("\\", "/")).parts if p not in (".",)]
    for part in parts:
        if part == "..":
            current = current.parent
            continue
        try:
            entries = os.listdir(current)
        except OSError:
            return None, f"cannot list {current}"
        if part in entries:
            current = current / part
            continue
        lowered = {e.lower(): e for e in entries}
        actual = lowered.get(part.lower())
        if actual is None:
            return None, f"no such path component {part!r} under {current}"
        return None, (f"case mismatch: link says {part!r}, disk has {actual!r} "
                      f"(breaks on a case-sensitive checkout)")
    return current, None


def check_links(article: Path, root: Path) -> tuple[list[Path], list[str]]:
    text = article.read_text(encoding="utf-8")
    links = raw_links_of(text)
    raw_root = (root / RAW_DIR).resolve()
    resolved: list[Path] = []
    errors: list[str] = []
    for link in links:
        target, error = resolve_exact(article.parent, link)
        if error:
            errors.append(f"unresolvable Raw link: {link}: {error}")
            continue
        if not target.is_relative_to(raw_root):
            errors.append(f"Raw link escapes {RAW_DIR}/: {link}")
        elif not target.is_file():
            errors.append(f"Raw link is not a file: {link}")
        else:
            resolved.append(target)
    return resolved, errors


# (b) fidelity

def md_source_text(path: Path) -> str:
    """A raw .md file's evidence text: everything except its metadata header.

    Not ce.source_content: that drops fenced code blocks, and in a raw file a fence is
    still source text (pasted prompts, configs, extracted code). Only the collection
    header (Source / Collected / Published) is removed, so bookkeeping dates cannot
    false-pass a claim.
    """
    lines = ce.read_text(path).splitlines()
    out: list[str] = []
    state = "before_title"
    for line in lines:
        stripped = line.strip()
        if state == "before_title":
            out.append(line)
            if line.startswith("# "):
                state = "after_title"
        elif state == "after_title":
            if not stripped:
                continue
            if stripped.startswith(">"):
                state = "header"
                continue
            out.append(line)
            state = "body"
        elif state == "header":
            if stripped.startswith(">"):
                continue
            out.append(line)
            state = "body"
        else:
            out.append(line)
    return ce.normalize("\n".join(out))


def haystack_for(path: Path, md_only: bool) -> tuple[str | None, str | None]:
    suffix = "".join(path.suffixes[-1:]).lower()
    if suffix == ".md":
        try:
            return md_source_text(path), None
        except (UnicodeDecodeError, OSError) as exc:
            return None, f"unreadable: {path.name} ({exc.__class__.__name__})"
    if md_only:
        return None, f"non-.md raw excluded by --md-only: {path.name}"
    if suffix not in TEXT_SUFFIXES:
        return None, f"non-text raw skipped: {path.name}"
    try:
        return ce.normalize(ce.read_text(path)), None
    except (UnicodeDecodeError, OSError) as exc:
        return None, f"unreadable: {path.name} ({exc.__class__.__name__})"


def check_article(article: Path, root: Path, md_only: bool):
    text = article.read_text(encoding="utf-8")
    rel = article.resolve().relative_to(root).as_posix()
    resolved, errors = check_links(article, root)
    notes: list[str] = []

    if not raw_links_of(text):
        reason = no_raw_reason(rel)
        if reason:
            return [], [], [f"no Raw field: standing exception ({reason})"]
        prov = re.search(r"^provenance:\s*(\S+)", text, re.MULTILINE)
        if prov and prov.group(1) in RECEIPTED_OUTSIDE_RAW:
            return [], [], [f"no Raw field: receipted class ({prov.group(1)}; receipts are "
                            f"commits, gates or rulings outside the vault)"]
        header = ce.parse_document(text).header
        if any(ce.ARCHIVED_RE.match(line.strip()) for line in header):
            return [], [], ["archive page: no Raw field expected"]
        return [], ["article has no Raw field"], []

    haystacks: list[str] = []
    for path in resolved:
        text_body, reason = haystack_for(path, md_only)
        if text_body is None:
            notes.append(reason)
        else:
            haystacks.append(text_body)

    suspects: list[str] = []
    if haystacks:
        for candidate in ce.extract_candidates(text):
            candidate = ce.Candidate(candidate.kind, ce.normalize(candidate.value))
            if not any(ce.contains(hay, candidate) for hay in haystacks):
                suspects.append(f"[{candidate.kind}] {candidate.value}")
    elif resolved:
        errors.append("no searchable raw text: every linked raw was skipped or unreadable")
    return suspects, errors, notes


# inventory

def iter_articles(wiki_dir: Path):
    for path in sorted(wiki_dir.rglob("*.md")):
        if path.relative_to(wiki_dir).as_posix() not in SKIP_FILES:
            yield path


def unreferenced_raws(root: Path) -> list[str]:
    raw_dir = root / RAW_DIR
    if not raw_dir.is_dir():
        return []
    referenced = set()
    for article in iter_articles(root / WIKI_DIR):
        resolved, _ = check_links(article, root)
        referenced.update(p.resolve() for p in resolved)
    disposed = {p.lower() for p in ce.no_material_paths(root / WIKI_DIR / "log.md")}
    missing = []
    for path in sorted(raw_dir.rglob("*")):
        if not path.is_file() or path.name == ".gitkeep":
            continue
        rel = path.relative_to(root).as_posix()
        if path.resolve() not in referenced and rel.lower() not in disposed:
            missing.append(rel)
    return missing


def main(argv: list[str]) -> int:
    default_root = os.environ.get("VAULT_PATH") or str(Path(__file__).resolve().parents[2])
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("root", nargs="?", default=default_root)
    parser.add_argument("articles", nargs="*")
    parser.add_argument("--md-only", action="store_true")
    parser.add_argument("--inventory", action="store_true")
    args = parser.parse_args(argv[1:])

    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace", newline="\n")
    except (AttributeError, OSError):
        pass

    root = Path(args.root).resolve()
    wiki_dir = root / WIKI_DIR
    if not wiki_dir.is_dir():
        print(f"no {WIKI_DIR}/ directory under {root}")
        return 1

    if args.articles:
        articles = []
        for arg in args.articles:
            path = Path(arg)
            if not path.is_absolute():
                path = root / path
            if not path.is_file():
                print(f"warning: article not found: {arg}", file=sys.stderr)
                continue
            articles.append(path)
    else:
        articles = list(iter_articles(wiki_dir))

    results = {a: check_article(a, root, args.md_only) for a in articles}

    def label(path: Path) -> str:
        try:
            return path.resolve().relative_to(root).as_posix()
        except ValueError:
            return str(path)

    print(f"# Wiki evidence check: {root}")
    print(f"({len(articles)} article(s); haystack = "
          f"{'.md raws only' if args.md_only else 'all text raws'})\n")

    print("## Evidence errors (Raw link resolution, exact casing, missing Raw field)")
    link_errors = 0
    for article, (_, errors, _) in results.items():
        if errors:
            print(f"\n{label(article)}")
            for error in errors:
                print(f"- {error}")
                link_errors += 1
    if link_errors == 0:
        print("(none)")

    print("\n## Fidelity suspects")
    suspects = 0
    for article, (misses, _, _) in results.items():
        if misses:
            print(f"\n{label(article)}")
            for miss in misses:
                print(f"- {miss}")
                suspects += 1
    if suspects == 0:
        print("\n(none)")

    print("\n## Standing exceptions and coverage notes")
    notes = 0
    by_pattern: dict[str, int] = {}
    for article, (_, _, article_notes) in results.items():
        rel = label(article)
        pattern = next((p for p, _ in EXCEPTIONS if "*" in p and fnmatch(rel, p)), None)
        if pattern:
            by_pattern[pattern] = by_pattern.get(pattern, 0) + 1
            notes += 1
            continue
        if article_notes:
            print(f"\n{rel}")
            for note in sorted(set(article_notes)):
                print(f"- {note}")
                notes += 1
    for pattern, count in sorted(by_pattern.items()):
        reason = dict(EXCEPTIONS)[pattern]
        print(f"\n{pattern}: {count} article(s)")
        print(f"- no Raw field: standing exception ({reason})")
    if notes == 0:
        print("(none)")

    print("\n## Unreferenced raw files")
    orphans = unreferenced_raws(root)
    if args.inventory:
        for path in orphans:
            print(f"- {path}")
        if not orphans:
            print("(none)")
    else:
        buckets: dict[str, int] = {}
        for path in orphans:
            bucket = path.rsplit("/", 1)[0]
            buckets[bucket] = buckets.get(bucket, 0) + 1
        for bucket, count in sorted(buckets.items()):
            print(f"- {bucket}/: {count} file(s)")
        if not orphans:
            print("(none)")
        else:
            print("  (--inventory lists them individually)")

    print(f"\n## Summary\n{link_errors} raw link error(s), {suspects} fidelity suspect(s), "
          f"{len(orphans)} unreferenced raw file(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
