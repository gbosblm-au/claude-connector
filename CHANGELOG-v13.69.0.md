# claude-connector 13.69.0

WORK-ORDER-2026-12-15-01, the profile that stopped being a file. Previous
release: 13.68.0. Companion release: Tenax Gateway 2.438.0.

Brian's rulings of 2026-12-15:

- **R3:** "Delete the file read".
- **R4:** "Delete sync, refuse all writers". Brian then clarified:
  "VERIFYING THE FILE SHOULD NOT BE WRITTEN. the connector's own
  personality_write ... SHOULD WRITE ONLY TO THE POSTGRES TABLE."
- **C3 / P3 (gateway):** "Log the state only".
- **R5:** "Absent fine, present stale".

His B3 answers: there is no PERSONALITY.md on the live volume, and the
personality table is keyed on (tenant_id, user_id).

## What R1 and R2 found, at source

- **The profile reaches the prompt from the gateway, not from this
  connector.** The gateway puts the per-user Postgres row in the prompt
  after the compiled skill (Gateway routes/ti-chat.js, `loadPersonality`).
  The compile's read of PERSONALITY.md was a second path. Repointing it to
  the row, as R3 was written, would have put the profile in every prompt
  twice.
- **The startup sync could not have written the profile row.** It POSTed to
  the gateway's `/personality/write`, which writes only
  `personality_tenant_legacy`, the tenant-wide archive no session has read
  since Gateway 2.277.0. When the file was absent it returned before sending
  anything, and logged nothing.
  - With no file on the live volume, it sent nothing. A `[personality-sync]`
    line in the connector logs would show otherwise; establishing that from
    the logs (C4) is on Brian's side.
- **The derived search found the file in more places than B2's four.**
  `scripts/wo-2026-12-15-01-personality-reader-search.mjs` is new and is
  the list (P5).

  On 13.68.0 (`docs/R2-PERSONALITY-READERS-13.68.0.*`):

  | Class | Where |
  |---|---|
  | reads_for_prompt | the compile |
  | writes | personality_write; `POST /restore-personality` (the WordPress plugin's push) |
  | reads_for_export | the startup sync; the WordPress backup after personality_write; the volume snapshot |
  | reads_for_audit | skill_audit; skill_consistency_audit; two searches |
  | lists_or_protects | PROTECTED_BASENAMES; the store-discipline list |
  | excludes | `/skill-export` |
  | names_path | the two path builders; a gate fixture |
  | describes | four tool descriptions (personality_write, skill_audit, module_delete, module_ledger) and one search's reading |

  `/restore-modules` writes any key it is given, PERSONALITY.md included. A
  volume-snapshot restore writes the file back from an archive.

## Changes

### R3: the compile no longer reads PERSONALITY.md

- `compileSkill` reads no PERSONALITY.md and assembles no PERSONALITY part.
  The fixed part is CORE and the self-check.
- **C2.** On a volume without the file (as live), the compiled text is
  byte-identical to 13.68.0: 14 queries at each of full, standard and
  restricted, 42 of 42.
- On a test volume that still has a file, the compile ignores it.
  `wo-2026-12-02-04` criterion 3 keeps its 13.50.0 pins: putting the
  personality block back after CORE reproduces every pinned text exactly,
  so the block is the only difference.

### R4: no file is written; personality_write writes the Postgres row

- **The startup sync is deleted.** Loading the module sends nothing, even
  with a file present and the gateway configured.
- **personality_write writes only the gateway's per-user row.**
  - It calls `POST /ti-tools/profile-write` (Gateway routes/ti-tools.js),
    which runs `writePersonalityForUser`, the same store function as the
    gateway's own personality_write. No new gateway code was needed.
  - **Contract.** The same as the gateway tool: mode replace, merge,
    append_section or calibration (default merge). `reason` is required,
    and `base_revision` is required for a replace. `remove_sections` and
    `calibration` are passed through. The source is `ai_auto`, so the
    store's protected sections hold.
  - **Identity.** It uses `resolveSessionIdentity(context, args)`: the
    gateway's per-call context (a proxied call or a workflow step, so a
    replayed step now writes that user's row), else `tenant_id` and
    `user_id` on a direct call.
  - **Legacy shape.** The old `observation` / `observation_label` form is
    written as append_section. The old `replace_entry` is refused, with
    instructions.
  - **What the answer reports:**
    - with no user, or no gateway configured, nothing is written anywhere,
      and the answer says why;
    - a discarded merge answers `written: false` with
      `no_change_superseded_by_merge`, the sections named, and a note that
      starts `DISCARDED`;
    - a store refusal (for example a stale base revision) comes back with
      its outcome and the current revision.
  - The WordPress backup that followed it is removed, since there is no
    file to back up.
- **`POST /restore-personality` answers 410** `PERSONALITY_FILE_RETIRED`
  after its token check, and writes nothing.
- **`/restore-modules` skips a `PERSONALITY.md` key** at the ava root with
  the same code. The rest of the push is written.
- `ti-tools-client.js` `profileWriteRemote` accepts optional
  `removeSections` and `calibration`. profile_write_person's calls are
  unchanged.

### R5: skill_audit and skill_consistency_audit

- **skill_audit, both modes.** `personality_source` is `gateway_postgres`.
  - An absent file adds nothing and is never counted missing. Canonical
    mode used to list it unconditionally.
  - A present file is listed and reported as `stale_personality_file`.
    `summary.personality_file` is `absent` or `stale`.
- **skill_consistency_audit (C-E).** A present file is no longer listed as
  "injected after CORE on every compile"; it is reported as
  `stale_personality_file`.

### R6 and O2

There is no file on the live volume, so nothing is deleted and no deletion
route is added. PROTECTED_BASENAMES is unchanged: module_delete still
refuses the basename. If a tenant volume holds a copy, skill_audit names it
as stale, and its removal is operator-side, which leaves no new capability.

### R8

R8 is met at source in the gateway since 2.428.0: a discarded merge and a
no-op have distinct outcomes. personality_write reports them distinctly
(above).

### Readings updated

`scripts/wo-2026-12-14-06-tool-surface-search.mjs` no longer reads
personality_write as mutates_modules. It touches no module-tree path now,
so the derivation classifies it as none; nine mutation tools remain.

## Not done here (Brian's side)

- **R7 / C6: correcting the live row.** This needs a write to the live row
  and a read-back of it from the store. It is a `replace` with
  `base_revision` (through either personality_write or the admin route),
  not a merge or an append_section, which cannot change an existing
  heading. The read-back must come from the store, not from the write's
  answer.
- **C4: the startup sync's history.** Search the connector logs for
  `[personality-sync]`.

## Tests

- `src/tests/wo-2026-12-15-01.test.js` is new: 21 tests.
- `src/tests/wo-2026-12-15-01-search.test.js` is new: 8 tests.
- `scripts/verify-wo-2026-12-15-01-mutations.mjs` is new: 18 mutations, all
  red against their probes.
- `scripts/verify-wo-2026-12-02-04-mutations.mjs` is re-targeted under P7.
  "A full compile's text changes" mutated the personality join, which no
  longer exists; it now mutates the module join, and is red (9 of 9 on both
  releases).
- Changed deliberately:
  - skill-audit-personality: `gateway_postgres`, stale, and a canonical
    case;
  - compile-occupancy and its helper: no PERSONALITY part;
  - wo-2026-12-02-04 criterion 3: the pins kept, as above;
  - module-ledger: personality_write writes no file and ledgers nothing;
  - store-write-discipline: the gone write site removed from its registry;
  - always-load-census: the hash pin for 13.69.0;
  - wo-2026-12-14-06: personality_write now none.

## Deploy

Either order with Gateway 2.438.0. personality_write needs
`GATEWAY_URL` (or `TS_TENANT_GATEWAY_URL`) and `GATEWAY_ADMIN_KEY` on the
connector, the same variables profile_write_person uses. Without them it
writes nothing and says so.
