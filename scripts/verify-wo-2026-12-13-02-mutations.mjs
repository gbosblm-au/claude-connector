#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-13-02-mutations.mjs   (claude-connector v13.58.0; WORK-ORDER-2026-12-13-02 R1 to R6, Part G)
 *
 * The unmeasurable-file fallback charges line_count before line_count_estimate
 * and the answer names it (R4); the gate says what a stub run cannot see and
 * whose figure it reports (R5, R6); the protected-set notes state the whole
 * figure (R6); the self-calibration entry follows its body, three fields and
 * nothing else, the body untouched, Brian quoted, every reference named (R1
 * to R3, Part G). Each mutation breaks the shipped code on a scratch copy; its
 * probe must go red there and be green on the unmutated tree
 * (scripts/mutation-verifier.mjs).
 *
 *   node scripts/verify-wo-2026-12-13-02-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-13-02.test.js';
const SM = 'src/tools/skill-modular.js';
const GATE = 'scripts/mandatory-load-gate.mjs';
const UP = 'scripts/wo-2026-12-13-02-entry-update.mjs';

const m = ( claim, name, pattern, file, find, replace ) => ( { claim, name, test: T, pattern, edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  // R4. CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R2 route (b), R11): a file that
  // cannot be measured is charged nothing and named; no stated line figure is a
  // charge, so the line_count-before-estimate order has no code to pin. The rest of
  // R4 (named in the answer, with why) is pinned on the token basis.
  m( 'R4', 'a stated line figure is charged for a missing file', 'a file that cannot be measured is charged nothing', SM,
    '  return Number.isFinite(chars) && chars > 0 ? chargeTokens(chars + 2) : 0;', '  return Number.isFinite(chars) && chars > 0 ? chargeTokens(chars + 2) : (module?.line_count || 0) * 40;' ),
  m( 'R4', 'no fallback is reported', 'a file that cannot be measured is charged nothing', SM,
    '    if (moduleTokenCharge(m) > 0) continue;', '    continue;' ),
  m( 'R4', 'the fallback is named only in the log (no note in the answer)', 'a file that cannot be measured is charged nothing', SM,
    '          ...(result.budget_fallbacks.length ? { budget_fallback_note:', '          ...(false ? { budget_fallback_note:' ),
  m( 'R4', 'the reason the file was not measured is lost', 'a file that cannot be measured is charged nothing', SM,
    "      why: whyOf.get(id) || (m && m.path ? 'not measured' : (m ? 'no path in the registration' : 'not registered in the merged manifest')) });", "      why: 'not measured' });" ),
  m( 'R4', 'a measured module is reported as a fallback', 'a measured module is not a fallback', SM,
    '    if (moduleTokenCharge(m) > 0) continue;', '    if (false) continue;' ),
  // R5, R6: the gate
  m( 'R5', 'the header no longer says a passing stub run is not evidence', 'the gate header states the stub-fixture blind spot', GATE,
    ' * real files. A passing stub run is not evidence about estimate-versus-measure', ' * real files. A passing stub run is evidence about estimate-versus-measure' ),
  m( 'R5', 'a stub run claims divergence is observable', 'a stub run says divergence is not observable', GATE,
    '    estimate_divergence_observable: Boolean( volume ),', '    estimate_divergence_observable: true,' ),
  m( 'R6', 'a stub run does not say its figures are the subset', 'a stub run says divergence is not observable', GATE,
    "        + 'Its protected-set figures are that subset, not the live guaranteed set, and a pass says nothing about line_count_estimate against the real files (only --volume can).',",
    "        + 'Figures as measured.'," ),
  m( 'R6', 'the over-ceiling note drops the bytes and tokens', 'an over-ceiling note states the whole protected set', SM,
    '  const whole = `${ids.length} modules, ${linesMeasured} lines, ${bytes} bytes, ${tokensCharged} tokens charged (${tokensQuarter} on ceil(chars / 4))`;',
    '  const whole = `${ids.length} modules, ${linesMeasured} lines`;' ),
  // R1 to R3, Part G: the entry
  m( 'C1', 'the count is written from expectation', 'C1 to C5', UP, '  e.line_count_estimate = body.lines;', '  e.line_count_estimate = 54;' ),
  m( 'C2', 'the summary keeps the old clause', 'C1 to C5', UP, '  e.summary = e.summary.replace( OLD_CLAUSE, NEW_CLAUSE );', '' ),
  m( 'C3', 'the note does not quote Brian', 'C1 to C5', UP,
    '  const note = `${ appliedOn } (v${ to }, ${ ORDER } R1, R2): ${ ID } follows its module body. Brian\'s instruction, verbatim: "${ QUOTE }". `',
    '  const note = `${ appliedOn } (v${ to }, ${ ORDER } R1, R2): ${ ID } follows its module body. `' ),
  m( 'C4', 'a fourth key of the entry may change', 'the entry diff fails on a fourth key', UP,
    '    else if ( keys.some( ( k ) => ! allowedKeys.includes( k ) ) ) problems.push(', '    else if ( false ) problems.push(' ),
  m( 'C5', 'a body that is not 57 lines is accepted', 'lines stops the run', UP,
    '  if ( ! body.present || body.version !== BODY.version || body.lines !== BODY.lines ) {', '  if ( ! body.present || body.version !== BODY.version ) {' ),
  m( 'G', 'a registration in MANIFEST.json does not stop the run', 'because the compile would read that one', UP,
    '  if ( elsewhere.length ) {', '  if ( false ) {' ),
  m( 'G', 'references are not shown before the write', 'every place besides the registration is named', UP,
    "  if ( ( other.length || phraseOutside.length ) && ! flag( '--accept-references' ) ) {", '  if ( false ) {' ),
  m( 'G', 'a third state is written over', 'is refused, not written over', UP,
    "  if ( st.state === 'third' ) {", '  if ( false ) {' ),
  m( 'G', 'an unparseable live file is treated as readable', 'second falsifier', UP,
    '  if ( ! appendSrc || appendSrc.json === null ) {', '  if ( ! appendSrc ) {' ),
];

process.exitCode = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-13-02-conn-', only: process.argv[ 2 ] || null } );
