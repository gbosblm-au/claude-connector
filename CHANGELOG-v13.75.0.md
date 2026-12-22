# claude-connector 13.75.0

WO-2026-12-22-01, "the link that was issued and could not be quoted", the connector part.
Companion releases: Gateway 2.457.0 (the receipt repair the order is about) and
ts-client-gateway 5.308.0 (the toolbar card).

## Changes

Both are in `src/utils/downloadLinks.js` (v1.1.0), so every tool that builds links through
`buildDownloadLinks()` gets them: `script_execute`, the four renderers, the edit tools and
the coding delivery.

### 1. Sheet and slide counts, measured from the file

- **The new fields.** A link to a `.xlsx` carries `sheet_count`: the `<sheet>` elements of
  its `xl/workbook.xml`, hidden sheets included. A link to a `.pptx` carries
  `slide_count`: its `ppt/slides/slideN.xml` members.
- **How they are read.** With the existing zip reader (`listZipMembers` and
  `readZipMember` in `src/utils/zipCentralDirectory.js`). No new dependency.
- **When there is no count.** A file over 64 MiB, a file that is not a readable archive,
  or one with no sheets block gets its link without a count. A count is never guessed,
  and a missing count never costs a file its link.
- **Why.** The gateway's artefact claim check supports a claim only from a tool reply.
  "The workbook has 2 sheets" about a script's spreadsheet could not be checked, because
  the only count anywhere in `script_execute`'s reply was in the script's own stdout,
  which is the script talking, not the connector.

### 2. Files that changed and cannot be linked are named

- **The new snapshot field.** `snapshotDownloads()` also records, as a non-enumerable
  `unlinkable` map on the snapshot, the entries it cannot link: a name outside
  `[A-Za-z0-9._-]`, and folders.
- **The new warnings.** `buildDownloadLinks()` names each one that changed, in its
  warnings:
  - for a file: "Q4 Report.xlsx: written to the downloads directory, but its name has
    characters a link cannot carry ...; no link produced. Write it as Q4_Report.xlsx.";
  - for a folder: "exports/: a folder in the downloads directory changed; files inside a
    folder get no link. ...".
- **Before.** Such a file got no link and nothing said why, unless its name was also
  passed in `download_files`. A declared name keeps its own warning and is not warned
  about twice.
- **Unchanged.** The name rule, and what gets a link. A caller that passes a plain `Map`
  as `before` (the edit tools' dry run) gets no new warnings.

## Tests

- New `src/tests/wo-2026-12-22-01-download-links.test.js` (7 tests). It drives the real
  module on a temporary downloads directory, with archives written by the test using the
  connector's own `crc32`.
- New `scripts/verify-wo-2026-12-22-01-mutations.mjs`: 12 named mutations.

## Version

13.75.0 in `package.json`. `package-lock.json` still reads 13.59.0, as it has for several
releases, and is unchanged.

## Recorded, not changed

The downloads directory has three names in this connector:

- `DOWNLOADS_DIR`: the link builder and the reaper.
- A hard-coded `/data/downloads`: the `GET /download` route's `DOWNLOADS_BASE`.
- `DOCUMENT_DOWNLOADS_DIR`: what a script is given, and only when it is set.

With none of them set, they agree. See the gateway's `docs/R1-WO-2026-12-22-01.md`.
