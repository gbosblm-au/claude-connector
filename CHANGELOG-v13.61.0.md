# claude-connector 13.61.0

WORK-ORDER-2026-12-14-01, revision 2, second pass (R9): R3 and R5. Previous
release: 13.60.0 (R1, R2, R4, R6, R7 and Part L).

**Deploy order (R9, P7).** Deploy only after 13.60.0 has been live and
measured: its first compile's pool and dropped ids (F2) and the R8 census.
Deploying both together would put R1 and R3/R5 in one measurement, which P7
forbids. No gateway change.

## R3: a keyword matches a whole token, never part of a longer word

- **What changed.** The keyword test in `layer1Score` kept its token arm. The
  bare substring arm (`queryLower.includes(kw)`) is replaced by
  `keywordAtTokenBoundary`, exported, which matches the keyword literally
  with no letter, digit or underscore on either side (Unicode-aware).
- **What it fixes (D1).** "art" no longer scores 2 on "start", "artist" or
  "party". "read" no longer scores on "already" or "thread".
- **Keywords that still match where they stand whole:**
  - multi-word keywords ("machine learning");
  - punctuated keywords ("follow-up", "c++");
  - keywords holding regular-expression characters.
- **A keyword that is not a string now scores nothing.** Until this release
  it threw, which failed the compile. `String(kw)` would instead have let a
  `null` match the word "null".
- **Unchanged:**
  - phrases keep substring matching (they are multi-word by definition);
  - regex and subjects are untouched (P5);
  - no constant moves (P1).
- **The effect on earned scores.** Fewer accidental matches means fewer
  modules reach 2, which admits, or 5, which protects. What protects is
  unchanged (P4); fewer modules meet the rule.

## R5: book_reading needs a reading object and a reading act

The wording Brian agreed (O1).

- **The two lists.** `BOOK_READING_OBJECT_TERMS` and `BOOK_READING_ACT_TERMS`
  are exported and frozen:
  - **object:** book, books, chapter, chapters, novel, novels, volume, memoir,
    manuscript, novella, audiobook;
  - **act:** read, reading, reread, re-read, listening to, finished,
    finishing, studying.
- **How it fires.** Both lists match on word boundaries, and neither alone
  fires the condition.
- **"author" is removed** from the terms.
- **The evidence (R4)** is `[ object, act ]`.
- **The other six conditions are unchanged.**
- **The five witnessed strings no longer fire, and promote no reading module
  (C7):** "read the file", "read this", "I have read the draft", "the author
  of the change" and "already done".
- **Cross-version check.** On the 14-compile probe, the only difference from
  13.60.0 is "please read the file". It no longer fires book_reading, so the
  two condition-promoted reading modules are not guaranteed or loaded.

## Tests

- **New: `src/tests/wo-2026-12-14-01-pass2.test.js` (11).**
- **CHANGED, each marked in the file:**
  - **wo-2026-12-14-01.** Three R4 tests used "read the file" as the witness
    that book_reading fired. They now use a reading object and act.
  - **always-load-census.** The hash pin names 13.61.0's skill-modular.js;
    skill-occupancy.js is unchanged.

## Mutation verifier

- **`scripts/verify-wo-2026-12-14-01-mutations.mjs` (CHANGED): 35 of 35
  red, controls green.**
  - The R4 span mutation moves to humour_production, because the
    book_reading line is now R5's.
  - Ten pass-2 mutations are added, covering R3, R5 and C7.
- **Every other verifier's output is identical to 13.60.0's.**

## Verification

**The full suite** (same runner as 13.60.0):

| | Files | Tests | Pass | Fail | Skipped |
|---|---|---|---|---|---|
| 13.59.0 | 98 | 1661 | 1603 | 41 | 17 |
| 13.60.0 | 99 | 1687 | 1629 | 41 | 17 |
| 13.61.0 | 100 | 1698 | 1640 | 41 | 17 |

- **+11 executed against 13.60.0**, all in the new file.
- **Every other file** has identical counts and identical failure names.
  The 41 failures are carried from 13.59.0.

## Acceptance criteria (second pass)

- **C5:** pinned in both directions, through the compile.
- **C7:** pinned. Each of the five strings is checked against the
  detector, the layer1 mandatory log line and modules_loaded.
- **C8:** pinned again.
- **C9 does not hold across this pass, by design.** A query that fired
  book_reading on "read" alone no longer promotes the reading modules.
  - The rules that protect are unchanged (P4).
  - Which modules meet them changes, which is R5's purpose.

## Not done here

- **R8, the census after 13.61.0.** It is Ava's to run on the first live
  compile.
- **Queued (carried from 13.60.0): `layer2TagWeb` scores an arrival from its
  first source.** It uses the first source it meets, not its highest.
