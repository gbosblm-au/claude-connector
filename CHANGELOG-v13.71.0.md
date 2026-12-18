# claude-connector 13.71.0

Companion: ts-client-gateway 5.305.0 (attach EPUB and MOBI) and Gateway
Service 2.444.0 (stores `mobi` as a source format). Request: Brian, Fri
2026-12-18, "add support to attach EPUB and MOBI type files to tenax", ruled
"Attach and read" for MOBI.

## Deploying

`scripts/book_extract.py` is the runtime file that matters. **Copy it to the
connector volume** (`SCRIPTS_DIR`, `/data/skill/ava/scripts` by default), as
with earlier versions of the script: script_execute runs the copy on the
volume, not the one in the repository. There is no new dependency: the MOBI
reader uses the Python standard library only. `src/server-http.js` changes one
list entry (below) and needs the ordinary redeploy.

## A correction to what I told Brian before building

I said the connector refuses `.mobi` uploads. It does not. Since 13.29.0 the
upload route refuses only the executable denylist and reports
`UPLOAD_ALLOWED_EXTS` as known types without enforcing it
(`uploadExtensionAllowed`), so a `.mobi` was already stored. What did not
work was reading it: `book_extract.py` took any extension it did not know as
plain text, and would have stored a MOBI's compressed binary as prose.

## Changes

### `scripts/book_extract.py`, `extract_mobi`

**How the file is read:**

- **The container.** A MOBI is read as a Palm database. Record 0 holds the
  PalmDOC header (compression, text length, text record count, encryption)
  and, in a BOOKMOBI file, the MOBI header and EXTH. Records 1 to N hold the
  text.
- **Compression.** Uncompressed, PalmDOC (LZ77) and HUFF/CDIC are all read.
- **Trailing entries.** Each text record's trailing entries, named by the
  header's extra-data flags, are removed before decompression.
- **Encoding.** Text is decoded as the header says: UTF-8 (65001) or
  Windows-1252, with `errors="replace"` as for an EPUB.

**How the text is split:**

- **KF7 markup.** It is split at its page breaks (`<mbp:pagebreak/>`). Each
  part is a document, as an EPUB spine document is, and goes through the same
  `strip_html`. Short parts fold into the part before them; that rule
  (`fold_sections`) is lifted out of `extract_epub` unchanged.
- **Combination files** (KF7, then BOUNDARY, then KF8) are read from their
  KF7 part, the whole book as one linear stream.
- **KF8-only files** (format version 8) are split where each HTML file opens.
  A blank line is added after `</head>` so a file's `<title>` stays on its own
  line and does not run into the first word.
- **TEXtREAd** (plain PalmDOC) is read as text and split by the heading
  heuristic, unless it carries a `<body>`, in which case it is markup.

**Refusals, each by name:**

- **DRM.** An encrypted file (encryption type 1 or 2) is refused with the new
  error `drm_protected`. The gateway passes an extractor error's code and
  message through unchanged (`extractOnConnector`).
- **Damage.** A record table pointing outside the file, an unknown
  compression, an unreadable HUFF/CDIC table or a record that will not
  decompress is `unreadable_file`.

**Metadata and images:**

- **EXTH.** The EXTH title (503) and author (100) are reported as
  `source_meta.title_in_file` and `author_in_file`. They are never used in
  place of the title the caller gives.
- **Images.** With `--images`, a MOBI's images (`recindex` in KF7,
  `kindle:embed` in KF8) are counted and placed by the EPUB image path,
  through an adapter that names image records like archive members. The text
  is the same with or without `--images`.

**Detection and arguments:**

- **Recognising a MOBI.** A MOBI is known by its content: the Palm database
  type at bytes 60 to 67 (BOOKMOBI or TEXtREAd), so a `.azw`, `.prc` or
  misnamed file is read as a MOBI too. The `.mobi` extension maps to `mobi`.
- **`--format`.** It accepts `mobi`. `source_format` is `mobi`, and
  `margin_marking` is `not_applicable_format`.

### `src/server-http.js`

`.mobi` is added to `UPLOAD_EXT_DOCUMENTS`, the route's record of known types,
so the upload log no longer reports a MOBI as an unknown type. Nothing was
refused before and nothing is refused now.

### Tests

- **`src/tests/book-extract-mobi.test.js`** (12 tests). The books it runs on
  are built from nothing by `src/tests/fixtures/make_mobi_books.py`, using the
  standard library only, so no test skips.
- **`scripts/verify-mobi-mutations.mjs`** (26 mutations, 26 red).

## Verified against real MOBI files (not shipped)

The reader was run on twelve real files: the libmobi project's test samples
and the `mobi` package's demo book, none of them in this repository.

| File type | Result |
|---|---|
| PalmDOC, UTF-8 and Windows-1252 | read, no replacement characters |
| Uncompressed, and TEXtREAd | read |
| HUFF/CDIC | identical raw text to the uncompressed copy of the same book |
| KF8-only | read |
| Combination files with one and two boundaries | read |
| A dictionary of 5.17 million characters | read (705,216 words) |
| Two DRM samples | refused, `drm_protected` |
| Two samples under 200 characters of text | refused, `no_extractable_text` |

The HUFF/CDIC match is the evidence that the HUFF/CDIC decoder reads real
files. The encoder in the fixture generator only proves the decoder agrees
with itself.

EPUB output is byte-identical to 13.70.0 on the three EPUB fixtures that
`make_image_books.py` builds, with `--images describe`.

## Not done

- **KF8 indexes.** KF8 files are split at each `<html>`, not reassembled from
  their SKEL and FRAG indexes. The fragments are in reading order, so the text
  is too, but a file's skeleton shell stands before its content.
- **Images in TEXtREAd.** A TEXtREAd's images, if it has any, are not read.
- **The verifier's bytecode cache.** `scripts/mutation-verifier.mjs` does not
  stop Python writing bytecode in the scratch copy. A mutation that keeps a
  Python file's size, written within a second of the control run, runs the
  stale bytecode and reads green. One mutation here did exactly that; it was
  re-targeted to change the line's length. The verifier itself is not changed
  in this release.
