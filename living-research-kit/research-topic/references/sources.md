# Capture playbooks, per source type

Capture everything to `_raw/` as text before any worker runs. Workers read files. The live web
is for the capture step only, and for re-fetching one stub. Every captured file starts with a
line naming its source (`# SOURCE: <url or path>`), so provenance survives every later move.

## Documentation sites

1. Get the URL list: `sitemap.xml` if there is one; otherwise crawl the navigation one level
   from the docs root. Count pages by section.
2. Fetch each page through a readability converter to markdown, for example
   `defuddle parse "<url>" --md > _raw/docs/<section>__<page>.md`. Any tool that strips
   navigation and keeps headings, tables and code blocks works.
3. Keep image links in the markdown; workers fetch and view the ones in their assignment.
4. Rate-limit and respect robots. A docs site is usually a few hundred pages; capture takes
   minutes, not hours.
5. Assignment size: five to ten pages, grouped by the site's own sections. Node or API
   reference pages group by family, about fifteen per worker.

## Repositories

1. `git clone --depth 1 <url> _raw/repo/<name>` and record the commit hash in PLAN.md.
2. Workers read README, `docs/`, `examples/`, CHANGELOG, and the public headers or entry
   points. Cite as `[repo/path/file.ext@<short-hash> L<line>]`.
3. Do not ingest source code wholesale into notes. Notes describe behaviour and cite the file;
   a later session can open the file.
4. Issues and discussions worth capturing go through the forum playbook below.

## YouTube videos and playlists

1. List the playlist: `yt-dlp --flat-playlist -J "<playlist url>"` gives ids, titles, durations.
   Put the list in `_orchestration/PLAN.md` with one slug per video.
2. Per video, into `_raw/videos/<slug>/`: the video at a readable resolution for UI text (720p
   or better when panels matter), the captions (`--write-auto-sub --sub-lang en`), and the info
   json. If a `watch`-style skill or script exists in the harness, point its output directory
   here so nothing downloads twice.
3. Frames: extract at a timestamp list or at one frame per N seconds with ffmpeg into
   `frames/`, named by timestamp. Workers read every frame in batches, then re-run focused on
   dense spans. Dozens to a hundred frames per video is normal for software tutorials.
4. Assignment size: one video, or one 15-minute part of a long talk. Timestamps on every claim.
5. Caches are large; `_cache/` and `_raw/videos/*/download/` never mirror into the vault.

### When a video has no captions, or a page will not load

- **No captions:** download the audio and run a local speech-to-text model (Whisper or a
  faster-whisper build) to make the transcript yourself. Slower, free, and better than nothing.
- **Captions exist but the downloader is blocked:** open the video page in a browser the agent
  controls (Claude in Chrome, the desktop app's built-in browser, or a Playwright script) and read
  the transcript panel the site shows; save it to `_raw/videos/<slug>/transcript.txt`.
- **Transcript-only services:** several sites return a YouTube transcript as text for a URL; fine
  for a first pass, but keep the captions file from the downloader as the citable source when
  you can, since it carries timestamps.

## Pages that block the fetcher

Some sites return errors to automated fetchers, sit behind a login, render only with JavaScript,
or live in a chat app (Discord, Slack). A plain fetch gets nothing. The workaround is a browser the
agent drives inside your own logged-in session: Claude in Chrome, the desktop app's built-in
browser, or Playwright. The agent opens the page, reads it as text, scrolls, and saves what it
read to `_raw/` with the URL on the first line, exactly like a fetched page. Two rules: respect the
site's terms and your own access rights, and capture the pages in your inventory rather than
crawling a site wholesale. If a page cannot be reached at all, the worker says so in its report
instead of guessing at the content.

## Papers (arXiv, conference, journal)

1. Prefer the HTML version where it exists (arXiv serves one for most recent papers): convert
   to markdown with the readability tool. Otherwise the PDF: extract one text file per page
   (the living-research papers pipeline does this; any extractor with page numbers works). For
   equation-heavy papers, use an extractor that emits LaTeX, or the worker reads the PDF pages
   as images.
2. Also capture the supplemental material and the project page if there is code.
3. One worker per paper. The note: problem, method, the key equations as LaTeX with equation
   numbers and page, results with their tables, admitted limitations, relation to the owner's
   work, and a page map from topic to pages.
4. Citation: `[author2024 p.7 eq.12]`.

## Textbooks and long PDFs

1. Local PDF, extracted per page. Record the offset between PDF page index and printed page
   numbers once, in the note's header; every citation uses the PDF index.
2. One worker per chapter. The chapter note mirrors the book's own sections, reproduces
   definitions and tables, and ends with the exercises worth doing.

## Course material and lecture decks

Slides as PDF go through the textbook playbook with one deck per worker. Lecture recordings go
through the video playbook. The course's own assignments are captured verbatim and get their
own note on "what the assignment actually requires".

## Local information already on disk

The owner's own notes, earlier research folders, code documentation. Copy them into
`_raw/local/` with their original paths in the SOURCE line; never edit the originals. A
worker's job here is to reconcile: where local notes and official sources disagree, the note
says which is newer and why.

## Forums, issue trackers, chat communities

1. Export or scrape to text with dates and authors preserved (an issue tracker's API, a forum's
   print view, a chat export). One file per thread or per month of chat.
2. One worker per batch. The digest records each claim with its date and author, marks
   developer statements as such, and separates "how it works" from "how someone worked around
   it". Workarounds are labelled with the version they applied to.

## Web reports (search-driven, when a source list is not enough)

For a topic whose material is scattered, one worker runs a bounded search protocol: keep a
`seen.txt` of URLs already reported; search widely (20 to 30 queries over papers, blogs,
talks and release notes); consider at least 30 items; keep the 8 to 15 with substance (code,
equations, measurements, release notes with numbers) over announcements; read the best three in
full; write one report with every claim cited. Run it again months later and it only reports
what is new.

## What capture is not

Not a wholesale mirror of a site, a channel or a repository. The owner chose these sources
because they matter; the inventory in PLAN.md is the scope, and a worker that finds something
outside it notes the link and moves on.
