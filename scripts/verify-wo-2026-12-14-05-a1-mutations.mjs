#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-14-05-a1-mutations.mjs   (claude-connector v13.67.0)
 *
 * WORK-ORDER-2026-12-14-05 Amendment 1, with Brian's rulings "Stop listing
 * phantoms anywhere" and "Keep it and add selfgov": the filter decides on the
 * loader's resolved path; the loaded lists name only assembled modules, and
 * what was selected and not assembled is reported (and logged by the
 * recompile, and read by the always-load census); the restricted allowlist's
 * frontier and selfgov prefixes; the A2 prefix walk.
 *
 * Each mutation breaks the shipped code on a scratch copy; its probe must go
 * red there and be green on the unmutated tree (scripts/mutation-verifier.mjs).
 *
 *   node scripts/verify-wo-2026-12-14-05-a1-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-14-05-a1.test.js';
const SM = 'src/tools/skill-modular.js';
const WALK = 'scripts/wo-2026-12-14-05-a2-prefix-walk.mjs';

const m = ( claim, name, pattern, file, find, replace, test = T ) => ( { claim, name, test, pattern, edits: [ { file, find, replace } ] } );
const FILTER = '  const accessFilter = filterModuleAccess(survivingIds, (id) => resolveModulePath(id, { paths, manifest }).resolved_path, moduleAccessLevel);';

const MUTATIONS = [
  // A1-R2: the loader's resolution.
  m( 'A1', 'the filter reads the entry, not the resolution', 'the compile passes the filter resolveModulePath', SM, FILTER,
    '  const accessFilter = filterModuleAccess(survivingIds, (id) => (moduleMap[id] && moduleMap[id].path) || null, moduleAccessLevel);' ),
  m( 'A1', 'the filter decides on the first entry, the loader loads the last', 'a duplicate id is decided on the entry the compile loads', SM, FILTER,
    '  const accessFilter = filterModuleAccess(survivingIds, (id) => ((manifest.modules || []).find((x) => x.id === id) || {}).path || null, moduleAccessLevel);' ),
  // The ruling: the loaded lists.
  m( 'RULING', 'modules_loaded names every selected id again', 'the loaded lists name only what was assembled', SM,
    '    modules_loaded:          loadedList,', '    modules_loaded:          [...orderedIds, SELF_CHECK_ID],' ),
  m( 'RULING', 'a missing self-check is listed', 'no self-check file means no self-check id', SM,
    '  const loadedList = [...loadedIds, ...(selfCheckPart ? [SELF_CHECK_ID] : [])];', '  const loadedList = [...loadedIds, SELF_CHECK_ID];' ),
  m( 'RULING', 'specialist_count counts the selection', 'the loaded lists name only what was assembled', SM,
    '    specialist_count:        loadedIds.length,', '    specialist_count:        orderedIds.length,' ),
  m( 'RULING', 'selection names every selected id', 'selection, which the response does not carry', SM,
    '    selection:               loadedList.map(id => ({ id, tier: tierOf(id) })),', '    selection:               [...orderedIds, SELF_CHECK_ID].map(id => ({ id, tier: tierOf(id) })),' ),
  m( 'RULING', 'nothing is reported as not assembled', 'what was selected and not assembled is reported', SM,
    '    .filter((id) => (id === SELF_CHECK_ID ? !selfCheckPart : !assembledSet.has(id)))', '    .filter(() => false)' ),
  m( 'RULING', 'the compile response drops the report', 'what was selected and not assembled is reported', SM,
    '          selected_without_file:   result.selected_without_file,\n', '' ),
  m( 'RULING', 'the recompile skips an unassembled id silently', 'criterion 9', SM,
    "    log('warn', `skill_recompile: selected module ${missing.id} has no registered module file in the merged manifest; not loaded (${missing.reason})`);",
    '    void missing;', 'src/tests/wo-2026-12-02-04.test.js' ),
  m( 'RULING', 'the census misses an unassembled module', 'registered but not loaded fails', 'src/tools/always-load-census.js',
    '    ...( Array.isArray( body.selected_without_file ) ? body.selected_without_file.map( ( x ) => String( x && x.id ) ) : [] ) ] ) ];',
    '    ] ) ];', 'src/tests/always-load-census.test.js' ),
  // A2: the allowlist.
  m( 'A2', 'frontier is misspelt again', 'frontiers-emotional and selfgov are visible at restricted', SM,
    "  'modules/frontiers-emotional/',", "  'modules/frontier/'," ),
  m( 'A2', 'selfgov is not on the list', 'frontiers-emotional and selfgov are visible at restricted', SM,
    "  'modules/selfgov/',\n", '' ),
  m( 'A2', 'self-governance is replaced, as written', 'frontiers-emotional and selfgov are visible at restricted', SM,
    "  'modules/philosophy/',\n  'modules/alignment/',\n  'modules/self-governance/',\n", "  'modules/philosophy/',\n  'modules/alignment/',\n" ),
  // A2: the walk.
  m( 'A2', 'no misspelling is recognised', 'the walk reports matches, a misspelling and absent categories', WALK,
    '  return dirs.filter((d) => d !== name && (', '  return dirs.filter((d) => false && (' ),
  m( 'A2', 'the walk reads registrations only, not the disk', 'the walk reports matches, a misspelling and absent categories', WALK,
    "    if (f.kind !== 'module') continue;", '    continue;' ),
  m( 'A2', 'every newly visible module is reported as blocked at standard', 'the walk reports matches, a misspelling and absent categories', WALK,
    '      newly.push({ id: m.id, category: d, blocked_at_standard: !std.visible, standard_reason: std.reason });',
    '      newly.push({ id: m.id, category: d, blocked_at_standard: true, standard_reason: std.reason });' ),
  m( 'A2', 'the before count uses this list', 'the walk reports matches, a misspelling and absent categories', WALK,
    '    const b = visibleUnder(RESTRICTED_ALLOWED_PREFIXES_13_66_0, m);', '    const b = visibleUnder(RESTRICTED_ALLOWED_PREFIXES, m);' ),
  m( 'A1', '--resolve reports a file that is not checked', 'A1-R1: --resolve answers from resolution', WALK,
    '    file_exists: !!r.resolved_path_absolute && existsSync(r.resolved_path_absolute) };', '    file_exists: !!r.resolved_path_absolute };' ),
];

const only = process.argv[ 2 ] || null;
process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-14-05-a1-', only } ) );
