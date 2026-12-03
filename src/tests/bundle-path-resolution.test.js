// src/tests/bundle-path-resolution.test.js  (connector v13.52.0, WORK-ORDER-2026-12-02-05 R5)
//
// bundle_ingest refused an uploaded archive with bundle_source_not_found on
// three attempts, with three path forms, because every path but the absolute
// one the upload returned was resolved against the process's working
// directory (/app in the container) instead of the upload directory
// (/data/uploads), and the error named neither. These tests drive the real
// handleBundleIngest against a temporary upload root, with the working
// directory elsewhere, exactly as the container has it.
//
// WRITES: one temporary BUNDLE_DIR and one temporary upload root under
// os.tmpdir(), removed in after().

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';

const STORE = mkdtempSync(join(tmpdir(), 'bundle-path-store-'));
const UPLOADS = mkdtempSync(join(tmpdir(), 'bundle-path-uploads-'));
const OUTSIDE = mkdtempSync(join(tmpdir(), 'bundle-path-outside-'));
process.env.BUNDLE_DIR = STORE;
process.env.USER_DATA_UPLOAD_DIR = UPLOADS;

const { handleBundleIngest, resolveUploadPath } = await import('../tools/bundle-tools.js');
const { writeZip } = await import('../../scripts/build-bundle-fixture.mjs');

after(() => {
  for (const d of [STORE, UPLOADS, OUTSIDE]) rmSync(d, { recursive: true, force: true });
});

const read = (res) => JSON.parse(res.content[0].text);
let n = 0;
/** Store a zip the way the connector's upload route does: <ts>_<name>, with a sidecar naming the original. */
function upload(original, files, at = 1700000000000 + n) {
  n += 1;
  const stored = join(UPLOADS, `${at}_${original}`);
  writeFileSync(stored, writeZip(files));
  writeFileSync(`${stored}.meta.json`, JSON.stringify({ original_name: original }));
  return stored;
}

test('R5: the relative path forms that resolved to /app resolve in the upload directory', async () => {
  // The container's working directory is not the upload directory; neither is this test's.
  assert.notEqual(process.cwd(), UPLOADS);
  const stored = upload('connector.zip', [{ name: 'src/a.js', data: 'export const a = 1;\n' }]);
  const name = basename(stored);
  const tail = UPLOADS.split('/').filter(Boolean);
  const forms = [
    name,                                        // the stored name alone
    `${tail.slice(-1)[0]}/${name}`,              // "uploads/<name>"
    `${tail.slice(-2).join('/')}/${name}`,       // "data/uploads/<name>"
    `/app/${name}`,                              // the path it was resolved to
  ];
  for (const given of forms) {
    const r = read(await handleBundleIngest({ filepath: given, name: `conn-${given.length}` }));
    assert.equal(r.code, undefined, `${given}: ${JSON.stringify(r).slice(0, 300)}`);
    assert.ok(r.bundle_id, given);
    assert.equal(r.source_path, stored, `${given}: the stored file`);
    assert.equal(r.filepath_given, given);
    assert.ok(['upload_root', 'upload_root_tail', 'file_name'].includes(r.resolved_by), `${given}: ${r.resolved_by}`);
  }
});

test('R5: the relative path forms that resolved to /app resolve in a category folder of the upload directory too', async () => {
  // The upload route stores a file under a category folder when one is named
  // (resolveContained in src/server-http.js), so "<category>/<file>" is a path
  // only the upload root, not the bare name, finds.
  mkdirSync(join(UPLOADS, 'archives'), { recursive: true });
  const stored = join(UPLOADS, 'archives', '1700000300000_categorised.zip');
  writeFileSync(stored, writeZip([{ name: 'c.js', data: 'c\n' }]));
  const r = read(await handleBundleIngest({ filepath: 'archives/1700000300000_categorised.zip' }));
  assert.equal(r.code, undefined, JSON.stringify(r).slice(0, 300));
  assert.equal(r.source_path, stored);
  assert.equal(r.resolved_by, 'upload_root');
});

test('R5: the exact path the upload returned is used as given, and the reply is unchanged', async () => {
  const stored = upload('exact.zip', [{ name: 'b.js', data: 'b\n' }]);
  const r = read(await handleBundleIngest({ filepath: stored }));
  assert.equal(r.name, 'exact.zip');
  assert.equal(r.source_path, undefined, 'no resolution note when nothing was resolved');
  assert.equal(r.resolved_by, undefined);
});

test('R5: the original file name finds the newest stored upload of that name', async () => {
  const older = upload('gateway.zip', [{ name: 'old.js', data: 'old\n' }], 1700000100000);
  const newer = upload('gateway.zip', [{ name: 'new.js', data: 'new\n' }], 1700000200000);
  utimesSync(older, new Date(1700000100000), new Date(1700000100000));
  utimesSync(newer, new Date(1700000200000), new Date(1700000200000));
  const found = resolveUploadPath('gateway.zip');
  assert.deepEqual([found.path, found.resolved_by], [newer, 'original_name']);
  const r = read(await handleBundleIngest({ filepath: 'gateway.zip' }));
  assert.equal(r.source_path, newer);
  assert.equal(r.name, 'gateway.zip');
});

test('R5: nothing found names the directory searched and every path tried, never the working directory', async () => {
  const r = read(await handleBundleIngest({ filepath: 'logs.1796250589888.json' }));
  assert.equal(r.code, 'bundle_source_not_found');
  assert.match(r.error, new RegExp(`Searched the upload directory ${UPLOADS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.equal(r.detail.searched_dir, UPLOADS);
  assert.ok(r.detail.tried.length >= 1);
  for (const p of r.detail.tried) assert.ok(p.startsWith(UPLOADS), `only the upload directory is searched: ${p}`);
  assert.equal(r.detail.original_name, 'logs.1796250589888.json');
});

test('R5: containment still holds: a path that escapes the upload directory is refused', async () => {
  const escaped = join(OUTSIDE, 'escape.zip');
  writeFileSync(escaped, writeZip([{ name: 'x.js', data: 'x\n' }]));
  const rel = join('..', basename(OUTSIDE), 'escape.zip');
  const r = read(await handleBundleIngest({ filepath: rel }));
  assert.equal(r.code, 'bundle_source_not_allowed', JSON.stringify(r));
  const abs = read(await handleBundleIngest({ filepath: escaped }));
  assert.equal(abs.code, 'bundle_source_not_allowed');
});
