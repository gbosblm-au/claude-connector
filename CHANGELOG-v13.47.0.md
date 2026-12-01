# claude-connector 13.47.0

`margin_marking` on every extraction payload (WORK-ORDER-2026-12-01-01 R8).

Companion: Gateway Service 2.396.0, which records the marking as `books.margin_marking` (migration 0126).

## What changed

- **Every payload says whether the margin was looked for.** `scripts/book_extract.py` adds `margin_marking` to every extraction result:
  - `extracted` for a PDF, whose page geometry is read. A PDF with no margin item had none.
  - `not_applicable_format` for EPUB, plain and pasted text, which have no page geometry.

  Without the field, a stored book's empty margin reads as "no margin content was found" even when nothing looked.
- **A helper names the rule.** `margin_marking_for(fmt)` holds the rule, over `MARGIN_MARKING_BY_FORMAT` and `MARGIN_MARKING_NO_GEOMETRY`.
- **Error payloads are unchanged.** A payload refused before extraction (too little text) still has no `margin_marking`, as it has no chapters.

## The payload against 13.46.0

The 13.46.0 script and this one were run on eight fixtures:

- `born_digital.pdf`, `scanned.pdf`, `illustrated.epub`, `stripped.epub` and `text_only.epub` (from `make_image_books.py`);
- `plain.pdf`, `margins.pdf` and `sparse_head.pdf` (from `make_margin_books.py`).

Each was run without `--images`, with `--images count` and with `--images describe`. In all 24 runs the payloads were identical once `margin_marking` was removed from the 13.47.0 payload. No 13.46.0 payload carried the key. The 13.46.0 claim that "a book with no margin writes the payload it wrote before" now holds with that one key added (C-MARGIN-UNCHANGED, superseded in part).

## Files

- **`scripts/book_extract.py`:** the docstring, the constants, `margin_marking_for`, and the result key.
- **`src/tests/book-extract-margin.test.js`:**
  - C-MARGIN-UNCHANGED superseded in part: it now asserts `margin_marking: extracted` and no margin data keys.
  - C-MARGIN-MARKING added.
- **`scripts/verify-wo-2026-12-01-01-mutations.mjs`:** new, 4 of 4 red. `scripts/verify-wo-2026-11-30-02-mutations.mjs` still gives 13 of 13 red.
- **Version:** `package.json` and `package-lock.json`.
