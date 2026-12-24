/**
 * src/tests/wo-2026-12-23-02-trading.test.js   (claude-connector v13.80.0)
 *
 * WORK-ORDER-2026-12-23-02, the connector's half: six tools that compose a
 * request and hold nothing. The gateway here is a stand-in that records what
 * it was asked.
 */

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { runWithCallContext } from '../utils/callContext.js';
import * as T from '../tools/trading-tools.js';

const SRC = fileURLToPath( new URL( '../', import.meta.url ) );
const code = ( p ) => readFileSync( SRC + p, 'utf8' ).replace( /\/\*[\s\S]*?\*\//g, '' ).replace( /(^|[\s;{])\/\/.*$/gm, '$1' );
const saved = {};
before( () => { for ( const k of [ 'GATEWAY_URL', 'TS_TENANT_GATEWAY_URL', 'GATEWAY_ADMIN_KEY' ] ) saved[ k ] = process.env[ k ]; delete process.env.TS_TENANT_GATEWAY_URL; Object.assign( process.env, { GATEWAY_URL: 'https://gateway.test', GATEWAY_ADMIN_KEY: 'admin-key-secret-1' } ); } );
after( () => { for ( const [ k, v ] of Object.entries( saved ) ) { if ( v === undefined ) delete process.env[ k ]; else process.env[ k ] = v; } } );

const USER = { tenantId: 't1', userId: 7 };
function gateway( status = 200, body = { ok: true } ) {
  const asked = [];
  return { asked, fetchImpl: async ( url, o ) => { asked.push( { url, headers: o.headers, body: JSON.parse( o.body ) } ); if ( body instanceof Error ) throw body; return { status, json: async () => body }; } };
}
const run = ( handler, args, g, who = USER ) => runWithCallContext( who, () => handler( args, g ) );
const said = ( r ) => JSON.parse( r.content[ 0 ].text );
const TOOLS = { trading_status: [ T.handleTradingStatus, '/status' ], trading_research: [ T.handleTradingResearch, '/research' ], trading_order: [ T.handleTradingOrder, '/order' ], trading_rule: [ T.handleTradingRule, '/rule' ], trading_kill: [ T.handleTradingKill, '/kill' ], trading_report: [ T.handleTradingReport, '/report' ] };

test( 'every tool is defined, offered and answered, and none is offered without an answer', () => {
  assert.deepEqual( T.tradingToolDefinitions.map( ( d ) => d.name ), Object.keys( TOOLS ) );
  const server = code( 'server-http.js' );
  assert.match( server, /\.\.\.tradingToolDefinitions,/ );
  for ( const n of Object.keys( TOOLS ) ) { const fn = `handle${ n.split( '_' ).map( ( w ) => w[ 0 ].toUpperCase() + w.slice( 1 ) ).join( '' ) }`; assert.match( server, new RegExp( `case "${ n }":\\s+return await ${ fn }\\(args\\);` ), n ); assert.equal( typeof T[ fn ], 'function' ); }
} );
test( 'each asks its own route, as the user the gateway named, and a user in the arguments counts for nothing', async () => {
  for ( const [ name, [ handler, path ] ] of Object.entries( TOOLS ) ) {
    const g = gateway();
    await run( handler, { sleeve: 'equities', user_id: 99, tenant_id: 'other', admin: true }, g );
    assert.equal( g.asked[ 0 ].url, `https://gateway.test/ti-trading-service${ path }`, name );
    assert.deepEqual( [ g.asked[ 0 ].body.user_id, g.asked[ 0 ].body.tenant_id, g.asked[ 0 ].body.admin ], [ '7', 't1', undefined ], name );
    assert.equal( g.asked[ 0 ].headers[ 'X-Admin-Key' ], 'admin-key-secret-1' );
  }
} );
test( 'a call that names nobody asks nothing', async () => {
  for ( const [ handler ] of Object.values( TOOLS ) ) { const g = gateway(); const r = await run( handler, {}, g, {} ); assert.equal( r.isError, true ); assert.equal( said( r ).error_kind, 'no_user' ); assert.equal( g.asked.length, 0 ); }
} );
test( 'an order is passed on whole; the kill switch takes a reason and no "off"', async () => {
  const g = gateway();
  const order = { action: 'buy', sleeve: 'crypto', symbol: 'BTC-USDT', quote_id: '5', limit_price: 1, stop_price: 0.9, risk_fraction: 0.5, decision: { thesis: 'x' }, believes: { position: 0 } };
  await run( T.handleTradingOrder, order, g );
  assert.deepEqual( g.asked[ 0 ].body, { ...order, user_id: '7', tenant_id: 't1' } );
  await run( T.handleTradingKill, { reason: 'stop', on: false }, g );
  assert.deepEqual( g.asked[ 1 ].body, { reason: 'stop', user_id: '7', tenant_id: 't1' } );
} );
test( 'a refusal by the engine is an answer with its numbers; a fault is a fault', async () => {
  const no = { ok: false, refusals: [ 'Refused: position would be 14.2 per cent of the envelope, limit 10 per cent' ] };
  const r = await run( T.handleTradingOrder, { action: 'buy' }, gateway( 409, no ) );
  assert.equal( r.isError, undefined );
  assert.deepEqual( said( r ), no );
  assert.equal( ( await run( T.handleTradingStatus, {}, gateway( 503, { ok: false, error: 'starting' } ) ) ).isError, true );
  assert.equal( said( await run( T.handleTradingStatus, {}, gateway( 403, { ok: false, error: 'Trading is not set up for this user.' } ) ) ).error_kind, 'not_the_owner' );
} );
test( 'when the line goes quiet on an order it says that asking again is safe, and shows no key', async () => {
  const r = await run( T.handleTradingOrder, { action: 'buy' }, gateway( 0, new Error( 'connect admin-key-secret-1' ) ) );
  assert.match( said( r ).error, /not known.*cannot place a second order/ );
  assert.doesNotMatch( r.content[ 0 ].text, /admin-key-secret/ );
} );
test( 'C6: this service holds no venue, no credential and no limit', () => {
  const c = code( 'tools/trading-tools.js' );
  assert.doesNotMatch( c, /okx\.com|OK-ACCESS|TRADING_|@stoqey|createHmac|rearm|re_arm|envelope'\s*,|\/kill-off/ );
  const files = readdirSync( SRC, { recursive: true } ).filter( ( f ) => /\.js$/.test( f ) && ! f.startsWith( 'tests' ) );
  for ( const f of files ) assert.doesNotMatch( code( f ), /TRADING_(?:OKX|IBKR|OWNER)|@stoqey/, f );
} );
test( 'no description promises a result, and buying is described with its limits', () => {
  for ( const d of T.tradingToolDefinitions ) { assert.doesNotMatch( d.description, /guarante|profitable|will make/i, d.name ); assert.equal( d.inputSchema.type, 'object' ); }
  assert.match( T.tradingOrderToolDefinition.description, /Do not try again with a different size to get round a refusal/ );
} );
