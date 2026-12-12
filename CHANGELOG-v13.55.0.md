# claude-connector 13.55.0

WORK-ORDER-2026-12-12-05, the connector half: R4, R8 to R13. Companion to Gateway 2.429.0 (`base_revision` and the count on profile-read) and to `MANIFEST_APPEND.json` 1.5.

## R8: what 13.54.0 lost, stated as a loss

**From 13.54.0, `profile_write_person` was refused on every row in this estate, always.**
- **Why.** Its payload was one person's section, sent as a replace. Gateway 2.428.0 (R13) refuses a replace that would delete another section, and every stored row carries more than one.
- **The effect.** A claude.ai session could not update the profile at all.
- **How 13.54.0 recorded it.** It reported each refusal honestly, but its delivery record filed the gap as a queued improvement. It was the loss of a write path.

This release restores the path without weakening the refusal (Prohibition 3).

## Changed (`src/tools/profiles.js`)

**`profile_write_person` composes the whole row (R9 to R12).** With the gateway configured and an identity resolved:

1. **It reads the stored row** (`profile-read`) and keeps its revision.
2. **It composes the whole row** with this person's section substituted in place. `composeProfileRow` uses the gateway's section rule (level-2 headings). The person's section runs to the next `## ` line; every other byte of the row is carried. A person not yet in the row is appended.
3. **It sends a replace with `base_revision`**, the revision read (R10). Gateway 2.429.0 refuses it, naming both revisions, if the row moved in between. The answer reports the refusal, writes nothing, and says to read again and recompose.
4. **It writes nothing (R11) when:**
   - the read failed (`refused_read_failed`);
   - an existing row came back empty (`refused_read_empty`);
   - the read carried no revision (`refused_read_no_revision`);
   - the payload carries more than one level-2 heading, which would substitute one section and add or duplicate others (`refused_compose`).
5. **The answer names** `base_revision`, `sections_carried`, `sections_substituted` and `sections_added` (R12). It also passes `freshness_before_write`, the count as it stood when read (R13).

**Other cases.**
- **No stored row.** A 404 read gives a first write with `base_revision` 0, which the gateway refuses if a row exists after all.
- **The `PROFILES.md` cache and the WordPress push** still follow only a Postgres success, as in 13.54.0.

**`profile_read` carries the visible count (R13).** `profile_freshness` is the gateway's sentence ("Sessions started on this account since the last profile write: N...") on a 200 and on a 404. When the gateway gave no count, it says "not computed on this surface" and why: not configured, no identity, no answer, or a gateway older than 2.429.0. It never says zero. Its seed write on a 404 now carries `base_revision`.

## Changed (`src/tools/ti-tools-client.js`)

- **`profileReadRemote`** passes the gateway's 404 body through (`revision`, `freshness`, `freshness_line`). An older gateway sends none of these, and none is invented.
- **`profileWriteRemote`** sends `base_revision` when given.

## Added: the mandatory-load gate (R4)

**`scripts/mandatory-load-gate.mjs`** (`npm run mandatory-load-gate`) is the standing check for any change to always_load or co_load.
- **What it runs.** It compiles the same queries through the real `skill_compile` handler, over two throwaway volumes that differ only in the manifest under test.
- **What fails it.** Any registration carrying `mandatory: true` that loaded for a query before the change and does not load after it. Each one is named, with the query.
- **What it reports without failing.** Mandatory modules that loaded in neither compile. The compile path does not read the entry-level `mandatory` key (`layer0Mandatory` in `skill-modular.js`), so these load only when their triggers select them, and that is stated in the report.
- **Live use.** `--manifest` and `--dispatch` take the live `MANIFEST.json` and `DISPATCH_RULES.json`.

**Its first results, over stub volumes** (the delivery record has them in full):
- **1.3 to 1.4: FAIL.** `meta-tenax-tool-priority` was evicted on three of five queries.
- **1.3 to 1.5: FAIL.** The same module was evicted on two of five queries: the coding and the web-and-file questions.
- **Why removing the co_load is not enough.** With the stub's default budget (750 lines less a 250-line core reserve), the always_load router's 56 lines alone take the specialist total for the coding question from 466 to 522, past the 500-line allowance. `meta-tenax-tool-priority` (220 lines) is then demoted, because the loader does not protect `mandatory: true`.
- **The live result is not known here.** It depends on the live budget and on the live `MANIFEST.json` candidates. The gate is how to measure it (`docs/DEPLOYMENT-2.429.0.md`, step 5).

## Tests

- **`src/tests/profiles-postgres.test.js`**: seven tests ADDED (R9 to R13). No existing test changed: the 13.54.0 tests run against a 404 read, so they now exercise the compose path and still pass unchanged.
- **`src/tests/mandatory-load-gate.test.js`** (new, 3 tests). A miniature of the 1.4 shape fails the gate, naming the module and the query. The same router without the co_load passes. The judge is tested pure.
- **Mutations.**
  - `scripts/verify-wo-2026-12-12-05-mutations.mjs`: 11 named mutations, each red with its control green.
  - The 13.54.0 verifier, re-run on this tree: 7 of 7.

## Files

**Modified:**
- `src/tools/profiles.js`
- `src/tools/ti-tools-client.js`
- `src/tests/profiles-postgres.test.js`
- `package.json` and `package-lock.json` (13.55.0; two script entries)

**Added:**
- `scripts/mandatory-load-gate.mjs`
- `src/tests/mandatory-load-gate.test.js`
- `scripts/verify-wo-2026-12-12-05-mutations.mjs`
- this file
- `DELIVERY-v13.55.0.json`
