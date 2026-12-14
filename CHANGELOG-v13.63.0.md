# claude-connector 13.63.0

WORK-ORDER-2026-12-14-02, Part C, C-R4 and C-R5. Previous release: 13.62.0.
No gateway change.

**Deploy only after 13.62.0 has been measured on compiles of its own (D-R1,
Part H).** This is the only selection change in the order, and it ships
alone. Take the census (C-R6) before deploying it, so it is taken on
compiles that carry none of Part C's changes.

## C-R4: phrases and subjects match at token boundaries

- **What changed.** In `layer1Score`, phrases (3 points) and subjects (1
  point) match through `keywordAtTokenBoundary`, the rule keywords have used
  since 13.61.0: the text, literally, with no letter, digit or underscore on
  either side. Until this release both were bare substrings.
- **What it fixes.** A one-word phrase "art" scored 3 on "start", over the
  admission threshold on its own, where the keyword "art" scored 0.
- **The non-string guard now covers phrases and subjects.** A phrase or
  subject that is not a string scores nothing. Before, it threw and failed
  the compile.
- **The stated cost.** A phrase no longer matches inside a longer word, so
  "quarterly report" does not score on "quarterly reports". Multi-word,
  punctuated and mixed-case text still matches where the phrase stands
  whole.
- **Unchanged:**
  - keywords (13.61.0);
  - regex, which still matches inside a word (C-R9);
  - every constant (P4).

## C-R5: the acceptance test

**The test.** The false-positive set is asserted against all three inputs:
keyword, phrase and subject.
- **"art"** must not score on "start the build", "the artist" or "party
  time", and must score on "the art of the deal".
- **"read"** must not score on "already done" or "reply in the thread", and
  must score on "read this".

**It fails on the code before this release.** The same file run against
13.62.0 fails 4 of 6. The two that pass there are the preservation tests:
whole multi-word matches still score, and regex is unchanged.

## Tests

- **New: `src/tests/wo-2026-12-14-02-pass2.test.js` (6).**
- **CHANGED, reconciled by name:**
  - **wo-2026-12-14-01-pass2.** "R3: phrases keep substring matching (they
    are multi-word by definition)" becomes "R3 (CHANGED 13.63.0): a phrase
    scores where it stands whole, and not inside a longer word". It is the
    same test count (14 names).
  - **always-load-census.** The hash pin names 13.63.0 for skill-modular.js;
    skill-occupancy.js is unchanged.

## Mutation verifier

**`scripts/verify-wo-2026-12-14-02-mutations.mjs` (CHANGED): 31 of 31 red,
controls green.** It adds five mutations: phrase and subject back to
substrings, a phrase matching inside a word, and each non-string guard
removed. Every other verifier's output is identical to 13.62.0's.

## Verification

**The full suite** (one process per test file):

| | Files | Tests | Pass | Fail | Skipped |
|---|---|---|---|---|---|
| 13.62.0 | 101 | 1720 | 1662 | 41 | 17 |
| 13.63.0 | 102 | 1726 | 1668 | 41 | 17 |

- **+6 executed**, all in the new file.
- **Every other file** has identical counts and identical failure names.
- **No existing test depended on substring phrases or subjects**, except the
  one renamed above.

## Acceptance

| ID | Status | Evidence |
|---|---|---|
| C-R4 | Met | Token boundaries and the non-string guard for phrases and subjects; tests and mutations |
| C-R5 | Met | The false-positive set against keyword, phrase and subject; 4 of 6 red on 13.62.0 |
| D-R1 | Met | Ships alone, after 13.62.0 |
| P4 | Met | DISPATCH_CONSTANTS unchanged, tested |

## Effect on what loads

Fewer modules reach 2 (admitted) or 5 (protected) on accidental substrings
of phrases and subjects. The rules that protect are unchanged; fewer modules
meet them. Measure the first 13.63.0 compiles on their own before any further
selection change (D-R1). Do not combine them with 13.62.0's census.
