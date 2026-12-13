#!/usr/bin/env node
/**
 * scripts/verify-tenax-2026-10-24-02-mutations.mjs   (claude-connector v13.42.0)
 *
 * The named mutations of TENAX-2026-10-24-02 (the frame lane), connector
 * half: the compile holds MANIFEST.json budget.frame_lane_lines back from its
 * specialist allowance. Run through scripts/mutation-verifier.mjs: for each,
 * the claim's probe passes on this tree with at least one test executed, the
 * mutation is applied to a scratch copy (each patched text occurring exactly
 * once), and the same probe must then FAIL.
 *
 * The gateway half (the draw charged to the lane, the over-lane exclusion,
 * the refusals, the measurement) is Gateway 2.279.0
 * scripts/verify-module-draw-mutations.mjs.
 *
 *   npm run tenax-2026-10-24-02:mutations
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );

const T = 'src/tests/frame-lane.test.js';
const SM = 'src/tools/skill-modular.js';

// CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R2 route (b), R5, R11): the lane's
// arithmetic is retired with the line ceiling (src/tests/frame-lane.test.js says
// why), so its five mutations, which edited resolveLineBudget and the line
// allowance, have no code to edit. The two claims that replace them are pinned:
// no line key or lane changes a compile, and nothing exports a line resolver.
const MUTATIONS = [
  { claim: 'C-FLANE-NOT-READ', name: 'a line key binds the compile again', test: T, pattern: 'C-FLANE-NOT-READ',
    edits: [ { file: SM, find: '    earned, total: candidateMap, cap: tokenCap.cap, fixed: fixedTokens,',
      replace: '    earned, total: candidateMap, cap: (manifest.budget && manifest.budget.max_compiled_lines) ? fixedTokens : tokenCap.cap, fixed: fixedTokens,' } ] },
  { claim: 'C-FLANE-NO-PROBLEM', name: 'a line-budget resolver is exported again', test: T, pattern: 'C-FLANE-NO-PROBLEM',
    edits: [ { file: SM, find: 'export function moduleTokenCharge(module) {', replace: 'export function resolveLineBudget() { return null; }\nexport function moduleTokenCharge(module) {' } ] },
];

const only = process.argv[ 2 ] || null;
const code = verifyMutations( {
  root:          ROOT,
  mutations:     MUTATIONS,
  defaultTest:   T,
  scratchPrefix: 'tenax-2026-10-24-02-mutations-',
  only,
  nodeArgs:      [ '--experimental-test-module-mocks' ],
} );
const claims = new Set( MUTATIONS.map( ( m ) => m.claim ) );
console.log( `${ claims.size } claims carry named mutations (the compile half of TENAX-2026-10-24-02).` );
process.exit( code );
