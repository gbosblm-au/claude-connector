// src/tests/mandatory-load-gate.test.js  (claude-connector v13.56.0; first shipped in 13.55.0, WORK-ORDER-2026-12-12-05 R4)
// ---------------------------------------------------------------------------
// The standing mandatory-load gate (scripts/mandatory-load-gate.mjs), driven
// through the real skill_compile handler on throwaway volumes.
//
// CHANGED (13.56.0, WORK-ORDER-2026-12-12-06 R4, R11). In 13.55.0 the eviction
// fixture compiled against { budget: {} }, so the budget it tested was
// whatever default skill-modular.js applied, and its eviction depended on
// mandatory: true being ignored. Both premises are gone: the loader now reads
// mandatory: true (R6), and the fixture writes its own budget into
// MANIFEST.json. The eviction is now produced the only way it still can be,
// by a change that takes the protection away (the R11 negative control), and
// the test shows that removing the fixture's budget changes the outcome.
//
// CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R11): the budget is the token
// ceiling. The fixture's 700 / 250 line budget (450 lines for specialists)
// becomes max_compiled_tokens 1500: CORE takes 9, and the stubs charge router
// 125, anchor 559, lexical 252, heavy 125 (1,061 together) and tools-priority
// 962 (2,023 with it), so the same change evicts the same module. The default
// is now 700,000 tokens, under which it evicts nothing.
// ---------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SELF_MODEL_ENABLED = 'false';
process.env.WP_SKILL_URL = '';
const SM = await import( '../tools/skill-modular.js' );
const G = await import( '../../scripts/mandatory-load-gate.mjs' );

const mod = ( id, lines, extra = {} ) => ( { id, path: `modules/x/${ id }.md`, category: 'x', line_count_estimate: lines, triggers: {}, ...extra } );

/**
 * The router listed first, so its co_load is reached before the anchor's.
 * tools-priority (220 lines) reaches the compile only through the anchor's co_load.
 */
function append( { routerAlways, routerCoLoad, priorityMandatory } ) {
  return {
    manifest_append_version: 'fixture',
    modules: [
      mod( 'router', 30, { ...( routerAlways ? { always_load: true } : {} ), adjacency: { co_load: routerCoLoad } } ),
      mod( 'anchor', 131, { always_load: true, adjacency: { co_load: [ 'tools-priority' ] } } ),
      mod( 'lexical', 60, { triggers: { keywords: [ 'python' ] } } ),
      mod( 'tools-priority', 220, { mandatory: priorityMandatory } ),
      mod( 'heavy', 30 ),
    ],
  };
}
const BEFORE = append( { routerAlways: false, routerCoLoad: [], priorityMandatory: true } );
const UNPROTECTED = append( { routerAlways: true, routerCoLoad: [ 'heavy' ], priorityMandatory: false } );
const PROTECTED = append( { routerAlways: true, routerCoLoad: [ 'heavy' ], priorityMandatory: true } );
// The fixture's own budget: 1,500 tokens, 1,491 after CORE. The code default is 700,000.
const OCC = await import( '../tools/skill-occupancy.js' );
const BUDGETED = { budget: { max_compiled_tokens: 1500 }, modules: [] };
const QUERIES = [ 'fix the python import' ];
const gate = ( o ) => G.runMandatoryLoadGate( { compile: SM.handleSkillCompile, compileTokenCap: OCC.compileTokenCap, queries: QUERIES, before: BEFORE, ...o } );

test( 'R11, C13: taking the protection away goes red under the fixture budget, naming the module and the query, and says which budget', async () => {
  const r = await gate( { after: UNPROTECTED, manifest: BUDGETED, manifestOrigin: 'fixture' } );
  assert.equal( r.pass, false );
  assert.deepEqual( r.evicted, [ { id: 'tools-priority', query: 'fix the python import' } ] );
  assert.deepEqual( [ r.budget.source, r.budget.values, r.budget.resolved.max_compiled_tokens ], [ 'manifest', { max_compiled_tokens: 1500 }, 1500 ] );
  assert.equal( r.verdict_describes_production, false );
  assert.deepEqual( r.protection_removed, [ 'tools-priority' ] );
} );

test( 'R11, C13: restoring mandatory: true is green under the same budget', async () => {
  const r = await gate( { after: PROTECTED, manifest: BUDGETED, manifestOrigin: 'fixture' } );
  assert.equal( r.pass, true );
  assert.ok( r.after[ 0 ].loaded.includes( 'tools-priority' ) );
  assert.deepEqual( r.guarantee_unmet, [] );
} );

test( 'R4, C6: the fixture writes its budget, and removing it changes the outcome', async () => {
  const withBudget = await gate( { after: UNPROTECTED, manifest: BUDGETED, manifestOrigin: 'fixture' } );
  const withoutBudget = await gate( { after: UNPROTECTED } );
  assert.equal( withBudget.pass, false );
  assert.equal( withoutBudget.pass, true, 'under the 700,000-token default the same change evicts nothing' );
  assert.equal( withoutBudget.budget.resolved.max_compiled_tokens, 700000 );
} );

test( 'R3, C4: a run on the default budget says so, by value, and that the verdict does not describe production', async () => {
  const r = await gate( { after: PROTECTED } );
  assert.equal( r.budget.source, 'stub_default' );
  assert.deepEqual( r.budget.values, {} );
  assert.deepEqual( r.budget.defaults_applied_for, [ 'max_compiled_tokens' ] );
  assert.deepEqual( r.budget.line_keys_not_read, [] );
  assert.equal( r.budget.describes_production, false );
  assert.equal( r.verdict_describes_production, false );
  assert.equal( r.budget.label, G.DEFAULT_BUDGET_LABEL );
  assert.match( G.DEFAULT_BUDGET_LABEL, /does not describe production/ );
} );

test( 'R10: protected means always_load or mandatory: true, each with its basis', () => {
  assert.deepEqual( G.protectedIdsOf( { modules: [ { id: 'a', always_load: true }, { id: 'b', mandatory: true }, { id: 'c', always_load: true, mandatory: true }, { id: 'd', mandatory: 'true' } ] } ),
    [ { id: 'a', basis: 'always_load' }, { id: 'b', basis: 'mandatory' }, { id: 'c', basis: 'always_load+mandatory' } ] );
} );

test( 'R4: the judge is per module and per query; guarantee_unmet names every query a protected module missed after', () => {
  const v = G.judgeMandatoryLoad( [ 'a', 'b', 'c' ],
    [ { query: 'q1', loaded: [ 'a', 'b' ] }, { query: 'q2', loaded: [ 'a' ] } ],
    [ { query: 'q1', loaded: [ 'a' ] }, { query: 'q2', loaded: [ 'a' ] } ] );
  assert.equal( v.pass, false );
  assert.deepEqual( v.evicted, [ { id: 'b', query: 'q1' } ] );
  assert.deepEqual( v.never_loaded, [ 'c' ] );
  assert.deepEqual( v.guarantee_unmet, [ { id: 'b', queries: [ 'q1', 'q2' ] }, { id: 'c', queries: [ 'q1', 'q2' ] } ] );
  assert.deepEqual( G.mandatoryIdsOf( { modules: [ { id: 'x', mandatory: true }, { id: 'y' } ] }, null ), [ 'x' ] );
} );
