# claude-connector 13.70.0

WORK-ORDER-2026-12-15-01 "Reading-Vault Record Integrity", Amendments 1 and 2:
Part B (the sidebar registration) and the write record of Part E. Previous
release: 13.69.0. Companion release: Gateway 2.440.0 (R1 to R3, Part C, and
the module write tools restored to the chat path).

Brian's rulings of 2026-12-16 that this release carries out:

- "Code grant to renderers"
- "Fill from session"
- "Restore four, post-hoc record"

## Part B: what the source showed (R-B1, C-B1)

The two key lists, verbatim:

| Reader | Names it tests |
|---|---|
| Renderer registration (`document_render.py` via `doc_common.register_document`, as its message and `src/tools/edit-tools.js` describe it) | `GATEWAY_URL`, `GATEWAY_ADMIN_KEY` |
| Connector gateway client (`src/tools/ti-tools-client.js`, before 13.70.0) | `GATEWAY_URL`, else `TS_TENANT_GATEWAY_URL`; `GATEWAY_ADMIN_KEY` |
| Connector memory path (`src/tools-memory/wp-memory.js getGatewayConfig`) | `TS_TENANT_GATEWAY_URL`, `TS_CLIENT_API_KEY` |

- **The names match.** The renderer and the gateway client both read
  `GATEWAY_URL` and `GATEWAY_ADMIN_KEY`. The memory path reads a different
  credential (a tenant client key) for a different route. It is not a second
  name for the admin key. So the amendment's hypothesis B2 is not what
  happened.
- **The values never reached the renderer.** `src/utils/scriptEnv.js
  buildScriptEnv`, from the TNX-C-004 security fix, builds each spawned
  script's environment from scratch. Nothing passed these two names, so the
  renderer reported them unset while the connector held both.
- This is classed as a render and architecture fault, not an environment
  gap (R-B5).
- The renderer source itself (`document_render.py`, `doc_common.py`) lives on
  the scripts volume and is not part of this package. Its key names are
  stated here from the message it returns and from the 13.x edit-tools
  comment. They were not read from the renderer source.

## Part B: the build

- **R-B2.** `src/utils/gatewayConfig.js resolveGatewayConfig` is the one
  resolver for the admin route to the gateway.
  - `ti-tools-client.js` now takes its URL and key from it.
  - The rules are unchanged: `GATEWAY_URL`, else `TS_TENANT_GATEWAY_URL`,
    one trailing slash removed; `GATEWAY_ADMIN_KEY`, trimmed.
- **R-B3.** `GATEWAY_URL` is the canonical name.
  - Using `TS_TENANT_GATEWAY_URL` on this route is logged once per process.
  - `TS_CLIENT_API_KEY` is never read as the admin key.
- **"Code grant to renderers".** `runRenderer`, the one runner for every
  render and edit script, passes `GATEWAY_URL` and `GATEWAY_ADMIN_KEY`
  (`rendererGatewayEnv`) to the script when the connector holds both.
  - They go as server-computed values, after the protected base and before
    manifest grants. Every other variable is still withheld.
  - Note: the admin key is now in the environment of scripts that run from
    the Ava scripts folder, which `script_write` can write to. That was stated
    when Brian ruled.
- **R-B1, R-B4.** Render replies and the docx edit reply carry
  `sidebar_registration_diagnosis`. Its state is one of:
  - `registered`
  - `not_configured` (names the keys looked for)
  - `configured_under_another_name` (names the resembling names present;
    never values)
  - `granted_but_unseen`
  - `no_user_id` ("not a gateway configuration fault")
  - `refused` (quoting the reason)
  - `not_reported`
- **"Fill from session".** `fillSpecIdentity` binds a spec with no `user_id`
  to the verified session identity (`resolveSessionIdentity`), and adds its
  tenant when the spec names none.
  - A spec that names a `user_id` is passed through untouched.
  - The reply says `user_id_from_session: true` when this happened.
  - The server now passes the call context to `dispatchRenderTool`, and
    `pdf_render from_spec` passes it on.

## Part E, MW2: the write record

- `module_write` returns `write_record`. Its fields are:
  - `resolved_path`, `action`;
  - `before_sha256`, `after_sha256`, `before_bytes`, `after_bytes`;
  - `before_lines`, `after_lines`;
  - `wp_backup`, `registration`, `ledger_recorded`.
- `reference_write` (and every `writeContentFile` caller) returns
  `resolved_path`, `before_sha256`, `after_sha256`, `before_bytes` and
  `after_bytes`.
- The tools are put back on the chat path by Gateway 2.440.0.
- The connector's own overwrite guard is unchanged. It still asks for
  `force: true`, after Brian is told, before an existing module file is
  overwritten.

## Tests and verifiers

- `src/tests/wo-2026-12-15-01-render-gateway.test.js`: 16 tests. It drives
  the real render path against a stub that reports what reached it.
- `src/tests/wo-2026-12-15-01-write-record.test.js`: 3 tests, on a
  throwaway volume.
- `scripts/verify-wo-2026-12-15-01-render-mutations.mjs`: 20 of 20
  mutations go red.
