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
      const replies = { '/memory/stats': gwStats, '/memory/upsert': { ok: true, id: 1, operation: 'inserted' }, '/memory/list': { entries: [], total: 0, by_category: {} } };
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
  for ( const k of [ 'TS_TENANT_GATEWAY_URL', 'TS_CLIENT_API_KEY', 'AVA_MEMORY_WP_URL', 'AVA_MEMORY_WP_KEY', 'TS_CLIENT_USER_ID' ] ) delete process.env[ k ];
} );

beforeEach( () => { gwCalls.length = 0; wpCalls.length = 0; process.env.TS_CLIENT_USER_ID = '8'; } );

describe( 'Amendment 1: the memory store is the gateway\'s Postgres table', () => {
  test( 'C-M2, C-M4, M3: an owner connector writes through the gateway; WordPress is not called though its variables are set', async () => {
    const { handleWpMemoryWrite, handleWpMemoryList } = await import( '../tools-memory/wp-memory.js' );
    await handleWpMemoryWrite( { category: 'facts', key: 'kettle', value: 'descale monthly' } );
    await handleWpMemoryList( { category: 'facts' } );
    // memory_write reads the scope first (the capacity guard's /stats and /list), then upserts.
    assert.ok( gwCalls.length >= 2 && gwCalls.every( ( c ) => c.method === 'POST' && c.path.startsWith( '/memory/' ) ), JSON.stringify( gwCalls.map( ( c ) => c.path ) ) );
    assert.equal( gwCalls.filter( ( c ) => c.path === '/memory/upsert' ).length, 1 );
    assert.equal( gwCalls[ gwCalls.length - 1 ].path, '/memory/list', 'the list call went to the gateway too' );
    const upsert = gwCalls.find( ( c ) => c.path === '/memory/upsert' );
    assert.deepEqual( [ upsert.body.api_key, upsert.body.user_id, upsert.body.key_name ], [ 'test-key-not-a-secret', 8, 'kettle' ] );
    assert.equal( wpCalls.length, 0, 'the WordPress store is never called' );
  } );

  test( 'C-M3, M5: the boot lines name the store, its selector, the account, the visible rows and fold versions, and label WordPress deprecated', async () => {
    const M = await import( '../tools-memory/index.js' );
    const lines = M.memoryBootLines( { env: process.env, snap: { enabled: true, table: 'memory', entry_count: 5, norm_versions: gwStats.norm_versions, scope: 'rows visible to this account' },
      who: { ok: true, userId: 8, source: 'TS_CLIENT_USER_ID' } } );
    assert.match( lines[ 0 ], /^\[memory\] store=gateway-postgres: the gateway's Postgres memory table via http:\/\/127\.0\.0\.1:\d+\/memory \(selected by TS_TENANT_GATEWAY_URL \+ TS_CLIENT_API_KEY\); account user 8 \(TS_CLIENT_USER_ID\)$/ );
    assert.equal( lines[ 1 ], '[memory] recall surface: memory table, 5 row(s) visible to this account (rows visible to this account); unfolded: 1, fold 6: 4' );
    assert.match( lines[ 2 ], /^\[memory\] WordPress store at http:\/\/127\.0\.0\.1:\d+\/wp-json\/ava-memory\/v1: DEPRECATED\. Not read, written or pinged by this connector from 13\.59\.0/ );
    const older = M.memoryBootLines( { env: { TS_TENANT_GATEWAY_URL: 'http://g' }, snap: { enabled: true, table: 'memory', entry_count: 2, norm_versions: null }, who: { ok: true, userId: 8, source: 'call_context' } } );
    assert.match( older[ 1 ], /fold versions not reported \(the gateway is older than 2\.432\.0\)$/ );
    assert.equal( older.length, 2, 'no WordPress line when its variable is unset' );
    const noUser = M.memoryBootLines( { env: { TS_TENANT_GATEWAY_URL: 'http://g' }, snap: null, who: { ok: false, reason: 'no account is named' } } );
    assert.match( noUser[ 0 ], /no account named \(no account is named\): calls are refused until TS_CLIENT_USER_ID is set/ );
  } );

  test( 'M4, M5: the boot init reads the gateway\'s stats, never pings WordPress, and returns the named snapshot', async () => {
    const M = await import( '../tools-memory/index.js' );
    await M.initMemorySubsystem();
    assert.ok( gwCalls.some( ( c ) => c.path === '/memory/stats' ) );
    assert.equal( wpCalls.length, 0 );
    const snap = await M.getMemoryHealthSnapshot();
    assert.deepEqual( [ snap.store, snap.table, snap.entry_count, snap.norm_versions ], [ 'gateway-postgres', 'memory', 5, gwStats.norm_versions ] );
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
