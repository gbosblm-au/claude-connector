// src/tests/frame-lane.test.js  (claude-connector v13.42.0; CHANGED in v13.59.0)
// ---------------------------------------------------------------------------
// TENAX-2026-10-24-02, the connector half, as it stands from v13.59.0.
//
// Until v13.58.0, MANIFEST.json budget.frame_lane_lines was held back from the
// compile's LINE allowance (max - core - lane), so the gateway's one drawn
// module per session had lines no compiled module could take. Gateway 2.280.0
// already refuses the key by name as obsolete (the draw is charged to no
// allocation). WORK-ORDER-2026-12-13-03 R2 route (b), R5 and R11 remove the
// line ceiling from the connector: max_compiled_lines, core_reserve_lines and
// frame_lane_lines are read by no admission path, and the comparison went with
// the read (P4). The lane therefore has nothing to be reserved from.
//
// CHANGED: the four tests that pinned the lane's arithmetic
// (C-FLANE-NO-COMPILE-DELTA, C-FLANE-ZERO-DISABLES, C-FLANE-CEILING-FLOOR, and
// "the lane is subtracted from the allowance") are replaced by the two that
// state what is true now:
//
//   C-FLANE-NOT-READ     no line key and no lane value, well-formed or not,
//                        changes a compile: body, modules and demotions are
//                        byte-identical with the keys absent
//   C-FLANE-NO-PROBLEM   no lane problem is reported, and the line-budget
//                        resolver is no longer exported, so nothing can read
//                        a line ceiling that does not bind
//
// Drives the real skill_compile handler against a volume
// (helpers/compile-volume.js). The fixture's cooking module is 400 lines and
// only lexical; under 13.58.0 these budgets demoted it.
// ---------------------------------------------------------------------------

import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { buildCompileVolume } from './helpers/compile-volume.js';

process.env.TS_CLIENT_MODE = 'owner';
process.env.AVA_PERSON_PRIOR_ENABLED = 'false';

const SM = await import( '../tools/skill-modular.js' );

let vol = null;
afterEach( () => { if ( vol ) vol.cleanup(); vol = null; } );

const QUERY = { query: 'garden and cooking', session_id: 'lane-1' };

/** One real compile against a fresh volume with this budget. */
async function compile( budget ) {
  if ( vol ) vol.cleanup();
  vol = buildCompileVolume( budget );
  const r = await SM.handleSkillCompile( QUERY );
  vol.cleanup();
  vol = null;
  return { text: r.content[ 0 ].text, body: JSON.parse( r.content[ 0 ].text ) };
}

/** The compile itself: what was selected and what was sent. */
const selectionHash = ( b ) => createHash( 'sha256' ).update( JSON.stringify( {
  content: b.content, modules_loaded: b.modules_loaded, line_count: b.line_count, specialist_count: b.specialist_count,
  demoted: b.occupancy.truncation.demoted,
} ) ).digest( 'hex' );

describe( 'TENAX-2026-10-24-02 frame lane (compile), from v13.59.0', () => {
  test( 'C-FLANE-NOT-READ: no line key and no lane value changes the compile', async () => {
    const base = await compile( {} );
    assert.deepEqual( [ ...base.body.modules_loaded ].sort(), [ 'always-meta', 'cooking', 'garden', 'meta-self-check' ] );
    for ( const budget of [
      { max_compiled_lines: 300, core_reserve_lines: 250 },
      { max_compiled_lines: 900, core_reserve_lines: 250, frame_lane_lines: 350 },
      { max_compiled_lines: 300, core_reserve_lines: 250, frame_lane_lines: 9999 },
      { max_compiled_lines: 300, core_reserve_lines: 250, frame_lane_lines: 'twelve' },
      { frame_lane_lines: -4 },
    ] ) {
      const r = await compile( budget );
      assert.equal( selectionHash( r.body ), selectionHash( base.body ), JSON.stringify( budget ) );
      assert.deepEqual( r.body.occupancy.truncation.demoted, [], JSON.stringify( budget ) );
    }
  } );

  test( 'C-FLANE-NO-PROBLEM: no lane problem is reported and no line-budget resolver is exported', async () => {
    const r = await compile( { max_compiled_lines: 300, core_reserve_lines: 250, frame_lane_lines: 9999 } );
    assert.equal( r.text.includes( 'frame_lane' ), false, 'the response names no lane' );
    assert.deepEqual( r.body.occupancy.line_budget, { enforced: false, lines_returned: r.body.line_count } );
    assert.equal( SM.resolveLineBudget, undefined );
    assert.equal( SM.budgetLines, undefined );
  } );
} );
