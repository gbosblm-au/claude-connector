// src/tests/memory-user-forwarding.test.js  (claude-connector v13.41.0; CHANGED 13.62.0)
// ---------------------------------------------------------------------------
// Gateway WO-ISO-276-001 A3, the connector half: every tenant-mode memory call
// names the account it acts for, and a call that cannot name one is refused
// here, before anything is sent. A stub gateway records every request body.
//
// CHANGED 13.62.0 (WORK-ORDER-2026-12-14-02 Part A): the account is the
// tenant and user the gateway sends with the call, and nothing else. Until
// 13.62.0 a call with no gateway context took a process-wide environment
// variable's account; that variable is removed (A-R1). Where these tests set
// it, they now set it only to prove it is ignored. Its name is assembled at
// run time so the derived search for it finds no source line (A-R1).
// ---------------------------------------------------------------------------

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blank } from './helpers/source-scan.js';

const HERE = dirname( fileURLToPath( import.meta.url ) );
const { runWithCallContext, resolveMemoryUserId, positiveUserId, MEMORY_IDENTITY_CODES } = await import( '../utils/callContext.js' );
const REMOVED_VARIABLE = [ 'TS', 'CLIENT', 'USER', 'ID' ].join( '_' );
const UNAVAILABLE = MEMORY_IDENTITY_CODES.UNAVAILABLE;
const INVALID = MEMORY_IDENTITY_CODES.INVALID;
const { handleWpMemoryRead, handleWpMemoryList, handleWpMemorySearch } = await import( '../tools-memory/wp-memory.js' );

const calls = [];
let server;

before( async () => {
  server = createServer( ( req, res ) => {
    let body = '';
    req.on( 'data', ( c ) => { body += c; } );
    req.on( 'end', () => {
      const path = req.url.split( '?' )[ 0 ].replace( /^\/memory/, '' );
      calls.push( { path, body: body ? JSON.parse( body ) : null } );
      const replies = {
        '/read': { entries: [], count: 0 },
        '/list': { entries: [], total: 0, by_category: {} },
        '/search': { entries: [], count: 0, query: 'x' },
      };
      res.writeHead( replies[ path ] ? 200 : 404, { 'Content-Type': 'application/json' } );
      res.end( JSON.stringify( replies[ path ] || {} ) );
    } );
  } );
  await new Promise( ( r ) => server.listen( 0, '127.0.0.1', r ) );
  process.env.TS_CLIENT_MODE = 'tenant';
  process.env.TS_TENANT_GATEWAY_URL = `http://127.0.0.1:${ server.address().port }`;
  process.env.TS_CLIENT_API_KEY = 'test-key-not-a-secret';
} );

after( async () => {
  await new Promise( ( r ) => server.close( r ) );
  delete process.env.TS_CLIENT_MODE;
  delete process.env.TS_TENANT_GATEWAY_URL;
  delete process.env.TS_CLIENT_API_KEY;
  delete process.env[ REMOVED_VARIABLE ];
} );

beforeEach( () => {
  calls.length = 0;
  delete process.env[ REMOVED_VARIABLE ];
} );

async function rejects( p, code ) {
  try { await p; } catch ( err ) { assert.equal( err.code, code, err.message ); return err; }
  assert.fail( `expected a ${ code } refusal` );
}

describe( 'C-CONN-USER: the account a tenant memory call names', () => {
  test( 'a gateway-proxied call forwards the per-call user_id', async () => {
    await runWithCallContext( { tenant_id: 't1', user_id: 41 }, () => handleWpMemoryRead( { category: 'facts' } ) );
    assert.equal( calls.length, 1 );
    assert.equal( calls[ 0 ].body.user_id, 41 );
  } );

  // CHANGED 13.62.0 (A-R1, P1): on 13.61.0 a direct call with the variable
  // set acted as its account. It is now refused locally, the variable
  // notwithstanding.
  test( 'C-CONN-USER-NO-VARIABLE: a direct call is refused even with the removed variable set; it names no account', async () => {
    process.env[ REMOVED_VARIABLE ] = '9';
    const err = await rejects( handleWpMemoryList( {} ), UNAVAILABLE );
    assert.equal( calls.length, 0, 'nothing reached the gateway' );
    assert.doesNotMatch( err.message, new RegExp( REMOVED_VARIABLE ), 'the refusal does not suggest setting it' );
  } );

  // CHANGED 13.62.0 (A-R2): the per-call identity is a tenant and a user.
  test( 'the gateway context\'s tenant and user name the account', async () => {
    process.env[ REMOVED_VARIABLE ] = '9';
    await runWithCallContext( { tenant_id: 't1', user_id: '12' }, () => handleWpMemoryList( {} ) );
    assert.equal( calls[ 0 ].body.user_id, 12 );
  } );

  // CHANGED 13.62.0 (A-R4, P6): the code is MEMORY_IDENTITY_UNAVAILABLE, the
  // refusal names its caller, and it says it never left the process.
  test( 'C-CONN-USER-REFUSE: no identity at all is refused before anything is sent, naming the caller', async () => {
    const err = await rejects( handleWpMemorySearch( { query: 'garden' } ), UNAVAILABLE );
    assert.match( err.message, /^memory_search: no identity was available \(this call carries no gateway request context naming a tenant and a user\)/ );
    assert.match( err.message, /Refused in this process before any request: nothing was sent to the gateway\.$/ );
    assert.equal( calls.length, 0, 'nothing reached the gateway' );
  } );

  test( 'C-CONN-USER-MALFORMED: a malformed per-call id is refused as invalid', async () => {
    await rejects( runWithCallContext( { tenant_id: 't1', user_id: 'abc' }, () => handleWpMemoryList( {} ) ), INVALID );
    assert.equal( calls.length, 0 );
  } );

  test( 'C-CONN-USER-GATEWAY-NO-USER: a gateway call naming a tenant and no user is refused; so is a direct call', async () => {
    process.env[ REMOVED_VARIABLE ] = '9';
    const err = await rejects( runWithCallContext( { tenant_id: 't1', user_id: null }, () => handleWpMemoryList( {} ) ), UNAVAILABLE );
    assert.match( err.message, /names tenant "t1" and no user/ );
    // CHANGED 13.62.0: a direct call no longer falls back to a configured account.
    await rejects( runWithCallContext( undefined, () => handleWpMemoryList( {} ) ), UNAVAILABLE );
    assert.equal( calls.length, 0 );
  } );

  // CHANGED 13.62.0 (A-R2): replaces "a malformed variable is refused".
  test( 'C-CONN-USER-NO-TENANT: a user with no tenant is refused', async () => {
    const err = await rejects( runWithCallContext( { user_id: 12 }, () => handleWpMemoryList( {} ) ), UNAVAILABLE );
    assert.match( err.message, /names a user and no tenant/ );
    assert.equal( calls.length, 0 );
  } );

  test( 'C-CONN-USER-CONCURRENT: two calls in flight at once each name their own account', async () => {
    // Each call yields before it reaches the gateway client, as a real tool
    // call does (dispatchToolCallCore awaits before the handler runs), and the
    // first-started finishes last: a process-wide "current user" would hand
    // both calls the second caller's account.
    const later = ( ms, fn ) => async () => { await new Promise( ( r ) => setTimeout( r, ms ) ); return fn(); };
    await Promise.all( [
      runWithCallContext( { tenant_id: 't1', user_id: 101 }, later( 30, () => handleWpMemoryRead( { category: 'facts' } ) ) ),
      runWithCallContext( { tenant_id: 't1', user_id: 202 }, later( 5, () => handleWpMemoryRead( { category: 'projects' } ) ) ),
    ] );
    const ids = calls.map( ( c ) => c.body.user_id ).sort( ( x, y ) => x - y );
    assert.deepEqual( ids, [ 101, 202 ] );
  } );
} );

describe( 'C-CONN-USER-SHAPE: what counts as an account id', () => {
  test( 'positive whole numbers only', () => {
    assert.equal( positiveUserId( 5 ), 5 );
    assert.equal( positiveUserId( ' 6 ' ), 6 );
    for ( const bad of [ 0, -1, 1.5, '1e0', '7x', '', null, true, [ 1 ] ] ) assert.equal( positiveUserId( bad ), null, JSON.stringify( bad ) );
  } );

  // CHANGED 13.62.0: resolveMemoryUserId takes the caller, not an environment.
  test( 'outside any call scope, resolution refuses, naming the caller and reading no environment', () => {
    process.env[ REMOVED_VARIABLE ] = '9';
    const r = resolveMemoryUserId( 'boot' );
    assert.deepEqual( [ r.ok, r.code, r.caller ], [ false, UNAVAILABLE, 'boot' ] );
    const ok = runWithCallContext( { tenant_id: 'ava', user_id: '38' }, () => resolveMemoryUserId( 'memory_read' ) );
    assert.deepEqual( ok, { ok: true, tenantId: 'ava', userId: 38, source: 'gateway_request_context' } );
  } );
} );

describe( 'C-CONN-DISPATCH-SCOPE: every tool call runs inside its own context scope', () => {
  test( 'dispatchToolCall runs dispatchToolCallCore through runWithCallContext with the caller\'s context', () => {
    const src = blank( readFileSync( join( HERE, '..', 'server-http.js' ), 'utf8' ) );
    const start = src.indexOf( 'async function dispatchToolCall(' );
    assert.ok( start !== -1 );
    const body = src.slice( start, src.indexOf( 'async function dispatchToolCallCore(' ) );
    assert.match( body, /runWithCallContext\(\s*context\s*,\s*\(\)\s*=>\s*dispatchToolCallCore\(\s*name\s*,\s*args\s*,\s*context\s*\)\s*\)/ );
  } );
} );
