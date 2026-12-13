// src/tests/wo-2026-12-01-04-log-and-budget.test.js  (claude-connector v13.49.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-01-04 L1, and Amendment 1 criteria 5 and 6.
//
// 13.49.0 returns skill_compile to 13.47.0 exactly (Amendment 1 section 4 and
// Brian's ruling of 2026-12-02: module load and skill_compile are not touched
// unless the deployment needs it). These tests pin that state through the real
// handler against a volume (helpers/compile-volume.js); they change nothing in
// it.
//
//   L1  under the HTTP transport an [INFO] line goes to stdout, never stderr
//   A5  no optional module is demoted for token reasons: over the token cap the
//       body is returned whole and flagged, and nothing is demoted
//   A6  the line budget is maxLines minus coreLines minus lane, shown on a case
//       where the core reserve alone decides whether a module loads
// ---------------------------------------------------------------------------

import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildCompileVolume } from './helpers/compile-volume.js';

process.env.TS_CLIENT_MODE = 'owner';
process.env.AVA_PERSON_PRIOR_ENABLED = 'false';
// The logger reads LOG_LEVEL once, at import; the L1 test needs info lines emitted.
process.env.LOG_LEVEL = 'info';

const SM = await import( '../tools/skill-modular.js' );
const LOGGER = await import( '../utils/logger.js' );

const HERE = dirname( fileURLToPath( import.meta.url ) );
const QUERY = 'garden and cooking';

let vol = null;
afterEach( () => { if ( vol ) vol.cleanup(); vol = null; } );

async function compile( budget = {} ) {
  if ( vol ) vol.cleanup();
  vol = buildCompileVolume( budget );
  const r = await SM.handleSkillCompile( { query: QUERY, session_id: 'wo04' } );
  return { isError: r.isError === true, body: JSON.parse( r.content[ 0 ].text ) };
}

describe( 'Amendment 1 criterion 5: no demotion for token reasons', () => {
  test( 'over the token cap every selected module is dispatched whole, flagged, and none is demoted', async () => {
    for ( const cap of [ 10, 60, 200 ] ) {
      const r = await compile( { max_compiled_tokens: cap } );
      assert.equal( r.isError, false, `cap ${ cap }: not refused` );
      assert.deepEqual( [ ...r.body.modules_loaded ].sort(), [ 'always-meta', 'cooking', 'garden', 'meta-self-check' ], `cap ${ cap }` );
      assert.deepEqual( r.body.occupancy.truncation.demoted, [], `cap ${ cap }: nothing demoted` );
      assert.equal( r.body.occupancy.over_cap, true );
      assert.ok( r.body.occupancy.truncation.markers.some( ( m ) => new RegExp( `exceeds the ${ cap }-token cap .*returned whole, not truncated` ).test( m ) ) );
    }
  } );

  test( 'the compile source holds no token-side demotion stage (comment lines removed)', () => {
    // Whole-line comments only: a block-comment strip would also eat code between a
    // '/*' inside a string (a glob in a path list) and the next comment close.
    const src = readFileSync( join( HERE, '..', 'tools', 'skill-modular.js' ), 'utf8' )
      .replace( /^\s*(\/\/|\*|\/\*).*$/gm, '' );
    assert.doesNotMatch( src, /token_budget|tokenStage|budget_unsatisfiable/ );
  } );
} );

describe( 'Amendment 1 criterion 6: the line budget subtracts the core reserve and the lane', () => {
  test( 'resolveLineBudget is maxLines - coreLines - lane', () => {
    assert.equal( SM.resolveLineBudget( { max_compiled_lines: 3200, core_reserve_lines: 250 } ).specialistLines, 2950,
      'the order\'s 3,200 gives 2,950 against a 2,990 floor (Amendment 1 section 1.3)' );
    assert.equal( SM.resolveLineBudget( { max_compiled_lines: 3240, core_reserve_lines: 250 } ).specialistLines, 2990 );
    assert.equal( SM.resolveLineBudget( { max_compiled_lines: 1250, core_reserve_lines: 250, frame_lane_lines: 350 } ).specialistLines, 650 );
  } );

  test( 'the reserve decides: 652 / 250 leaves 402 lines and demotes cooking; 652 / 244 leaves 408 and loads it', async () => {
    // CHANGED (13.57.0, WORK-ORDER-2026-12-13-01 R5): the budget charges measured lines. The fixture's
    // selection measures 3 (always-meta) + 4 (garden) + 401 (cooking: 400 lines and a final newline, which
    // countLines counts) = 408 lines; by estimate it was 3 + 4 + 400 = 407. The boundary moves by that one
    // line, so the loose reserve is 244 (408 lines) rather than 245 (407). The property is unchanged: one
    // line of reserve decides.
    const tight = await compile( { max_compiled_lines: 652, core_reserve_lines: 250 } );
    assert.deepEqual( tight.body.occupancy.truncation.demoted, [ 'cooking' ] );
    const edge = await compile( { max_compiled_lines: 652, core_reserve_lines: 245 } );
    assert.deepEqual( edge.body.occupancy.truncation.demoted, [ 'cooking' ], '407 lines do not hold a 408-line selection' );
    const loose = await compile( { max_compiled_lines: 652, core_reserve_lines: 244 } );
    assert.deepEqual( loose.body.occupancy.truncation.demoted, [] );
    assert.ok( loose.body.modules_loaded.includes( 'cooking' ) );
  } );
} );

describe( 'L1 a line\'s stream follows its level', () => {
  test( 'transportFor and streamFor', () => {
    assert.equal( LOGGER.transportFor( '/app/src/server-http.js', {} ), 'http' );
    assert.equal( LOGGER.transportFor( 'C:\\app\\src\\server-http.js', {} ), 'http' );
    assert.equal( LOGGER.transportFor( '/app/src/index.js', {} ), 'stdio' );
    assert.equal( LOGGER.transportFor( undefined, {} ), 'stdio' );
    assert.equal( LOGGER.transportFor( '/app/src/index.js', { LOG_TRANSPORT: 'HTTP' } ), 'http' );
    assert.equal( LOGGER.transportFor( '/app/src/server-http.js', { LOG_TRANSPORT: 'stdio' } ), 'stdio' );
    assert.equal( LOGGER.streamFor( 'info', 'http' ), 'stdout' );
    assert.equal( LOGGER.streamFor( 'debug', 'http' ), 'stdout' );
    assert.equal( LOGGER.streamFor( 'warn', 'http' ), 'stderr' );
    assert.equal( LOGGER.streamFor( 'error', 'http' ), 'stderr' );
    for ( const l of [ 'debug', 'info', 'warn', 'error' ] ) assert.equal( LOGGER.streamFor( l, 'stdio' ), 'stderr', 'stdout is the MCP protocol' );
    assert.throws( () => LOGGER.setLogTransport( 'tcp' ), /http or stdio/ );
  } );

  test( 'under HTTP no [INFO] line is written to stderr; warn and error are', () => {
    const before = LOGGER.logTransport();
    const out = [];
    const err = [];
    const so = process.stdout.write;
    const se = process.stderr.write;
    process.stdout.write = ( s ) => { out.push( String( s ) ); return true; };
    process.stderr.write = ( s ) => { err.push( String( s ) ); return true; };
    try {
      LOGGER.setLogTransport( 'http' );
      LOGGER.log( 'info', '[/tool-call] dispatching: bundle_read' );
      LOGGER.log( 'warn', 'a warning' );
      LOGGER.log( 'error', 'an error' );
      LOGGER.setLogTransport( 'stdio' );
      LOGGER.log( 'info', 'stdio info' );
    } finally {
      process.stdout.write = so;
      process.stderr.write = se;
      LOGGER.setLogTransport( before );
    }
    assert.ok( out.some( ( l ) => /\[INFO\].*dispatching: bundle_read/.test( l ) ) );
    assert.ok( ! err.some( ( l ) => /\[INFO\].*dispatching/.test( l ) ), 'no [INFO] line carries severity error under HTTP' );
    assert.ok( err.some( ( l ) => /\[WARN\] .*a warning/.test( l ) ) );
    assert.ok( err.some( ( l ) => /\[ERROR\] .*an error/.test( l ) ) );
    assert.ok( err.some( ( l ) => /\[INFO\] .*stdio info/.test( l ) ), 'stdio keeps everything off stdout' );
    assert.ok( ! out.some( ( l ) => /stdio info/.test( l ) ) );
  } );

  test( 'the HTTP server sets its transport at start (comment-free source)', () => {
    const src = readFileSync( join( HERE, '..', 'server-http.js' ), 'utf8' )
      .replace( /\/\*[\s\S]*?\*\//g, '' ).replace( /(^|[^:'"`])\/\/.*$/gm, '$1' );
    assert.match( src, /import\s*\{[^}]*\bsetLogTransport\b[^}]*\}\s*from\s*["']\.\/utils\/logger\.js["']/ );
    assert.match( src, /^\s*setLogTransport\(\s*["']http["']\s*\)\s*;/m );
  } );
} );
