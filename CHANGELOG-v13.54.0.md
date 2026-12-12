# claude-connector 13.54.0

WORK-ORDER-2026-12-12-04, Phase 1, R11 and R12 (with R10's outcome passed through): the connector half. Companion to Gateway 2.428.0. One handler changes behaviour: `handleProfileWritePerson` in `src/tools/profiles.js`.

## Changed (`src/tools/profiles.js`)

**`profile_write_person` decides its store before the write, never after a failure (R12).**

**The defect.** When the gateway was configured and the call had a tenant and user, a failed Postgres write (unreachable or rejected) still wrote the volume `PROFILES.md` and pushed it to WordPress. The answer said `success: true, primary_store: 'volume'`. A write that missed the profile the gateway loads into chat sessions therefore read as a success.

**The fix, path by path.**
- **Gateway configured and identity resolved.** Postgres is the store. On success, the `PROFILES.md` cache and the WordPress push follow as before. On any failure nothing is written to the volume and nothing is pushed. The answer is `success: false` (an MCP error) with `primary_store: 'none'` and a "NOT WRITTEN" note. `postgres` carries:
  - `status`;
  - `outcome`: the gateway's refusal code, `error`, or `unreachable`;
  - the gateway's `message`;
  - for a refusal, `missing_sections` / `extra_sections` / `protected_sections`.
- **Gateway not configured, or no tenant or user for this call.** Postgres is skipped and the volume is the store, as before. The answer now says so and why (R11): `postgres.skipped_reason` is `gateway_not_configured` or `identity_unresolved: no tenant_id and user_id for this call`, and a note says the gateway does not load this file.
- **On a Postgres success.** `postgres.outcome` and `postgres.discarded` forward the gateway's R10 outcome (Gateway 2.428.0; against 2.427.0 `outcome` is null).

**A refusal from Gateway 2.428.0's replace rule is expected.** This handler sends one person's section with mode `replace`. From 2.428.0 (R13) that is refused on any row holding other sections, naming them. The refusal is reported as it came and never retried another way. The note points to the gateway's `personality_write` (`append_section` or `calibration`) for recording new observations.

**The tool description no longer asks the model to increment a session count or a last-updated date by hand.** The gateway stamps them (R1, R2). It also says which store is written and that a refused write writes nothing.

## Changed (`src/server-http.js`)

The `PROFILES.md` WordPress gateway backup after `profile_write_person` is skipped when the write failed or was refused (R12): there is nothing new to back up.

## Tests

- **Changed:** `src/tests/profiles-postgres.test.js`, "writes PROFILES.md only when Postgres is unreachable". Marked CHANGED: it asserted the fallback R12 removes. It now asserts the opposite: `success: false`, `primary_store: 'none'`, outcome `unreachable`, no volume write.
- **Added:** three tests in the same file:
  - a gateway refusal reported as it came, with nothing written and no retry (R12, R14);
  - the skipped reason when no identity resolves (R11);
  - the gateway outcome forwarded on a no-op (R10).
- **Mutations:** `scripts/verify-wo-2026-12-12-04-mutations.mjs` (`npm run wo-2026-12-12-04:mutations`), seven named mutations, each demonstrated red with its control green.

## Files

- **Modified:** `src/tools/profiles.js`; `src/server-http.js`; `src/tests/profiles-postgres.test.js`; `package.json` and `package-lock.json` (13.54.0; the mutation script entry).
- **Added:** `scripts/verify-wo-2026-12-12-04-mutations.mjs`; this file; `DELIVERY-v13.54.0.json`.
