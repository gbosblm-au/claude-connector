#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-13-01-mutations.mjs   (claude-connector v13.57.0; WORK-ORDER-2026-12-13-01 R1, R2, R5, R6, R7, R10, R11)
 *
 * The budget charges the measured line count (R5, at each of the three
 * charges and in the protected-set report); the guaranteed set is stated with
 * its population (R7); the module-move floor honours mandatory: true, with a
 * negative control (R11); module_delete quarantines the last file of an id
 * only once nothing registers or names it (R1(c)); the removal script derives
 * its reference set and stops on a third reference or an unreadable live file
 * (R1(a), (b), R2, Part H); the budget keys are located by line (R10); the gate's stub modules are
 * as long as their entries state, so stub mode still tests a budget (R5). Each
 * mutation breaks the shipped code on a scratch copy; its probe must go red
 * there and be green on the unmutated tree (scripts/mutation-verifier.mjs).
 *
 *   node scripts/verify-wo-2026-12-13-01-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const BUDGET_TEST = 'src/tests/wo-2026-12-13-01-budget.test.js';
const GUARD_TEST = 'src/tests/skill-budget-guard.test.js';
const KEY_TEST = 'src/tests/mandatory-key.test.js';
const FILES_TEST = 'src/tests/module-files.test.js';
const RM_TEST = 'src/tests/wo-2026-12-13-01-remove-module.test.js';
const SM = 'src/tools/skill-modular.js';
const MC = 'src/tools/module-consistency.js';
const MF = 'src/tools/module-files.js';
const RM = 'scripts/wo-2026-12-13-01-remove-module.mjs';
const LC = 'scripts/wo-2026-12-12-06-live-check.mjs';
const GATE = 'scripts/mandatory-load-gate.mjs';
const GATE_TEST = 'src/tests/mandatory-load-gate.test.js';

const m = ( claim, name, test, pattern, file, find, replace ) => ( { claim, name, test, pattern, edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  // R5 / R6: the order of the charge, and each of the three charges in turn.
  // CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R2 route (b), R11): the budget charges the
  // measured file in tokens (moduleTokenCharge); R5 and R6's claim, the file and not the
  // estimate, is pinned on that charge and on each place it is taken.
  m( 'R5', 'the charge reads the estimate', BUDGET_TEST, 'R5 order', SM,
    "  const chars = Number(module?.chars_measured);", "  const chars = Number(module?.line_count_estimate || module?.chars_measured);" ),
  m( 'R6', 'the candidate total reads the estimate', BUDGET_TEST, 'R6: a module whose estimate fits', SM,
    '  const totalCharge = candidates.reduce((n, id) => n + charge(id), 0);', '  const totalCharge = candidates.reduce((n, id) => n + (moduleMap[id]?.line_count_estimate || 0), 0);' ),
  m( 'R6', 'the protected running total reads the estimate', BUDGET_TEST, 'R6, protected share', SM,
    '  let used = [...tier1, ...tier2].reduce((n, id) => n + charge(id), 0);', '  let used = [...tier1, ...tier2].reduce((n, id) => n + (moduleMap[id]?.line_count_estimate || 0), 0);' ),
  m( 'R6', 'each demotable module is charged its estimate', BUDGET_TEST, 'R6: a module whose estimate fits', SM,
    '    const c = charge(id);\n    if (used + c <= allowance) {', '    const c = moduleMap[id]?.line_count_estimate || 0;\n    if (used + c <= allowance) {' ),
  m( 'R5', 'the fill skips entries that state an estimate, as before', BUDGET_TEST, 'R6: a module whose estimate fits', SM,
    '    if (!m || !m.path) continue;\n\n    const modulePath = paths.avaDir + m.path;',
    '    if (!m || m.line_count_estimate || m.line_count || !m.path) continue;\n\n    const modulePath = paths.avaDir + m.path;' ),
  m( 'R5', 'the fill writes the measurement nowhere the guard test reads', GUARD_TEST, 'a stated figure is kept, the file is measured', SM,
    '          m.line_count_measured = count;', '          m.line_count_measured_unused = count;' ),
  m( 'R5', 'the protected-set report measures lines from the estimate', KEY_TEST, 'C9, R7', SM,
    '  const linesMeasured = parts.reduce((n, p) => n + p.lines, 0);\n  const allowance',
    '  const linesMeasured = ids.reduce((n, id) => n + (moduleMap[id]?.line_count_estimate || 0), 0);\n  const allowance' ),
  // R7: the population is in the sentence, and the lines are the files'.
  m( 'R7', 'C-E drops the mandatory-only count from its sentence', BUDGET_TEST, 'R7: C-E states', MC,
    '${guaranteedBy.mandatory_only} mandatory: true only, ', '' ),
  m( 'R7', 'C-E lines are not measured from the files', BUDGET_TEST, 'R7: C-E states', MC,
    '    return s + (f && Number.isFinite(f.lines) ? f.lines : 0);', '    return s + 0;' ),
  m( 'R7', 'the protected-set sentence drops the mandatory-only count', KEY_TEST, 'C9, R7', SM,
    "${count('mandatory')} mandatory: true only, ", '' ),
  m( 'R4', 'the live measurement reports no lines', RM_TEST, 'R2, H: the dry run', LC,
    "bytes: statSync( r.resolved_path_absolute ).size, lines: text ? text.split( '\\n' ).length : 0 } );",
    'bytes: statSync( r.resolved_path_absolute ).size, lines: 0 } );' ),
  // R11: the floor honours mandatory: true exactly.
  m( 'R11', 'the floor ignores mandatory: true', FILES_TEST, 'R11: a mandatory: true module', MF,
    '    const viaMandatory = Boolean(r.entry && r.entry.mandatory === true);', '    const viaMandatory = false;' ),
  m( 'R11', 'the floor reads any truthy mandatory (negative control)', FILES_TEST, 'R11 negative control', MF,
    '    const viaMandatory = Boolean(r.entry && r.entry.mandatory === true);', '    const viaMandatory = Boolean(r.entry && r.entry.mandatory);' ),
  // R1(c): the last file of an unregistered id.
  m( 'R1c', 'a still-registered last file is no longer named as registered', FILES_TEST, 'the last file of an id a manifest still registers', MF,
    '    const stillRegistered = snapshot.registrations.filter((r) => r.id === id).map((r) => r.source);', '    const stillRegistered = [];' ),
  m( 'R1c', 'a surviving co_load does not stop the quarantine', FILES_TEST, 'still named in another entry', MF,
    '      const referencedBy = referencesToId(id, snapshot);', '      const referencedBy = [];' ),
  m( 'R1c', 'no reason is required for an orphan', FILES_TEST, 'named nowhere, with a reason', MF,
    '      } else if (!reason) {', '      } else if (false) {' ),
  m( 'R1c', 'the event does not say why D4.4 let it go', FILES_TEST, 'named nowhere, with a reason', MF,
    '      ...(plan.unregistered_last_file ? { unregistered_last_file: true } : {}),', '' ),
  // Part A: the removal script.
  m( 'H', 'a third reference does not stop the run', RM_TEST, 'a DISPATCH_RULES rule naming the id', RM,
    "  for ( const h of idHits.filter( ( x ) => x.class === 'other' ) ) third.push(", "  for ( const h of idHits.filter( ( x ) => x.class === 'never' ) ) third.push(" ),
  m( 'H', 'a registration in a fragment is not a third reference', RM_TEST, 'a registration in a fragment or CORE', RM,
    "  for ( const key of regEntries ) if ( ! key.startsWith( 'MANIFEST_APPEND.json#' ) ) third.push(", "  for ( const key of regEntries ) if ( false ) third.push(" ),
  m( 'H', 'an unparseable live file is treated as readable', RM_TEST, 'stops R1', RM,
    '  if ( ! appendSrc || appendSrc.json === null ) {', '  if ( ! appendSrc ) {' ),
  m( 'R1b', 'the holder co_load is left in place', RM_TEST, 'applied, verified, backed up', RM,
    '    h.adjacency.co_load = h.adjacency.co_load.filter( ( x ) => x !== id );', '' ),
  m( 'R1a', 'the notes are replaced rather than extended', RM_TEST, 'applied, verified, backed up', RM,
    "  next.notes = typeof next.notes === 'string' && next.notes.length ? `${ next.notes } ${ note }` : note;", '  next.notes = note;' ),
  m( 'R1a', 'a non-numeric version is guessed at', RM_TEST, 'is not guessed at', RM,
    "  const m = /^(\\d+)\\.(\\d+)$/.exec( String( v ?? '' ).trim() );", "  const m = /^(\\d+)\\.(\\d+)/.exec( String( v ?? '' ).trim() );" ),
  m( 'D4', 'a module lost after the change passes the judge', RM_TEST, 'D4 judge', RM,
    '    if ( lost.length ) failures.push( { query: before[ i ].query, lost } );', '' ),
  m( 'R2', 'the id matcher matches a prefix', RM_TEST, 'whole-token matching', RM,
    '  return new RegExp( `(^|[^A-Za-z0-9_-])${ escapeRe( id ) }($|[^A-Za-z0-9_-])` );', '  return new RegExp( escapeRe( id ) );' ),
  // R5 in the gate's stub mode: a stub is as long as its entry says.
  m( 'R5', 'the gate writes three-line stubs again', GATE_TEST, 'taking the protection away goes red', GATE,
    '  const n = Math.max( 3, Math.floor( stated ) );', '  const n = 3;' ),
  // R10: the budget keys, located.
  m( 'R10', 'a nested budget object is taken for the top-level one', BUDGET_TEST, 'R10, D8', LC,
    "      if ( depth === 1 && name === 'budget' && /^\\s*:/.test( raw.slice( end + 1 ) ) ) { start = end + 1; break; }",
    "      if ( name === 'budget' && /^\\s*:/.test( raw.slice( end + 1 ) ) ) { start = end + 1; break; }" ),
];

process.exitCode = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: BUDGET_TEST, scratchPrefix: 'wo-2026-12-13-01-conn-', only: process.argv[ 2 ] || null } );
