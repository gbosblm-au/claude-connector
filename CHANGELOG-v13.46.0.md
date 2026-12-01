# claude-connector 13.46.0

Work order: WORK-ORDER-2026-11-30-02, best-in-class retrieval on the Tenax platform. This release is the extractor half of **A5 (margin as a typed region)**.

Companion: Gateway Service 2.395.0, which stores each chapter's margin in `chapters.margin` and removes the margin the extractor could not see from the text it is given. Either can be deployed first:
- A gateway older than 2.395.0 ignores the new `margin` keys. It stores the body, which is now free of running heads, page numbers and margin stamps.
- 2.395.0 with an older extractor does its own text-level pass (running heads, page numbers, arXiv stamps). It cannot see page geometry, so it misses marginal terms and anything rotated.

## Deploying

`scripts/book_extract.py` is the only runtime file changed. **Copy it to the connector volume** (`SCRIPTS_DIR`, `/data/skill/ava/scripts` by default), as with earlier versions of the script. script_execute runs the copy on the volume, not the one in the repository. There is no new dependency: PyMuPDF is already in the image (Dockerfile).

## What changed in `scripts/book_extract.py`

**A PDF with no margin produces the same payload as 13.45.0, byte for byte.** This was checked on every existing fixture (`illustrated.epub`, `stripped.epub`, `text_only.epub`, `born_digital.pdf`, `scanned.pdf`) and on the new `plain.pdf`, with and without `--images count` and `--images describe`. Each pair of payloads had the same sha256.

The margin is now decided from each page's geometry, not from its text:

- **Side items.** A text line set wholly outside the body column is a margin item:
  - `marginal_term` for a horizontal line;
  - `rotated` for rotated text, such as an arXiv stamp running up the left edge.

  The body column is found from the page's own long lines (at least five lines of 30 or more characters, using the 10th and 90th percentile edges, with a 12 pt tolerance). When a page has any side item, its body is read through a clip rectangle on the column. Nothing in the margin is spliced into a sentence. A page with no side item is read exactly as before.
- **Band items.** A short line (at most 120 characters) in the top or bottom 6% of the page is a candidate:
  - It is a `page_number` when it is a bare Arabic number or a lower-case Roman numeral.
  - It is a `running_head` when its key (lower case, digits removed) recurs on three or more pages.
  - Anything else in the band stays in the body.

  A matched band line is removed from the page text once, at the first line equal to it.
- **Placement.** Each item carries a `position`: `page`, `region` (top, bottom, left or right) and `bbox`. It goes on the chapter whose text holds its page, matched by the page's opening 60 characters or, failing that, 60 characters from the middle of the page. A page that opens with a heading the split turns into a chapter title is still placed this way.
- **What the extractor cannot place, it names.** Items it cannot place are listed in `margin_unassigned`, never dropped.
- **New payload keys,** added only when a margin was found:
  - each chapter's `margin`;
  - `margin_unassigned`;
  - `margin_summary` (`items`, `by_kind`, `unassigned`).

  The working list is removed from `source_meta` before the payload is written.

## Tests

New: `src/tests/book-extract-margin.test.js`, with five cases (C-MARGIN-OUT, -SUMMARY, -UNCHANGED, -RECUR, -UNITS). They drive the shipped script on PDFs built from nothing by `src/tests/fixtures/make_margin_books.py`:
- `margins.pdf`: five pages, each with a running head, a page number and a marginal term, and a rotated arXiv stamp on page 1;
- `plain.pdf`: body text only;
- `sparse_head.pdf`: a band line on two pages only, and page numbers on all four.

The test skips, and says why, if PyMuPDF is missing. `npm run test:book-extract-margin` runs it alone.

`scripts/verify-wo-2026-11-30-02-mutations.mjs` shows each pin can fail: 13 mutations, 13 red. The list is in DELIVERY-v13.46.0.json.

## Full suite

Runner: `node --test --test-timeout 60000 src/tests/*.test.js` (the Connector suite step of .github/workflows/ci.yml), plus each file run alone for per-file counts.

| | files | tests | pass | fail | skipped |
|---|---|---|---|---|---|
| before (the attached 13.45.0, unmodified) | 73 | 1392 | 1348 | 43 | 1 |
| after (this tree) | 74 | 1397 | 1353 | 43 | 1 |

The executed count rose by 5, all of them in the new file. Every other file's executed, pass, fail and skipped counts are identical before and after. The 43 failures are the same tests by name before and after (the upload gate, voice routes, module intake and ledger, memory capacity, skill audit and others). None of them touches `book_extract.py`.
