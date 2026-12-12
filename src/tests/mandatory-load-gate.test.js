// src/tests/mandatory-load-gate.test.js  (claude-connector v13.55.0, WORK-ORDER-2026-12-12-05 R4)
// ---------------------------------------------------------------------------
// The standing mandatory-load gate (scripts/mandatory-load-gate.mjs), driven
// through the real skill_compile handler on throwaway volumes. The fixture
// reproduces the 1.4 shape in miniature: an always_load router whose co_load
// takes the line budget from a mandatory module the query had selected.
// ---------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SELF_MODEL_ENABLED = 'false';
process.env.WP_SKILL_URL = '';
const SM = await import( '../tools/skill-modular.js' );
const G = await import( '../../scripts/mandatory-load-gate.mjs' );

const mod = ( id, lines, extra = {} ) => ( { id, path: `modules/x/${ id }.md`, category: 'x', line_count_estimate: lines, triggers: {}, ...extra } );

/** The router listed first, so its co_load is reached before the anchor's. */
function manifest( { routerAlways, routerCoLoad } ) {
  return {
    manifest_append_version: 'fixture',
    modules: [
      mod( 'router', 30, { ...( routerAlways ? { always_load: true } : {} ), adjacency: { co_load: routerCoLoad } } ),
      mod( 'anchor', 131, { always_load: true, adjacency: { co_load: [ 'tools-priority' ] } } ),
      mod( 'lexical', 95, { triggers: { keywords: [ 'python' ] } } ),
      mod( 'tools-priority', 220, { mandatory: true } ),
      mod( 'heavy', 100 ),
    ],
  };
}
const BEFORE = manifest( { routerAlways: false, routerCoLoad: [] } );
const QUERIES = [ 'fix the python import' ];

test( 'R4: a co_load that takes a mandatory module\'s budget fails the gate, naming the module and the query', async () => {
  const r = await G.runMandatoryLoadGate( { compile: SM.handleSkillCompile, before: BEFORE,
    after: manifest( { routerAlways: true, routerCoLoad: [ 'heavy' ] } ), queries: QUERIES } );
  assert.equal( r.pass, false );
  assert.deepEqual( r.evicted, [ { id: 'tools-priority', query: 'fix the python import' } ] );
  assert.ok( r.before[ 0 ].loaded.includes( 'tools-priority' ) );
  assert.ok( ! r.after[ 0 ].loaded.includes( 'tools-priority' ) );
} );

test( 'R4: the same router always_load without the co_load passes, and the router loads', async () => {
  const r = await G.runMandatoryLoadGate( { compile: SM.handleSkillCompile, before: BEFORE,
    after: manifest( { routerAlways: true, routerCoLoad: [] } ), queries: QUERIES } );
  assert.equal( r.pass, true );
  assert.deepEqual( r.mandatory_modules, [ 'tools-priority' ] );
  assert.ok( r.after[ 0 ].loaded.includes( 'router' ) );
  assert.ok( ! r.after[ 0 ].loaded.includes( 'heavy' ) );
} );

test( 'R4: the judge is per module and per query, and a module loaded in neither compile is a note, not an eviction', () => {
  const v = G.judgeMandatoryLoad( [ 'a', 'b', 'c' ],
    [ { query: 'q1', loaded: [ 'a', 'b' ] }, { query: 'q2', loaded: [ 'a' ] } ],
    [ { query: 'q1', loaded: [ 'a' ] }, { query: 'q2', loaded: [ 'a' ] } ] );
  assert.equal( v.pass, false );
  assert.deepEqual( v.evicted, [ { id: 'b', query: 'q1' } ] );
  assert.deepEqual( v.never_loaded, [ 'c' ] );
  assert.deepEqual( G.mandatoryIdsOf( { modules: [ { id: 'x', mandatory: true }, { id: 'y' } ] }, null ), [ 'x' ] );
} );
