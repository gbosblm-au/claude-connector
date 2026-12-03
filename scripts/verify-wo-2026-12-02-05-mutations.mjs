#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-02-05-mutations.mjs   (claude-connector v13.52.0, WORK-ORDER-2026-12-02-05 R5)
 *
 * Every pin in src/tests/bundle-path-resolution.test.js shown able to fail,
 * through the shared verifier (scripts/mutation-verifier.mjs): the control
 * must pass, and each mutation, which restores one piece of the 13.51.0
 * behaviour on a scratch copy, must turn its probe red.
 *
 *   node scripts/verify-wo-2026-12-02-05-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const TEST = 'src/tests/bundle-path-resolution.test.js';
const BT = 'src/tools/bundle-tools.js';

const MUTATIONS = [
  { claim: 'R5', name: 'the path is resolved against the working directory again (13.51.0)', pattern: 'the relative path forms',
    edits: [ { file: BT, find: '    const found = resolveUploadPath(a.filepath);\n', replace: '    const found = { path: resolve(String(a.filepath)), resolved_by: \'as_given\', tried: [] };\n' } ] },
  { claim: 'R5', name: 'a relative path is not tried against the upload root', pattern: 'in a category folder',
    edits: [ { file: BT, find: "    candidates.push(['upload_root', resolve(rootAbs, raw)]);\n", replace: "    candidates.push(['upload_root', resolve(raw)]);\n" } ] },
  { claim: 'R5', name: 'the bare file name is not tried in the upload root', pattern: 'the relative path forms',
    edits: [ { file: BT, find: "  candidates.push(['file_name', join(rootAbs, basename(raw))]);\n", replace: '' } ] },
  { claim: 'R5', name: 'the original upload name is not looked up', pattern: 'the original file name',
    edits: [ { file: BT, find: '  if (best) return { path: best.path, resolved_by: \'original_name\', tried };\n', replace: '' } ] },
  { claim: 'R5', name: 'the oldest upload of a name wins', pattern: 'the original file name',
    edits: [ { file: BT, find: '      if (!best || st.mtimeMs > best.mtime) best = { path: p, mtime: st.mtimeMs };', replace: '      if (!best || st.mtimeMs < best.mtime) best = { path: p, mtime: st.mtimeMs };' } ] },
  { claim: 'R5', name: 'the refusal does not name the directory searched', pattern: 'nothing found names the directory',
    edits: [ { file: BT, find: '    `No file at ${raw}. Searched the upload directory ${rootAbs}: ${tried.join(\', \')}, and the stored uploads there by original name "${want}".`,', replace: '    `No file at ${raw}.`,' } ] },
  { claim: 'R5', name: 'the reply does not say what the path resolved to', pattern: 'the relative path forms',
    edits: [ { file: BT, find: '    return ok(found.path === String(a.filepath).trim() ? out : { ...out, source_path: found.path, resolved_by: found.resolved_by, filepath_given: String(a.filepath).trim() });', replace: '    return ok(out);' } ] },
];

process.exitCode = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: TEST, scratchPrefix: 'cn-wo-2026-12-02-05-', only: process.argv[ 2 ] || null } );
