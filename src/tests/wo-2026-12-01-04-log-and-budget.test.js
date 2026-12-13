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
//   A5  CHANGED (13.59.0, WORK-ORDER-2026-12-13-03): over the token ceiling the
//       unprotected are demoted whole, and a protected overrun is returned
//       whole and flagged (before: nothing was demoted for tokens)
//   A6  CHANGED (13.59.0): no line key is read, so the core reserve decides
//       nothing (before: the line budget was maxLines minus coreLines minus lane)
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

// CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 A1, R2 route (b), R11): Amendment 1
// criterion 5 ruled that nothing is demoted for tokens; this order reverses it
// ("remove the line ceiling so the token budget does the work"). The token
// ceiling is now the only ceiling: it demotes the unprotected, never refuses,
// and returns a protected set that alone exceeds it whole and flagged.
// Criterion 6 (the line budget subtracts the reserve and the lane) is retired
// with the line budget: no line key is read.
describe( 'Amendment 1 criteria 5 and 6, as reversed by WORK-ORDER-2026-12-13-03', () => {
  test( 'over the token ceiling the unprotected are demoted whole, nothing is refused, and an overrun by the protected set is flagged', async () => {
    for ( const cap of [ 10, 60, 200 ] ) {
      const r = await compile( { max_compiled_tokens: cap } );
      const o = r.body.occupancy;
      assert.equal( r.isError, false, `cap ${ cap }: not refused` );
      for ( const id of [ 'always-meta', 'meta-self-check' ] ) assert.ok( r.body.modules_loaded.includes( id ), `cap ${ cap }: ${ id } is protected` );
      assert.ok( o.truncation.demoted.includes( 'cooking' ), `cap ${ cap }: the 400-line module does not fit` );
      assert.deepEqual( [ ...r.body.modules_loaded, ...o.truncation.demoted ].sort(), [ 'always-meta', 'cooking', 'garden', 'meta-self-check' ], `cap ${ cap }: every candidate is loaded or demoted, whole` );
      assert.equal( o.over_cap, o.tokens_used > cap, `cap ${ cap }` );
      if ( o.over_cap ) assert.ok( o.truncation.markers.some( ( m ) => new RegExp( `exceeds the ${ cap }-token ceiling .*returned whole, not truncated` ).test( m ) ) );
    }
  } );

  test( 'the compile source reads no line key: the comparison went with the read (P4; comment lines removed)', () => {
    // Whole-line comments only: a block-comment strip would also eat code between a
    // '/*' inside a string (a glob in a path list) and the next comment close.
    const src = readFileSync( join( HERE, '..', 'tools', 'skill-modular.js' ), 'utf8' )
      .replace( /^\s*(\/\/|\*|\/\*).*$/gm, '' );
    assert.doesNotMatch( src, /max_compiled_lines|core_reserve_lines|frame_lane_lines|specialist_budget_lines|demotion_order/ );
  } );

  test( 'the reserve decides nothing: 652 / 250 and 652 / 244 compile alike and both load cooking', async () => {
    const tight = await compile( { max_compiled_lines: 652, core_reserve_lines: 250 } );
    const loose = await compile( { max_compiled_lines: 652, core_reserve_lines: 244 } );
    assert.deepEqual( tight.body.occupancy.truncation.demoted, [] );
    assert.deepEqual( tight.body.modules_loaded, loose.body.modules_loaded );
    assert.ok( tight.body.modules_loaded.includes( 'cooking' ) );
    assert.equal( tight.body.content, loose.body.content );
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
