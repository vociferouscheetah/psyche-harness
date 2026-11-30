# vendor/check_evidence.py

MIT licensed. Origin: the `karpathy-llm-wiki` skill's `scripts/check_evidence.py`
(Astro-Han), a mechanical evidence checker for a Karpathy-style LLM wiki. Vendored so the
receipt lint in this kit cannot break when a skill is moved or retired.

One local delta: `read_text()` tries UTF-8, falls back to cp1252 on `UnicodeDecodeError`,
and re-raises if the cp1252 result contains a NUL byte. Without the fallback, legacy-encoded
raw files are skipped and their articles report phantom fidelity suspects. Without the NUL
guard, a UTF-16 file would enter the haystack half NUL with no diagnostic, because cp1252
maps nearly every byte.

The wrapper `../check_wiki_evidence.py` imports this module and calls `read_text`,
`parse_document`, `extract_candidates`, `normalize`, `contains`, `Candidate`, `ARCHIVED_RE`
and `no_material_paths`. Re-vendoring from upstream without re-applying the delta breaks the
wrapper with an `AttributeError: read_text`.

The curly-quote regex is written with `“` / `”` escapes so the file stays pure
ASCII; behaviour is identical to the upstream literal characters.
