#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-14-03-mutations.mjs   (claude-connector v13.64.0)
 *
 * WORK-ORDER-2026-12-14-03, ruling of 2026-12-14 15:39: the scope check's
 * manifest structure and list-position repair. POST /ti-skill-check-scope
 * selects through computeScopeCheck, which reads the compile's merged
 * manifest as a list, names each module by its id, reads both trigger shapes,
 * loads the file the compile would assemble, and leaves the matcher as it
 * was (score, 0.3, at most three, six always-loaded ids).
 *
 * Each mutation breaks the shipped code on a scratch copy; its probe must go
 * red there and be green on the unmutated tree (scripts/mutation-verifier.mjs).
 *
 *   node scripts/verify-wo-2026-12-14-03-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-14-03.test.js';
const SM = 'src/tools/skill-modular.js';
const SRV = 'src/server-http.js';

const m = ( claim, name, pattern, file, find, replace, test = T ) => ( { claim, name, test, pattern, edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  m( 'S1', 'each module is named by its list position again', 'is offered by its id, with its registered file', SM,
    "    if (entry && typeof entry.id === 'string' && entry.id) byId.set(entry.id, entry);",
    "    if (entry && typeof entry.id === 'string' && entry.id) byId.set(String(byId.size), entry);" ),
  m( 'S1', 'an object-shaped triggers entry has no terms again', 'is offered by its id, with its registered file', SM,
    "  } else if (source && typeof source === 'object') {", '  } else if (false) {' ),
  m( 'S1', 'the module file is looked up by id under modules/ again', 'is offered by its id, with its registered file', SM,
    '    const file = resolveModulePath(id, { paths, manifest }).resolved_path_absolute;',
    "    const file = paths.avaDir + 'modules/' + id + '.md';" ),
  m( 'S2', 'MANIFEST.json is read alone, not merged', 'registered only in MANIFEST_APPEND.json', SM,
    '  const manifest = loadMergedManifest(paths, readJsonFile, { quiet: true }).manifest;',
    '  const manifest = readJsonFile(paths.manifestFile, { modules: [] });' ),
  m( 'S2', 'the manifest beside SKILL.md is read again', 'the decoy MANIFEST.json beside SKILL.md is not read', SM,
    '  const manifest = loadMergedManifest(paths, readJsonFile, { quiet: true }).manifest;',
    "  const manifest = loadMergedManifest({ ...paths, manifestFile: paths.avaDir + '../MANIFEST.json', manifestAppendFile: paths.avaDir + '../none.json' }, readJsonFile, { quiet: true }).manifest;" ),
  m( 'S2', 'the route reads its own manifest again', 'selects through computeScopeCheck and reads no manifest itself', SRV,
    '  try {\n    return res.json(computeScopeCheck({',
    '  const manifestPath = SKILL_BASE_DIR ? pathJoin(SKILL_BASE_DIR, "MANIFEST.json") : null;\n  try {\n    return res.json(computeScopeCheck({' ),
  m( 'S3', 'a loaded module is offered again', 'a loaded module, named by id, is not offered again', SM,
    '    if (loaded.has(id) || SCOPE_CHECK_ALWAYS_LOADED.includes(id)) continue;',
    '    if (SCOPE_CHECK_ALWAYS_LOADED.includes(id)) continue;' ),
  m( 'S3', 'an always-loaded id is offered', 'the six always-loaded ids are never offered', SM,
    '    if (loaded.has(id) || SCOPE_CHECK_ALWAYS_LOADED.includes(id)) continue;',
    '    if (loaded.has(id)) continue;' ),
  m( 'S3', 'a module with no file is added', 'a selected module with no file is reported and not added', SM,
    '    if (!file || !existsSync(file)) {', '    if (!file) {' ),
  m( 'S3', 'a check adds four', 'at most three modules per check', SM,
    '  const selected = selectScopeModules(manifest, conversationText, loaded).slice(0, SCOPE_CHECK_MAX_NEW);',
    '  const selected = selectScopeModules(manifest, conversationText, loaded).slice(0, SCOPE_CHECK_MAX_NEW + 1);' ),
  m( 'S4', 'a term that is not a non-empty string is kept', 'reads both registered shapes and nothing else', SM,
    "  return terms.filter((t) => typeof t === 'string' && t.trim() !== '');", '  return terms.map(String);' ),
  // Every field of an object-shaped triggers is read, task_class included.
  m( 'S4', 'every field of an object-shaped triggers is read as terms', 'an entry with no keyword, phrase or subject list has no terms', SM,
    '    for (const list of SCOPE_TRIGGER_LISTS) {\n      if (Array.isArray(source[list])) terms = terms.concat(source[list]);',
    '    for (const list of Object.keys(source)) {\n      terms = terms.concat(source[list]);' ),
];

const only = process.argv[ 2 ] || null;
process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-14-03-', only } ) );
