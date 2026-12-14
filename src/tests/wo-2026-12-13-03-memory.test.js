// src/tests/wo-2026-12-13-03-memory.test.js  (claude-connector v13.59.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-13-03 Amendment 1, the memory store. An owner connector
// (TS_CLIENT_MODE unset) sends every memory_* call to the gateway's Postgres
// memory table; the WordPress client, its ping and the ava_memory_* tools are
// retired; the boot lines name the store. Two stub servers stand in for the
// gateway and the WordPress plugin and record every request.
// ---------------------------------------------------------------------------

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const HERE = dirname( fileURLToPath( import.meta.url ) );
const SRC = join( HERE, '..' );
const ROOT = join( SRC, '..' );

const gwCalls = [];
const wpCalls = [];
let gw;
let wp;
let gwStats = { categories: [ { category: 'facts', count: 3 }, { category: 'sessions', count: 2 } ], table: 'memory', rows: 5,
  norm_versions: [ { norm_version: null, count: 1 }, { norm_version: 6, count: 4 } ], scope: 'rows visible to this account' };

const listen = ( handler ) => new Promise( ( r ) => { const s = createServer( handler ); s.listen( 0, '127.0.0.1', () => r( s ) ); } );
const urlOf = ( s ) => `http://127.0.0.1:${ s.address().port }`;

before( async () => {
  gw = await listen( ( req, res ) => {
    let body = '';
    req.on( 'data', ( c ) => { body += c; } );
    req.on( 'end', () => {
      const path = req.url.split( '?' )[ 0 ];
      gwCalls.push( { method: req.method, url: req.url, path, body: body ? JSON.parse( body ) : null } );
      // CHANGED 13.62.0 (WORK-ORDER-2026-12-14-02 A-R5): /health/live answers the boot reachability probe.
      const replies = { '/memory/stats': gwStats, '/memory/upsert': { ok: true, id: 1, operation: 'inserted' }, '/memory/list': { entries: [], total: 0, by_category: {} }, '/health/live': { status: 'live' } };
      res.writeHead( replies[ path ] ? 200 : 404, { 'Content-Type': 'application/json' } );
      res.end( JSON.stringify( replies[ path ] || {} ) );
    } );
  } );
  wp = await listen( ( req, res ) => {
    wpCalls.push( { method: req.method, url: req.url, key: req.headers[ 'x-ava-memory-key' ] } );
    const path = req.url.split( '?' )[ 0 ];
    res.writeHead( 200, { 'Content-Type': 'application/json' } );
    res.end( JSON.stringify( path.endsWith( '/stats' )
      ? { categories: [ { category: 'facts', count: 1 } ] }
      : { entries: [ { category: 'facts', key: 'wp-only-note', value: 'kept in WordPress', updated_at: '2026-10-01T00:00:00Z' } ] } ) );
  } );
  delete process.env.TS_CLIENT_MODE;
  process.env.TS_TENANT_GATEWAY_URL = urlOf( gw );
  process.env.TS_CLIENT_API_KEY = 'test-key-not-a-secret';
  process.env.AVA_MEMORY_WP_URL = `${ urlOf( wp ) }/wp-json/ava-memory/v1`;
  process.env.AVA_MEMORY_WP_KEY = 'wp-key-not-a-secret';
} );

after( async () => {
  await new Promise( ( r ) => gw.close( r ) );
  await new Promise( ( r ) => wp.close( r ) );
  for ( const k of [ 'TS_TENANT_GATEWAY_URL', 'TS_CLIENT_API_KEY', 'AVA_MEMORY_WP_URL', 'AVA_MEMORY_WP_KEY' ] ) delete process.env[ k ];
} );

// CHANGED 13.62.0 (WORK-ORDER-2026-12-14-02 A-R1, A-R2): no process-wide
// account. A memory call runs inside the gateway request context a proxied
// call carries; that is where its account comes from.
beforeEach( () => { gwCalls.length = 0; wpCalls.length = 0; } );
const GATEWAY_CONTEXT = { tenant_id: 'ava', user_id: 8 };

describe( 'Amendment 1: the memory store is the gateway\'s Postgres table', () => {
  test( 'C-M2, C-M4, M3: an owner connector writes through the gateway; WordPress is not called though its variables are set', async () => {
    const { handleWpMemoryWrite, handleWpMemoryList } = await import( '../tools-memory/wp-memory.js' );
    const { runWithCallContext } = await import( '../utils/callContext.js' );
    await runWithCallContext( GATEWAY_CONTEXT, () => handleWpMemoryWrite( { category: 'facts', key: 'kettle', value: 'descale monthly' } ) );
    await runWithCallContext( GATEWAY_CONTEXT, () => handleWpMemoryList( { category: 'facts' } ) );
    // memory_write reads the scope first (the capacity guard's /stats and /list), then upserts.
    assert.ok( gwCalls.length >= 2 && gwCalls.every( ( c ) => c.method === 'POST' && c.path.startsWith( '/memory/' ) ), JSON.stringify( gwCalls.map( ( c ) => c.path ) ) );
    assert.equal( gwCalls.filter( ( c ) => c.path === '/memory/upsert' ).length, 1 );
    assert.equal( gwCalls[ gwCalls.length - 1 ].path, '/memory/list', 'the list call went to the gateway too' );
    const upsert = gwCalls.find( ( c ) => c.path === '/memory/upsert' );
    assert.deepEqual( [ upsert.body.api_key, upsert.body.user_id, upsert.body.key_name ], [ 'test-key-not-a-secret', 8, 'kettle' ] );
    assert.equal( wpCalls.length, 0, 'the WordPress store is never called' );
  } );

  // CHANGED 13.62.0 (WORK-ORDER-2026-12-14-02 A-R1, A-R5): on 13.59.0 to
  // 13.61.0 the boot named an account (or told the operator to set the
  // removed variable) and reported rows and fold versions read under it. The
  // boot has no account: it says whose account memory uses, reports the
  // reachability probe with what it does not verify, and labels WordPress.
  test( 'C-M3, M5 (CHANGED 13.62.0): the boot lines name the store, its selector, whose account it uses, the reachability probe, and label WordPress deprecated', async () => {
    const M = await import( '../tools-memory/index.js' );
    const probe = { kind: 'reachability', reachable: true, url: 'http://127.0.0.1:1/health/live', status: 200, ms: 4, not_verified: [ 'the api key (TS_CLIENT_API_KEY) or the tenant it names', 'any account', 'any memory row, count or fold version' ] };
    const lines = M.memoryBootLines( { env: process.env, probe } );
    assert.match( lines[ 0 ], /^\[memory\] store=gateway-postgres: the gateway's Postgres memory table via http:\/\/127\.0\.0\.1:\d+\/memory \(selected by TS_TENANT_GATEWAY_URL \+ TS_CLIENT_API_KEY\); account: the tenant and user the gateway sends with each call\. None is configured in this process; a call without one is refused before anything is sent \(MEMORY_IDENTITY_UNAVAILABLE\)$/ );
    assert.equal( lines[ 1 ], '[memory] gateway reachability probe (not a memory health check: it names no account): http://127.0.0.1:1/health/live answered 200 in 4 ms. Not verified: the api key (TS_CLIENT_API_KEY) or the tenant it names; any account; any memory row, count or fold version.' );
    assert.match( lines[ 2 ], /^\[memory\] WordPress store at http:\/\/127\.0\.0\.1:\d+\/wp-json\/ava-memory\/v1: DEPRECATED\. Not read, written or pinged by this connector from 13\.59\.0/ );
    const down = M.memoryBootLines( { env: { TS_TENANT_GATEWAY_URL: 'http://g' }, probe: { ...probe, reachable: false, url: 'http://g/health/live', status: null, error: 'connect ECONNREFUSED' } } );
    assert.equal( down[ 1 ], '[memory] gateway reachability probe (not a memory health check: it names no account): http://g/health/live did not answer: connect ECONNREFUSED. Not verified: the api key (TS_CLIENT_API_KEY) or the tenant it names; any account; any memory row, count or fold version.' );
    assert.equal( down.length, 2, 'no WordPress line when its variable is unset' );
    for ( const l of [ ...lines, ...down ] ) assert.doesNotMatch( l, /health snapshot|CLIENT_USER/ );
  } );

  test( 'M4, A-R5 (CHANGED 13.62.0): the boot init probes reachability only, calls no memory route, never pings WordPress, and /health reads the result without a call', async () => {
    const M = await import( '../tools-memory/index.js' );
    await M.initMemorySubsystem();
    assert.deepEqual( gwCalls.map( ( c ) => [ c.method, c.path ] ), [ [ 'GET', '/health/live' ] ], 'one GET, and no /memory call without an identity' );
    assert.equal( gwCalls[ 0 ].body, null, 'no api key is sent' );
    assert.equal( wpCalls.length, 0 );
    const snap = M.getMemoryHealthSnapshot();
    assert.ok( ! ( snap instanceof Promise ), 'synchronous: /health uses it as a value' );
    assert.deepEqual( [ snap.enabled, snap.kind, snap.health_check_of_an_account, snap.reachable, snap.status ], [ true, 'reachability', false, true, 200 ] );
    assert.ok( snap.not_verified.includes( 'any account' ) );
    gwCalls.length = 0;
    M.getMemoryHealthSnapshot();
    assert.equal( gwCalls.length, 0, 'reading it makes no call' );
  } );

  test( 'M4: the three ava_memory_* tools and their module are retired, and the server reads no WordPress variable to route memory (comment-free source)', () => {
    assert.equal( existsSync( join( SRC, 'tools', 'avaMemorySync.js' ) ), false );
    const code = ( f ) => readFileSync( join( SRC, f ), 'utf8' ).split( '\n' ).filter( ( l ) => ! /^\s*(\/\/|\*|\/\*)/.test( l ) ).join( '\n' );
    for ( const f of [ 'server-http.js', 'tools-memory/index.js', 'tools-memory/wp-memory.js' ] ) {
      assert.doesNotMatch( code( f ), /ava_memory_backup|ava_memory_restore|ava_memory_sync_status|avaMemorySync/, f );
    }
    assert.doesNotMatch( code( 'tools-memory/wp-memory.js' ), /X-Ava-Memory-Key|avaMemoryWpUrl|getWpConfig|getClientMode/ );
    assert.doesNotMatch( code( 'tools-memory/index.js' ), /avaMemoryWpUrl|mysql-primary/ );
    assert.match( code( 'server-http.js' ), /let MEMORY_ENABLED = Boolean\(MEMORY_AUTH_TOKEN\)\s*\|\| Boolean\(String\(process\.env\.TS_TENANT_GATEWAY_URL/ );
  } );
} );

describe( 'M2, C-M5: the WordPress census (read-only)', () => {
  test( 'reconcile places every WordPress record in one group, and the report leads with the WordPress-only count', async () => {
    const C = await import( '../../scripts/wordpress-memory-census.mjs' );
    const wpE = [
      { category: 'facts', key: 'a', value: 'x', updated_at: '2026-09-01T00:00:00Z' },
      { category: 'facts', key: 'b', value: 'new', updated_at: '2026-10-02T00:00:00Z' },
      { category: 'notes', key: 'c', value: 'only here', updated_at: '2026-10-03T00:00:00Z' },
    ];
    const gwE = [ { category: 'facts', key: 'a', value: 'x' }, { category: 'facts', key: 'b', value: 'old', updated_at: '2026-10-01T00:00:00Z' }, { category: 'other', key: 'z', value: 'pg' } ];
    const r = C.reconcile( wpE, gwE );
    assert.deepEqual( [ r.wordpress_total, r.postgres_visible, r.same, r.value_differs.length, r.wordpress_only.length ], [ 3, 3, 1, 1, 1 ] );
    assert.equal( r.value_differs[ 0 ].newer, 'wordpress' );
    assert.deepEqual( r.wordpress_only, [ { category: 'notes', key: 'c', updated_at: '2026-10-03T00:00:00Z' } ] );
    const lines = C.reportLines( r );
    assert.equal( lines[ 1 ], 'WORDPRESS ONLY (written outside the recall surface): 1.' );
    assert.throws( () => C.parseArgs( [ '--user', 'x' ] ), /positive whole number/ );
    assert.throws( () => C.parseArgs( [ '--write' ] ), /unknown argument/ );
  } );

  test( 'the script reads both stores with GET and list/stats calls only, and exits 1 while a record is WordPress-only', async () => {
    const run = ( args ) => new Promise( ( done ) => {
      const p = spawn( process.execPath, [ join( ROOT, 'scripts', 'wordpress-memory-census.mjs' ), ...args ], { env: { ...process.env } } );
      let out = ''; let err = '';
      p.stdout.on( 'data', ( c ) => { out += c; } );
      p.stderr.on( 'data', ( c ) => { err += c; } );
      p.on( 'close', ( code ) => done( { code, out, err } ) );
    } );
    const r = await run( [ '--user', '8' ] );
    assert.equal( r.code, 1, r.err );
    assert.match( r.out, /WordPress store: 1 record\(s\)\.\nWORDPRESS ONLY \(written outside the recall surface\): 1\./ );
    assert.ok( wpCalls.length >= 2 && wpCalls.every( ( c ) => c.method === 'GET' && c.key === 'wp-key-not-a-secret' ), JSON.stringify( wpCalls ) );
    assert.deepEqual( [ ...new Set( wpCalls.map( ( c ) => c.url.split( '?' )[ 0 ].split( '/' ).pop() ) ) ].sort(), [ 'list', 'stats' ] );
    assert.deepEqual( [ ...new Set( gwCalls.map( ( c ) => c.path ) ) ].sort(), [ '/memory/list', '/memory/stats' ], 'the gateway is only read' );
    const only = await run( [ '--wordpress-only' ] );
    assert.equal( only.code, 0, only.err );
    assert.match( only.out, /^WordPress store: 1 record\(s\)\.\nPostgres not compared/ );
  } );
} );
