#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-02-03-mutations.mjs   (claude-connector v13.50.0, WORK-ORDER-2026-12-02-03)
 *
 * Every pin in src/tests/always-load-census.test.js shown able to fail,
 * through the shared verifier (scripts/mutation-verifier.mjs): the control
 * must pass with tests executed, the mutation (text found exactly once, on a
 * scratch copy) must turn the probe red.
 *
 *   node scripts/verify-wo-2026-12-02-03-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const TEST = 'src/tests/always-load-census.test.js';
const AL = 'src/tools/always-load-census.js';
const C8 = 'scripts/criterion8-check.mjs';

const MUTATIONS = [
  // CHANGED (13.56.0, WORK-ORDER-2026-12-12-06 R6): the declared set also takes registrations carrying
  // mandatory: true, so the line this mutation finds reads differently; the mutation is the same one.
  { claim: 'A4', name: 'the meta_always_load array is not walked as declared', pattern: 'the state the order found',
    edits: [ { file: AL, find: '  const declared = sorted( [ ...metaAlwaysLoad.map( ( e ) => e.id ), ...registrations.filter( ( r ) => r.always_load || r.mandatory ).map( ( r ) => r.id ) ] );',
      replace: '  const declared = sorted( [ ...registrations.filter( ( r ) => r.always_load || r.mandatory ).map( ( r ) => r.id ) ] );' } ] },
  { claim: 'A4', name: 'the array is tolerated as long as it agrees', pattern: 'the state the order found',
    edits: [ { file: AL, find: '  if ( metaAlwaysLoad.length ) {', replace: '  if ( false ) {' } ] },
  { claim: 'A4', name: 'the comparison is one-directional: loaded-but-not-registered passes', pattern: 'loaded but not registered fails',
    edits: [ { file: AL, find: "  report( minus( L, R ), 'loaded but not registered' );\n", replace: '' },
      { file: AL, find: "  report( minus( L, D ), 'loaded but not declared' );\n", replace: '' } ] },
  // CHANGED 13.67.0 (WO-2026-12-14-05 Amendment 1): modules_loaded now names only assembled
  // modules and a skipped file is reported in selected_without_file, so trusting the reported list
  // alone is no longer the fault. The fault is trusting it AND ignoring that report; both are mutated.
  { claim: 'A4', name: 'loaded is taken from modules_loaded as reported, so a skipped file looks loaded', pattern: 'registered but not loaded fails',
    edits: [ { file: AL, find: "  const loaded = reported.filter( ( id ) => parts.has( id ) || ( 'meta-self-check' === id && !! selfCheck && existsSync( selfCheck ) ) );",
      replace: '  const loaded = reported; void parts; void selfCheck;' },
      { file: AL, find: "    ...( Array.isArray( body.selected_without_file ) ? body.selected_without_file.map( ( x ) => String( x && x.id ) ) : [] ) ] ) ];",
        replace: '    ] ) ];' } ] },
  { claim: 'A3', name: 'frontmatter disagreements are not checked', pattern: 'a frontmatter disagreement with no record',
    edits: [ { file: AL, find: '    if ( null === f.frontmatter_always_load || f.frontmatter_always_load === f.registered_always_load ) continue;',
      replace: '    continue;' } ] },
  { claim: 'A3', name: 'a reconciliation without a date is accepted', pattern: 'a frontmatter disagreement with no record',
    edits: [ { file: AL, find: "    && 'string' === typeof rec.recorded && /^\\d{4}-\\d{2}-\\d{2}$/.test( rec.recorded );", replace: ';' } ] },
  { claim: 'A5', name: 'the floor leaves CORE.md out', pattern: 'every loaded file and CORE.md',
    edits: [ { file: AL, find: '    parts: [ core, ...parts ], modules: sum( parts ), with_core: sum( [ core, ...parts ] ),',
      replace: '    parts: [ core, ...parts ], modules: sum( parts ), with_core: sum( parts ),' } ] },
  { claim: 'A5', name: 'the floor counts tokens over the whole body instead of per file', pattern: 'every loaded file and CORE.md',
    edits: [ { file: AL, find: "    return { id, path: rel, bytes: buf.length, chars: text.length, lines: linesOf( text ), tokens_est: tokensOf( text ) };",
      replace: "    return { id, path: rel, bytes: buf.length, chars: text.length, lines: linesOf( text ), tokens_est: Math.floor( text.length / 4 ) };" } ] },
  { claim: 'C', name: 'over_cap is not part of the criterion', pattern: 'over the token cap fails it',
    edits: [ { file: C8, find: '    pass: 0 === alwaysDemoted.length && 0 === alwaysMissing.length && expectedPresent && false === overCap,',
      replace: '    pass: 0 === alwaysDemoted.length && 0 === alwaysMissing.length && expectedPresent,' } ] },
  // CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R11): criterion 8's specialist case is on a token budget.
  { claim: 'C', name: 'the expected specialist is not required', pattern: 'a small token budget demotes a specialist',
    edits: [ { file: C8, find: '    pass: 0 === alwaysDemoted.length && 0 === alwaysMissing.length && expectedPresent && false === overCap,',
      replace: '    pass: 0 === alwaysDemoted.length && 0 === alwaysMissing.length && false === overCap,' } ] },
  { claim: 'C', name: 'an always_load demotion is not part of the criterion', pattern: 'over the token cap fails it',
    edits: [ { file: C8, find: '    pass: 0 === alwaysDemoted.length && 0 === alwaysMissing.length && expectedPresent && false === overCap,',
      replace: '    pass: expectedPresent && false !== overCap,' } ] },
  // CHANGED (13.56.0): the pin's test now names the 13.56.0 hash; without this the pattern matched no test.
  // CHANGED (13.57.0, WORK-ORDER-2026-12-13-01 R5): and now the 13.57.0 hash, for the same reason.
  // CHANGED (13.58.0, WORK-ORDER-2026-12-13-02 R4): and the 13.58.0 hash.
  // CHANGED (13.59.0, WORK-ORDER-2026-12-13-03): the pin names 13.59.0's hash for both files, and
  // skill-occupancy.js is now pinned as changed, so each file has its own mutation.
  { claim: '14', name: 'skill_compile is edited', pattern: 'carry the 13',
    edits: [ { file: 'src/tools/skill-modular.js', find: 'export function getModularPaths() {', replace: 'export function getModularPaths() { // edited' } ] },
  { claim: '14', name: 'the occupancy charge is edited', pattern: 'carry the 13',
    edits: [ { file: 'src/tools/skill-occupancy.js', find: 'export const TOKENS_PER_CHAR = 0.3;', replace: 'export const TOKENS_PER_CHAR = 0.3; // edited' } ] },
];

process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: TEST, scratchPrefix: 'cn-120203-mut-', only: process.argv[ 2 ] || null } ) );
