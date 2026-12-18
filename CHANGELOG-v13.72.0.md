# claude-connector 13.72.0

WORK-ORDER-2026-12-18-02 R1, connector half: a registration reported as true
is read back before it counts. Companion: Gateway 2.445.0 (the read-back route
and R2). Brian's ruling, 2026-12-18: "R1 + R2, plus the links".

The diagnosis is in Gateway 2.445.0's CHANGELOG. The two parts that concern
this repository:

- **The links come too late for the row.** The renderer registers while it
  runs, and this connector signs the links only after the script returns
  (`src/tools/render-tools.js`, step 7). The row was therefore written with no
  links.
- **The script's word was the only evidence.** `registered: true` was passed
  through from the script's own report (`sidebar_registration`, and again
  inside `renderer_contract`), so a write that answered success was the only
  evidence for it.

## Changes

### New `src/utils/sidebarReadBack.js`, `verifySidebarRegistration`

After the script returns and the links are signed, it asks the gateway to read
the registration back by the id the script reported (`POST
/admin/import/documents/:id/read-back`, with `X-Admin-Key`). It sends the
signed download and preview links, which the gateway attaches to a row that
holds none.

- **When it reads true.** `registered` is true only when the read found the
  row and the sidebar's own list query holds it. The gateway's whole answer
  is kept as `read_back`: store, scope, the row as read after the write,
  listed, the reasons, links and supersession.
- **When it reads false.** Each of these reads `registered: false` with a
  reason naming what was read and what was not, the script's claim kept as
  `script_reported`, and the read-back as it came (C3, F1):
  - no id
  - no gateway configuration
  - no user or tenant to read for
  - a gateway with no read-back route
  - a refused request
  - no answer within 8 s
  - no row
  - a row outside the sidebar list
- **Which sidebar is read.** The read-back asks the sidebar the document is
  meant for: the spec's user, and the spec's tenant or else the session's. That
  comes before whatever tenant the script says it wrote to. So a row written
  under a defaulted tenant reads false and names that tenant, instead of being
  read back where it landed.
- **No retry, no suppression.** A failed read-back is one request and is never
  retried until it passes (P1). A registration that was never claimed is
  returned unchanged (P2).

### Where it runs

The read-back runs in all three places a script registers:

- `src/tools/render-tools.js`: docx, xlsx and pptx renders.
- `src/tools/edit-tools.js`, the editors: there is no user or tenant of their
  own, so the scope is what the script reports.
- `src/tools/edit-tools.js`, the homework render.

In each, `sidebar_registration` *and* the contract's `sidebar_registration`
are the read-back one, so no field in the reply says registered true for a
registration that was not read back. The homework reply gains
`sidebar_registration_diagnosis`.

### `src/utils/gatewayConfig.js`, `diagnoseSidebarRegistration`

- **`registered`** now says whether it was read back, and where:
  `read_back: true`, with row, table, database and the user and tenant listed.
- **New states:**
  - `not_read_back`: the script reported it, and the read-back could not be
    made.
  - `not_found`: no row with its id was read back.
  - `not_in_sidebar`: the row was read back and the list does not hold it.
  Each carries `read`, `found`, `listed` and `not_listed_because`.

### Tests

- **New `src/tests/wo-2026-12-18-02-readback.test.js`** (15 tests). F1 is
  driven through the real render path against a local stand-in for the
  gateway route, on a real HTTP port (`src/tests/helpers/readback-gateway.js`).
- **New `scripts/verify-wo-2026-12-18-02-mutations.mjs`** (17 mutations, 17
  red).
- **Earlier tests updated:** three assertions in
  `src/tests/wo-2026-12-15-01-render-gateway.test.js` and one in
  `src/tests/render-tools.test.js` expected `registered: true` from the
  script's word alone. They now run against the stand-in gateway, or assert
  the read-back's false with the script's claim kept. Their stub renderers now
  report an id, as doc_common does.
- **Re-targeted mutation:** one anchor in
  `scripts/verify-wo-2026-12-15-01-render-mutations.mjs`, which follows the
  diagnosis to the read-back registration (20 of 20 red).

## Deploying

Deploy Gateway 2.445.0 first. Against an older gateway every registration
reads back as `no_read_back_route` and reports `registered: false`. There is no
new dependency and no volume script to copy.

## Not changed

- **The registration helper.** `doc_common.register_document` is on the
  volume and not in this repository. The read-back adds evidence after it and
  does not alter what it writes.
- **The missing-tenant default.** A spec naming a user and no tenant is still
  passed as it is (`fillSpecIdentity`). The read-back reports where its row
  landed; filling the tenant on the write is a separate change.
