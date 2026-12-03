# claude-connector 13.52.0

WORK-ORDER-2026-12-02-05 rev 2, R5. One change, to `src/tools/bundle-tools.js`. No other file changes behaviour.

## Changed (`src/tools/bundle-tools.js`)

- **R5: `bundle_ingest` looked for uploads in the wrong directory.**
  - **The bug:** `handleBundleIngest` passed the `filepath` it was given straight to `path.resolve()`. Any path other than the absolute one the upload returned was therefore resolved against the process's working directory, `/app` in the container. A bare name, `uploads/<name>` or `data/uploads/<name>` would each become `/app/...`, while the archive sat in `/data/uploads`. The order reports three refusals with three path forms; it does not record which forms. Each refusal was `bundle_source_not_found`, and the error named neither directory.
  - **The fix:** a new function, `resolveUploadPath`, tries these in order and takes the first that is a file:
    1. An absolute path, as given.
    2. A relative path, resolved against the upload root (`USER_DATA_UPLOAD_DIR`, default `/data/uploads/`).
    3. A relative path that repeats the root's own tail, with that tail removed.
    4. The bare file name, in the upload root.
    5. The newest stored upload whose original name (from its `.meta.json` sidecar, or its stored name with either service's prefix removed) matches the name given.
  - **Containment is unchanged:** `ingestBundleFromFile` still refuses any path outside the upload root after symlinks are followed, with `bundle_source_not_allowed`.
  - **When a path had to be resolved:** the reply carries `source_path`, `resolved_by` and `filepath_given`. When the exact path the upload returned is given, the reply is unchanged.
  - **When nothing is found:** the refusal is still `bundle_source_not_found`. It now names the directory it searched and every path it tried, and gives the same in `detail` as `searched_dir`, `tried` and `original_name`.

## Tests

- `src/tests/bundle-path-resolution.test.js` (6 tests) drives the real `handleBundleIngest` against a temporary upload root. It covers:
  - the three relative path forms of the order's failures, and the `/app` path they resolved to;
  - a category folder;
  - the exact upload path;
  - the original-name lookup, where the newest upload wins;
  - the refusal, which names the directory;
  - containment, for both a relative escape and an absolute one.
- `scripts/verify-wo-2026-12-02-05-mutations.mjs`: 7 mutations, each restoring one piece of the 13.51.0 behaviour. All 7 turn red and all controls are green.

## Not changed

- `skill-modular.js` and `skill-occupancy.js` are byte-identical to 13.51.0. The `always-load-census` hash pins hold.
- The upload route, the bundle store and every other tool are unchanged.

## R6 (the uploaded log file that never reached the volume)

The connector's upload route accepts `.json` and `.log` files of up to 50 MB (`MAX_UPLOAD_SIZE`). Neither the type nor the size of a 625 KB JSON file would have been refused there.

The order says the attachment was quoted in the prompt, which points to the client inlining a text attachment rather than POSTing it to `/data/upload`. That client is `ts-client-gateway`'s attachment handler (`05-attachments.js`, as named in the upload comment in `src/server-http.js`). This round did not hold it, so the cause is not established here. See the Gateway 2.402.0 deployment notes, R6.
