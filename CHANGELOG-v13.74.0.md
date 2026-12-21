# claude-connector 13.74.0

WORK-ORDER-2026-12-21-01 ("The Axis Is Mutability"), Part E item 5, connector half.
Previous release: 13.73.0. Companion: Gateway 2.452.0, which holds the layout itself and
the answers to the work order (`docs/FINDINGS-WO-2026-12-21-01.md` there). No new
dependency, no volume script, no change to what a compile selects.

- **The compile orders what it selected by a stable key.** Until 13.73.0 the loaded
  modules were assembled in candidate order, which follows the question: two
  conversations that open differently put the same always-load module at different
  offsets, so no prefix after CORE could be promised. The order is now the modules
  every compile admits (`always_load`, or `mandatory: true`) first, then the rest, each
  group by module id, compared by UTF-16 code unit (not `localeCompare`, whose order
  depends on the runtime's locale data). `meta-self-check` is still last. `cacheOrder`
  in `src/tools/skill-modular.js` is the one place this is done; the gateway cuts the
  text and does not reorder it (WO-2026-12-18-03 F2).
- **The reply says where the every-compile group ends.** `/ti-skill-compile` and
  `skill_compile` return `module_order: { key, every_compile, selected }`, naming the
  modules actually assembled in each group, in the order they were assembled. Gateway
  2.452.0 ends its frozen block after CORE and `every_compile`. An older gateway
  ignores the field.
- **Selection is unchanged.** The 13.50.0 reference compiles in
  `src/tests/wo-2026-12-02-04.test.js` still hash to their pinned values once their
  modules are put back in the order each pin listed, module by module from the files on
  the test volume. Nothing was re-measured on the new code.

## Changed pins

- `src/tests/wo-2026-12-02-04.test.js`: the expected `modules_loaded` lists are compared
  in the stable order, and the compiled text is put back into the pin's order before
  it is hashed (CHANGED 13.74.0 notes at each place).
- `src/tests/always-load-census.test.js`: the hash of `skill-modular.js`.

## Tests

- `src/tests/wo-2026-12-21-01.test.js` (new, 4 tests): `cacheOrder` gives one order for
  any input order, puts every-compile ids first, compares by code unit and keeps a
  duplicate once; a real compile on a temporary volume loads every-compile modules
  first and names both groups; two compiles of different questions share CORE and the
  every-compile group byte for byte, and the same question compiles to the same bytes;
  the endpoint passes `module_order` on.
- `scripts/verify-wo-2026-12-21-01-mutations.mjs` (new): 10 named mutations.
