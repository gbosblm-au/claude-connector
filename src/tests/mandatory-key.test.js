// src/tests/mandatory-key.test.js  (claude-connector v13.56.0, WORK-ORDER-2026-12-12-06 R6, R7)
// ---------------------------------------------------------------------------
// Brian's ruling A1 (2026-12-13): "Honour it." layer0Mandatory reads an
// entry-level "mandatory": true with the effect of always_load (R6), and the
// compile, when the protected set alone exceeds a ceiling, loads all of it and
// reports the overage as a measurement (R7). Driven through the real
// skill_compile handler on throwaway volumes; layer0Mandatory directly for C8.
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
const AL = await import( '../tools/always-load-census.js' );

const NO_RULES = { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } };

test( 'C8, R6: mandatory: true admits a module into layer0; a string "true" does not; always_load still does', () => {
  const set = SM.layer0Mandatory( { modules: [
    { id: 'm', mandatory: true }, { id: 's', mandatory: 'true' }, { id: 'a', always_load: true }, { id: 'f', mandatory: false }, { id: 'n' },
  ] }, NO_RULES, [] );
  assert.deepEqual( [ ...set ].sort(), [ 'a', 'm' ] );
} );

const volumes = [];
afterEach( () => { while ( volumes.length ) volumes.pop()(); } );

/** A volume whose two mandatory modules have real bodies, one heavy. */
function volume( budget ) {
  const root = mkdtempSync( join( tmpdir(), 'mandatory-key-' ) );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( join( full, '..' ), { recursive: true } ); writeFileSync( full, text ); };
  const heavy = '# Heavy\n' + Array.from( { length: 300 }, ( _, i ) => `Rule ${ i }: check the tool before acting, and say which.` ).join( '\n' ) + '\n';
  const light = '# Light\nTell the time in the person\'s zone.\n';
  write( 'CORE.md', '# Core\nCareful.\n' );
  write( 'modules/meta/heavy.md', heavy );
  write( 'modules/meta/light.md', light );
  write( 'modules/garden/garden.md', '# Garden\nWater deeply.\n' );
  write( 'MANIFEST.json', JSON.stringify( { budget, modules: [
    { id: 'heavy', path: 'modules/meta/heavy.md', mandatory: true, line_count_estimate: 400, triggers: { keywords: [ 'tool' ] } },
    { id: 'light', path: 'modules/meta/light.md', mandatory: true, line_count_estimate: 400, triggers: { keywords: [ 'time' ] } },
    { id: 'garden', path: 'modules/garden/garden.md', line_count_estimate: 2, triggers: { keywords: [ 'garden' ] } },
  ] } ) );
  write( 'DISPATCH_RULES.json', JSON.stringify( NO_RULES ) );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
  volumes.push( () => rmSync( root, { recursive: true, force: true } ) );
  // v13.57.0 (WORK-ORDER-2026-12-13-01 R5): the budget charges the measured
  // lines (countLines: split on newline), not the 400 each entry estimates.
  return { heavyBytes: Buffer.byteLength( heavy ), lightBytes: Buffer.byteLength( light ),
    heavyLines: heavy.split( '\n' ).length, lightLines: light.split( '\n' ).length };
}

test( 'R6: a mandatory module loads on a query its triggers do not match', async () => {
  volume( { max_compiled_lines: 2000, core_reserve_lines: 250 } );
  const body = JSON.parse( ( await SM.handleSkillCompile( { query: 'garden', module_access_level: 'full' } ) ).content[ 0 ].text );
  assert.ok( body.modules_loaded.includes( 'heavy' ) && body.modules_loaded.includes( 'light' ) );
  assert.ok( body.modules_loaded.includes( 'garden' ) );
} );

test( 'C9, R7: over the ceiling the compile loads every protected module and reports bytes, tokens and overage; it does not refuse', async () => {
  // CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R11): the token ceiling is the only
  // ceiling, so the protected set is measured against the specialists' token
  // allowance (the ceiling less CORE, PERSONALITY and the self-check); the line
  // figures in this budget are not read.
  const { heavyBytes, lightBytes, heavyLines, lightLines } = volume( { max_compiled_lines: 300, core_reserve_lines: 250, max_compiled_tokens: 100 } );
  const res = await SM.handleSkillCompile( { query: 'garden', module_access_level: 'full' } );
  assert.notEqual( res.isError, true );
  const body = JSON.parse( res.content[ 0 ].text );
  const p = body.protected_set;
  assert.deepEqual( p.ids, [ 'heavy', 'light' ] );
  assert.deepEqual( p.loaded, [ 'heavy', 'light' ], 'nothing in the protected set is truncated' );
  assert.equal( p.bytes, heavyBytes + lightBytes, 'bytes are the files, not an estimate' );
  const partLines = body.occupancy.modules.filter( ( m ) => [ 'heavy', 'light' ].includes( m.id ) ).reduce( ( n, m ) => n + m.lines, 0 );
  assert.equal( p.lines_measured, partLines, 'the lines of the parts as assembled' );
  assert.ok( partLines >= heavyLines + lightLines, 'and they are the files\' lines, not the 800 the entries estimate' );
  assert.match( p.summary, /^The guaranteed set for this compile is 2 module\(s\) \(0 always_load, 2 mandatory: true only, 0 carrying both, 0 admitted by/ );
  assert.equal( p.token_ceiling.cap, 100 );
  assert.equal( p.token_ceiling.specialist_allowance_tokens, Math.max( 0, 100 - p.token_ceiling.fixed_tokens ) );
  assert.equal( p.over_allowance, true );
  assert.equal( p.overage_tokens, p.tokens_charged - p.token_ceiling.specialist_allowance_tokens );
  assert.ok( p.tokens_charged > p.tokens_est, 'DeepSeek\'s ratio charges more than ceil(chars / 4)' );
  assert.match( p.note, new RegExp( `exceeds the ${ p.token_ceiling.specialist_allowance_tokens }-token specialist allowance .* by ${ p.overage_tokens }; every protected module loaded` ) );
  assert.ok( ! body.modules_loaded.includes( 'garden' ), 'the unprotected module is what the token ceiling demotes' );
  assert.deepEqual( body.demotions.map( ( d ) => [ d.id, d.ceiling ] ), [ [ 'garden', 'tokens' ] ] );
} );

test( 'R6, R12: C-E and the always-load census count a mandatory module, naming its basis', async () => {
  volume( {} );
  const paths = SM.getModularPaths();
  const r = await AL.runAlwaysLoadCheck( { paths, compile: SM.handleSkillCompile } );
  assert.deepEqual( r.reconciliation.registered, [ 'heavy', 'light' ] );
  assert.deepEqual( r.reconciliation.loaded, [ 'heavy', 'light' ] );
  const audit = JSON.parse( ( await MC.handleSkillConsistencyAudit( { checks: [ 'C-E' ] } ) ).content[ 0 ].text );
  const e = audit.advisory[ 'C-E' ];
  assert.equal( e.always_load_modules, 2 );
  assert.deepEqual( [ e.guaranteed_by.mandatory_only, e.guaranteed_by.always_load_only ], [ 2, 0 ] );
  assert.deepEqual( e.modules.map( ( m ) => m.basis ), [ 'mandatory', 'mandatory' ] );
  // CHANGED 13.60.0 (WORK-ORDER-2026-12-14-01 R10, R11): on 13.59.0 this
  // asserted token_ceiling 40000. There is no always-load ceiling now; the
  // measurement stays and no ceiling field is reported.
  assert.ok( ! ( 'token_ceiling' in e ) && ! ( 'headroom_estimated_tokens' in e ) );
  assert.equal( e.aggregate_estimated_tokens, Math.ceil( e.aggregate_bytes / 4 ) );
} );
