// src/tests/wo-2026-12-13-01-budget.test.js  (claude-connector v13.57.0, WORK-ORDER-2026-12-13-01 R5, R6, R7)
// ---------------------------------------------------------------------------
// R5: the budget charges the measured line count wherever a file exists, and
// the stated estimate only where none does. R6: one test that tells the two
// orders apart, driven through the real skill_compile handler: a module whose
// line_count_estimate fits the specialist allowance and whose file does not.
// Under the 13.56.0 order (estimate first) it is admitted; under the 13.57.0
// order (measured first) it is demoted. R7: C-E states the guaranteed-set
// figure with its population in one sentence, from measured files.
// ---------------------------------------------------------------------------

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SELF_MODEL_ENABLED = 'false';
process.env.WP_SKILL_URL = '';
const SM = await import( '../tools/skill-modular.js' );
const MC = await import( '../tools/module-consistency.js' );

const NO_RULES = { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } };
const volumes = [];
afterEach( () => { while ( volumes.length ) volumes.pop()(); } );

/**
 * A throwaway volume. `modules` maps an id to { body, entry } where entry is
 * the rest of the manifest registration.
 */
function volume( { budget = {}, modules = {} } ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-1213-01-' ) );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( join( full, '..' ), { recursive: true } ); writeFileSync( full, text ); };
  write( 'CORE.md', '# Core\nCareful.\n' );
  const entries = [];
  for ( const [ id, { body, entry } ] of Object.entries( modules ) ) {
    write( `modules/x/${ id }.md`, body );
    entries.push( { id, path: `modules/x/${ id }.md`, ...entry } );
  }
  write( 'MANIFEST.json', JSON.stringify( { budget, modules: entries } ) );
  write( 'DISPATCH_RULES.json', JSON.stringify( NO_RULES ) );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
  volumes.push( () => rmSync( root, { recursive: true, force: true } ) );
}

const lines = ( n, word ) => Array.from( { length: n }, ( _, i ) => `${ word } ${ i }` ).join( '\n' ) + '\n';

// CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R2 route (b), R11): the budget is a
// token ceiling that charges the measured file (moduleTokenCharge); no line figure,
// measured, stated or estimated, is a charge. R5's claim (the file, not the
// estimate) holds on the new basis, and the R6 tests below keep their volumes with
// a 100-token ceiling in place of the 50-line allowance.
test( 'R5 order, re-based: the ceiling charges the measured file and no line figure', () => {
  assert.equal( SM.moduleTokenCharge( { chars_measured: 100, line_count_measured: 156, line_count: 90, line_count_estimate: 65 } ), Math.ceil( 102 * 0.3 ) );
  assert.equal( SM.moduleTokenCharge( { line_count_measured: 156, line_count: 90, line_count_estimate: 65 } ), 0, 'lines are not a charge' );
  assert.equal( SM.moduleTokenCharge( { line_count_estimate: 65 } ), 0 );
  assert.equal( SM.moduleTokenCharge( {} ), 0 );
  assert.equal( SM.moduleTokenCharge( undefined ), 0 );
} );

test( 'R6: a module whose estimate fits and whose file does not is demoted, because the budget charges the file', async () => {
  // Ceiling 100 tokens, CORE takes 5, so 95 for specialists. compost estimates
  // 10 lines and is 201 lines (about 990 tokens) on disk; garden is 8 tokens.
  volume( {
    budget: { max_compiled_tokens: 100 },
    modules: {
      garden:  { body: '# Garden\nWater deeply.\n', entry: { line_count_estimate: 2, triggers: { keywords: [ 'garden' ] } } },
      compost: { body: lines( 200, 'Turn the heap' ), entry: { line_count_estimate: 10, triggers: { keywords: [ 'compost' ] } } },
    },
  } );
  const body = JSON.parse( ( await SM.handleSkillCompile( { query: 'garden compost', module_access_level: 'full' } ) ).content[ 0 ].text );
  assert.ok( body.modules_loaded.includes( 'garden' ), JSON.stringify( body.modules_loaded ) );
  assert.ok( ! body.modules_loaded.includes( 'compost' ),
    'compost is about 990 tokens on disk; its 10-line estimate is not what is charged' );
  assert.deepEqual( body.occupancy.truncation.demoted, [ 'compost' ], 'named as demoted, not silently dropped' );
} );

test( 'R6, protected share: a mandatory module whose estimate understates its file takes its real lines from the allowance', async () => {
  // The second charge (the protected tier's running total). anchor is
  // mandatory, estimates 1 line and is 61 lines (about 250 tokens) on disk;
  // garden (8 tokens) does not fit beside it in a 95-token allowance.
  volume( {
    budget: { max_compiled_tokens: 100 },
    modules: {
      anchor: { body: lines( 60, 'Anchor rule' ), entry: { mandatory: true, line_count_estimate: 1 } },
      garden: { body: '# Garden\nWater deeply.\n', entry: { line_count_estimate: 2, triggers: { keywords: [ 'garden' ] } } },
    },
  } );
  const body = JSON.parse( ( await SM.handleSkillCompile( { query: 'garden', module_access_level: 'full' } ) ).content[ 0 ].text );
  assert.ok( body.modules_loaded.includes( 'anchor' ), 'the mandatory module always loads' );
  assert.deepEqual( body.occupancy.truncation.demoted, [ 'garden' ], JSON.stringify( body.modules_loaded ) );
} );

test( 'R6 control: the same module whose file is as small as its estimate is admitted', async () => {
  // Without this the test above would also pass on a budget that demoted
  // everything: the only difference here is the file's real size.
  volume( {
    budget: { max_compiled_tokens: 100 },
    modules: {
      garden:  { body: '# Garden\nWater deeply.\n', entry: { line_count_estimate: 2, triggers: { keywords: [ 'garden' ] } } },
      compost: { body: lines( 9, 'Turn the heap' ), entry: { line_count_estimate: 10, triggers: { keywords: [ 'compost' ] } } },
    },
  } );
  const body = JSON.parse( ( await SM.handleSkillCompile( { query: 'garden compost', module_access_level: 'full' } ) ).content[ 0 ].text );
  assert.ok( body.modules_loaded.includes( 'garden' ) && body.modules_loaded.includes( 'compost' ), JSON.stringify( body.modules_loaded ) );
} );

test( 'R7: C-E states the guaranteed-set figure with its population in one sentence, from the files and not the estimates', async () => {
  const alwaysBody = lines( 40, 'Always' );
  const mandBody = lines( 25, 'Mandatory' );
  volume( {
    modules: {
      always: { body: alwaysBody, entry: { always_load: true, line_count_estimate: 3 } },
      mand:   { body: mandBody, entry: { mandatory: true, line_count_estimate: 3 } },
      both:   { body: '# both\n', entry: { always_load: true, mandatory: true, line_count_estimate: 999 } },
      plain:  { body: lines( 500, 'Plain' ), entry: { line_count_estimate: 3 } },
    },
  } );
  const audit = JSON.parse( ( await MC.handleSkillConsistencyAudit( { checks: [ 'C-E' ] } ) ).content[ 0 ].text );
  const e = audit.advisory[ 'C-E' ];
  const expectLines = alwaysBody.split( '\n' ).length + mandBody.split( '\n' ).length + '# both\n'.split( '\n' ).length;
  assert.equal( e.always_load_module_lines, expectLines, 'measured lines, not the 1005 the entries estimate' );
  assert.match( e.summary, new RegExp( `^The guaranteed set is 3 module\\(s\\) that resolve to a file \\(1 always_load only, 1 mandatory: true only, 1 carrying both; ` ) );
  assert.match( e.summary, new RegExp( `measured from the files at ${ expectLines } lines and ${ e.always_load_module_bytes } bytes` ) );
  // CHANGED 13.60.0 (WORK-ORDER-2026-12-14-01 R10, R11): on 13.59.0 the
  // sentence ended "against a 40000-token policy ceiling." It now ends with
  // the estimator, and names no ceiling.
  assert.match( e.summary, /about \d+ estimated tokens \(ceil\(bytes \/ 4\)\)\.$/ );
  assert.doesNotMatch( e.summary, /ceiling|headroom|40000|40,000/ );
  assert.equal( audit.always_load_aggregate.summary, e.summary, 'the every-run aggregate carries the same sentence' );
} );

test( 'R10, D8: each budget key is located at its line in MANIFEST.json; a same-named key outside the top-level budget is not taken for it', async () => {
  const LC = await import( '../../scripts/wo-2026-12-12-06-live-check.mjs' );
  const raw = JSON.stringify( { modules: [ { id: 'a', budget: { max_compiled_lines: 1 } } ],
    budget: { max_compiled_lines: 9200, core_reserve_lines: 250, note: 'a "q" {' }, x: { max_compiled_tokens: 5 } }, null, 2 );
  const at = LC.budgetKeyLines( raw, [ 'max_compiled_lines', 'core_reserve_lines', 'max_compiled_tokens', 'specialist_budget_lines', 'demotion_order' ] );
  assert.deepEqual( at, {
    max_compiled_lines: { file: 'MANIFEST.json', line: 11 },
    core_reserve_lines: { file: 'MANIFEST.json', line: 12 },
    max_compiled_tokens: null, specialist_budget_lines: null, demotion_order: null,
  } );
  assert.deepEqual( LC.budgetKeyLines( '{"modules":[]}', [ 'max_compiled_lines' ] ), { max_compiled_lines: null } );
  assert.deepEqual( LC.budgetKeyLines( 'not json', [ 'max_compiled_lines' ] ), { max_compiled_lines: null } );
} );
