// src/tests/request-safety.test.js  (claude-connector 13.82.0)
//
// What a stranger can do to this service, tried on the real server: it is
// started on a free port with directories of its own, and spoken to as anyone
// on the internet could. Each test here failed on 13.81.0.
//
// WRITES: temporary directories under os.tmpdir(), removed in after().

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer as createHttp } from 'node:http';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { createHmac } from 'node:crypto';
import { createBodyGate, limitBytes } from '../middleware/bodyGate.js';
import { createMcpSessions } from '../utils/mcpSessions.js';
import { verifyUploadGrant } from '../utils/uploadGrant.js';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const DIR = mkdtempSync( join( tmpdir(), 'request-safety-' ) );
const UPLOADS = join( DIR, 'uploads' );
const KEY = 'request-safety-mcp-key-0123456789abcdef';
const RESTORE = 'request-safety-restore-token-0123456789';
const MB = 1024 * 1024;
const pause = ( ms ) => new Promise( ( r ) => { setTimeout( r, ms ); } );

let proc = null;
let port = 0;
let base = '';
let out = '';

before( async () => {
  for ( const d of [ UPLOADS, join( DIR, 'skill' ), join( DIR, 'data' ) ] ) mkdirSync( d, { recursive: true } );
  writeFileSync( join( DIR, 'skill', 'SKILL.md' ), '# Skill\n' );
  port = await new Promise( ( r ) => { const s = net.createServer(); s.listen( 0, '127.0.0.1', () => { const p = s.address().port; s.close( () => r( p ) ); } ); } );
  base = `http://127.0.0.1:${ port }`;
  const env = { ...process.env, PORT: String( port ), HOST: '127.0.0.1', MCP_API_KEY: KEY, RAILWAY_RESTORE_TOKEN: RESTORE, DATA_DIR: join( DIR, 'data' ), USER_DATA_UPLOAD_DIR: UPLOADS,
    SKILL_FILE_PATH: join( DIR, 'skill', 'SKILL.md' ), BUNDLE_DIR: join( DIR, 'bundles' ), SELF_MODEL_ENABLED: 'false', UPLOAD_SWEEP_ENABLED: 'false', SNAPSHOT_TMP_DIR: DIR,
    SIGNED_URL_SECRET: 'request-safety-signing-secret-0123456789', VOICE_ENABLED: 'true', VOICE_STREAMING_ENABLED: 'true', MCP_ALLOWED_ORIGINS: 'https://app.test', EMAIL_TRACKING_ENABLED: 'false' };
  delete env.WEBHOOK_SECRET;
  proc = spawn( process.execPath, [ join( ROOT, 'src', 'server-http.js' ) ], { cwd: ROOT, env, stdio: [ 'ignore', 'pipe', 'pipe' ] } );
  await new Promise( ( resolve, reject ) => {
    const timer = setTimeout( () => reject( new Error( `it did not start:\n${ out.slice( -2000 ) }` ) ), 30_000 );
    const on = ( d ) => { out += d; if ( /listening on|on http:\/\//.test( out ) ) { clearTimeout( timer ); resolve(); } };
    proc.stdout.on( 'data', on ); proc.stderr.on( 'data', on );
    proc.on( 'exit', ( code ) => { clearTimeout( timer ); reject( new Error( `it exited ${ code }:\n${ out.slice( -2000 ) }` ) ); } );
  } );
} );
after( () => { if ( proc ) { proc.removeAllListeners( 'exit' ); proc.kill( 'SIGKILL' ); } rmSync( DIR, { recursive: true, force: true } ); } );
const alive = async ( what ) => { await pause( 150 ); assert.equal( proc.exitCode, null, `${ what } stopped the service:\n${ out.slice( -600 ) }` ); assert.equal( ( await fetch( `${ base }/health/live` ) ).status, 200 ); };

/** Say that a big body is coming, send the start of it, and see what is answered and how much was taken. */
function announce( path, { headers = {}, size = 60 * MB, first = 1000 } = {} ) {
  return new Promise( ( resolve, reject ) => {
    const c = net.connect( port, '127.0.0.1' );
    let got = '';
    const t0 = Date.now();
    const t = setTimeout( () => { c.destroy(); reject( new Error( `${ path }: nothing was said for 4 seconds, so the body was being waited for` ) ); }, 4000 );
    c.on( 'error', () => {} );
    c.on( 'data', ( d ) => { got += d; if ( /\r\n\r\n/.test( got ) ) { clearTimeout( t ); c.destroy(); resolve( { status: Number( got.split( ' ' )[ 1 ] ), ms: Date.now() - t0, text: got } ); } } );
    c.write( `POST ${ path } HTTP/1.1\r\nHost: x\r\nContent-Length: ${ size }\r\n${ Object.entries( { 'Content-Type': 'application/json', ...headers } ).map( ( [ k, v ] ) => `${ k }: ${ v }\r\n` ).join( '' ) }\r\n` );
    c.write( Buffer.alloc( first, 'x' ) );
  } );
}
const post = async ( path, body, headers = {} ) => { const r = await fetch( `${ base }${ path }`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' || Buffer.isBuffer( body ) ? body : JSON.stringify( body ) } ); const t = await r.text(); let j = null; try { j = JSON.parse( t ); } catch { /* not JSON */ } return { status: r.status, json: j, text: t, headers: r.headers }; };

// ── Bodies ───────────────────────────────────────────────────────────────

test( 'a stranger\'s large body is refused by its key before it is read', async () => {
  for ( const [ path, want ] of [ [ '/restore-skill', 401 ], [ '/restore-modules', 401 ], [ '/ti-skill-compile', 403 ], [ '/tool-call', 401 ], [ '/data/upload', 401 ], [ '/upload/connections', 403 ] ] ) {
    const r = await announce( path );
    assert.equal( r.status, want, `${ path }: ${ r.text.slice( 0, 200 ) }` );
  }
  const wrong = await announce( '/restore-skill', { headers: { 'X-Railway-Restore-Token': 'not-the-token' } } );
  assert.ok( [ 401, 403 ].includes( wrong.status ) );
  assert.equal( ( await announce( '/volume-restore', { headers: { 'Content-Type': 'application/gzip' }, size: 250 * MB } ) ).status, 401 );
  await alive( 'a stranger\'s large body' );
} );
test( 'behind the main key no body is parsed for a stranger, however it is packed', async () => {
  const bomb = zlib.gzipSync( Buffer.alloc( 60 * MB, 32 ) );
  assert.ok( bomb.length < 0.1 * MB );
  assert.equal( ( await post( '/mcp', bomb, { 'content-encoding': 'gzip' } ) ).status, 401 );
  // On a route with a key of its own a small parcel is unpacked to the small limit and no further.
  assert.equal( ( await post( '/restore-skill', bomb, { 'content-encoding': 'gzip' } ) ).status, 413 );
  // Broken JSON from a stranger used to be answered 400, which shows it had been read.
  assert.equal( ( await post( '/mcp', '{"a":' ) ).status, 401 );
} );
test( 'whoever holds a key still sends large ones', async () => {
  const big = { tool_name: 'no_such_tool', tool_input: { data: 'x'.repeat( 5 * MB ) } };
  assert.equal( ( await post( '/tool-call', big, { 'x-railway-restore-token': RESTORE } ) ).status, 404, 'read, and the tool is not there' );
  assert.equal( ( await post( '/mcp', { jsonrpc: '2.0', id: 1, method: 'x', params: 'x'.repeat( 5 * MB ) }, { authorization: `Bearer ${ KEY }` } ) ).status, 400, 'read, and there is no session' );
} );
test( 'the gate: the limit is what the words say, and only a bulk route is ever given the large one', () => {
  assert.deepEqual( [ '2mb', '72MB', '500kb', 1024, '10' ].map( limitBytes ), [ 2 * MB, 72 * MB, 500 * 1024, 1024, 10 ] );
  assert.throws( () => limitBytes( 'lots' ) );
  const via = ( path, known, length ) => { let by = 'none'; createBodyGate( { small: () => { by = 'small'; }, large: () => { by = 'large'; }, smallLimit: '2mb', allowsLarge: ( p ) => p === '/bulk', known: () => known } )( { path, headers: length === undefined ? {} : { 'content-length': String( length ) } }, {}, () => { by = 'unread'; } ); return by; };
  assert.deepEqual( [ via( '/x', true, 9 * MB ), via( '/bulk', true, 9 * MB ), via( '/bulk', false, 9 * MB ), via( '/bulk', false, 2 * MB ), via( '/bulk', false ) ], [ 'small', 'large', 'unread', 'small', 'small' ] );
} );

// ── Uploads ──────────────────────────────────────────────────────────────

/** As the gateway signs one (its lib/upload-grant.js). */
function grant( { secret = RESTORE, exp = Math.floor( Date.now() / 1000 ) + 600, who = 't1:7' } = {} ) {
  const said = `v1.${ exp }.${ Buffer.from( who ).toString( 'base64url' ) }.${ Buffer.alloc( 16, 1 ).toString( 'base64url' ) }`;
  return `${ said }.${ createHmac( 'sha256', createHmac( 'sha256', secret ).update( 'tenax-upload-grant-v1' ).digest() ).update( said ).digest( 'base64url' ) }`;
}
test( 'the pass: the example both services are held to, and what is not one', () => {
  const EXAMPLE = 'v1.1800000600.bHQ6Nw.AQEBAQEBAQEBAQEBAQEBAQ.RCq9JQlVzTgKFx_XAyjZaE6VqGgnRnB4SUC5VbO-WSU';
  const secret = 'example-restore-token-0123456789';
  assert.deepEqual( verifyUploadGrant( EXAMPLE, secret, 1_800_000_001 ), { ok: true, who: 'lt:7' } );
  const why = ( g, s = secret, now = 1_800_000_001 ) => verifyUploadGrant( g, s, now ).reason;
  assert.deepEqual( [ why( EXAMPLE, secret, 1_800_000_600 ), why( EXAMPLE, secret, 1_799_999_000 ), why( EXAMPLE, 'another' ), why( EXAMPLE.replace( 'bHQ6Nw', 'bHQ6OA' ) ), why( EXAMPLE.replace( '1800000600', '1800000700' ) ), why( '' ), why( 'v1.x' ), why( EXAMPLE, '' ) ],
    [ 'expired', 'expired', 'bad_signature', 'bad_signature', 'bad_signature', 'missing', 'malformed', 'not_configured' ] );
} );
test( 'a file is taken with a pass or a key, and from nobody else', async () => {
  const file = { filename: 'notes.txt', content_base64: Buffer.from( 'hello' ).toString( 'base64' ) };
  const stored = () => readdirSync( UPLOADS ).filter( ( f ) => f.endsWith( 'notes.txt' ) ).length;
  for ( const [ headers, reason ] of [ [ {}, 'missing' ], [ { authorization: 'Bearer some-other-key' }, 'malformed' ], [ { authorization: `Bearer ${ grant( { exp: Math.floor( Date.now() / 1000 ) - 1 } ) }` }, 'expired' ], [ { authorization: `Bearer ${ grant( { secret: 'x' } ) }` }, 'bad_signature' ], [ { 'x-railway-restore-token': 'wrong' }, 'missing' ] ] ) {
    const r = await post( '/data/upload', file, headers );
    assert.deepEqual( [ r.status, r.json.success, r.json.error_kind, r.json.reason ], [ 401, false, 'upload_not_allowed', reason ] );
  }
  assert.equal( stored(), 0 );
  assert.equal( ( await post( '/data/upload', file, { authorization: `Bearer ${ grant() }` } ) ).json.success, true );
  assert.equal( ( await post( '/data/upload', { ...file, content_base64: Buffer.alloc( 5 * MB, 1 ).toString( 'base64' ) }, { authorization: `Bearer ${ grant() }` } ) ).json.success, true, 'a large one too' );
  assert.equal( ( await post( '/data/upload', file, { 'x-railway-restore-token': RESTORE } ) ).json.success, true );
  assert.equal( stored(), 3 );
  // A pass is for this and for nothing else.
  assert.equal( ( await post( '/tool-call', {}, { authorization: `Bearer ${ grant() }` } ) ).status, 401 );
  assert.equal( ( await post( '/mcp', {}, { authorization: `Bearer ${ grant() }` } ) ).status, 401 );
} );
test( 'what has been uploaded is listed for a key and for nobody else; the page may send its pass', async () => {
  for ( const headers of [ {}, { authorization: `Bearer ${ grant() }` } ] ) { const r = await fetch( `${ base }/data/upload`, { headers } ); assert.equal( r.status, 401 ); assert.doesNotMatch( await r.text(), /notes|\/uploads/ ); }
  assert.ok( ( await ( await fetch( `${ base }/data/upload`, { headers: { authorization: `Bearer ${ KEY }` } } ) ).json() ).count >= 1 );
  const pre = await fetch( `${ base }/data/upload`, { method: 'OPTIONS', headers: { origin: 'https://app.test', 'access-control-request-headers': 'authorization' } } );
  assert.match( pre.headers.get( 'access-control-allow-headers' ), /Authorization/ );
} );

// ── Pages and links ──────────────────────────────────────────────────────

test( 'the LinkedIn page shows an error as words and never as markup', async () => {
  const r = await fetch( `${ base }/auth/linkedin/callback?error=${ encodeURIComponent( '<script>alert(1)</script>' ) }&error_description=${ encodeURIComponent( '"><img src=x onerror=1>' ) }` );
  const t = await r.text();
  assert.equal( r.status, 400 );
  assert.doesNotMatch( t, /<script|<img/ );
  assert.match( t, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/ );
} );
test( 'a tracked link is followed at once only when this service wrote it', async () => {
  process.env.SIGNED_URL_SECRET = 'request-safety-signing-secret-0123456789';
  process.env.TRACKING_BASE_URL = base;
  const { buildClickTrackedUrl } = await import( '../utils/tracking.js' );
  const made = new URL( buildClickTrackedUrl( 'id-1', 'https://customer.test/a?b=1&c=2' ), base );
  const go = ( q ) => fetch( `${ base }/track/click?${ q }`, { redirect: 'manual' } );
  const ok = await go( made.searchParams );
  assert.deepEqual( [ ok.status, ok.headers.get( 'location' ) ], [ 302, 'https://customer.test/a?b=1&c=2' ] );
  for ( const change of [ ( p ) => p.delete( 'sig' ), ( p ) => p.set( 'url', 'https://evil.test/' ), ( p ) => p.set( 'id', 'id-2' ), ( p ) => p.set( 'sig', '\u00e9'.repeat( 32 ) ), ( p ) => p.append( 'sig', 'x' ) ] ) {
    const p = new URLSearchParams( made.searchParams ); change( p );
    const r = await go( p );
    assert.equal( r.status, 200, String( p ) );
    assert.equal( r.headers.get( 'location' ), null );
    assert.match( await r.text(), /This link goes to <strong>(customer|evil)\.test<\/strong>/ );
  }
  assert.doesNotMatch( await ( await go( new URLSearchParams( { id: 'x', url: 'https://evil.test/"><script>1</script>' } ) ) ).text(), /<script/ );
  assert.match( ( await go( new URLSearchParams( { id: 'x', url: 'javascript:alert(1)' } ) ) ).headers.get( 'location' ), /^https:\/\/truesourceconsulting\.com\.au/ );
} );
test( 'with no webhook secret set nothing is taken; with one, only its holder is heard', async () => {
  const r = await post( '/webhook', { event: 'x' } );
  assert.equal( r.status, 503 );
  assert.match( r.json.error, /WEBHOOK_SECRET is not set/ );
  const { validateWebhookSecret } = await import( '../tools/webhook.js' );
  delete process.env.WEBHOOK_SECRET;
  assert.equal( validateWebhookSecret( {} ), false );
  process.env.WEBHOOK_SECRET = 's3cret';
  assert.deepEqual( [ {}, { 'x-webhook-secret': 's3cre' }, { 'x-webhook-secret': 's3cret' } ].map( validateWebhookSecret ), [ false, false, true ] );
  delete process.env.WEBHOOK_SECRET;
} );

// ── Sessions and sockets ─────────────────────────────────────────────────

test( 'a client of a session that has ended is told so in the way that makes it start another', async () => {
  const auth = { authorization: `Bearer ${ KEY }`, accept: 'application/json, text/event-stream' };
  const gone = await post( '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { ...auth, 'mcp-session-id': '11111111-1111-4111-8111-111111111111' } );
  assert.equal( gone.status, 404 );
  assert.equal( gone.json.error.message, 'Session not found' );
  assert.equal( ( await post( '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, auth ) ).status, 400, 'with no session named it is a mistake of the caller' );
  const init = await post( '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } }, auth );
  const id = init.headers.get( 'mcp-session-id' );
  assert.ok( init.status === 200 && id, init.text.slice( 0, 300 ) );
  await post( '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, { ...auth, 'mcp-session-id': id } );
  assert.match( ( await post( '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { ...auth, 'mcp-session-id': id } ) ).text, /"tools":\[/ );
} );
test( 'a session nobody has used for a day is closed, one in use is not, and the longest unused go first when there are too many', async () => {
  let t = 0;
  const closed = [];
  const S = createMcpSessions( { env: { MCP_SESSION_IDLE_HOURS: '24', MCP_SESSION_MAX: '10' }, now: () => t } );
  const add = ( id ) => S.add( id, { close: async () => { closed.push( id ); if ( id === 'b' ) throw new Error( 'x' ); } } );
  const res = () => { const l = []; return { once: ( e, fn ) => l.push( fn ), done: () => l.forEach( ( fn ) => fn() ) }; };
  add( 'a' ); add( 'b' ); add( 'c' );
  const stream = res(); assert.ok( S.use( 'c', stream ) );
  t = 23 * 3.6e6; const one = res(); S.use( 'a', one ); one.done();
  t = 25 * 3.6e6; S.sweep(); await pause( 5 );
  assert.deepEqual( [ closed, S.size, S.use( 'b', res() ) ], [ [ 'b' ], 2, null ], 'a was used, and c has a stream open' );
  stream.done(); t = 50 * 3.6e6; S.sweep(); await pause( 5 );
  assert.deepEqual( closed, [ 'b', 'a', 'c' ] );
  for ( let i = 0; i < 12; i ++ ) { t += 1; add( `s${ i }` ); }
  await pause( 5 );
  assert.deepEqual( [ S.size, closed.slice( 3 ), S.transports().length ], [ 10, [ 's0', 's1' ], 10 ] );
} );
test( 'a connection dropped while it asks for a socket does not stop the service', async () => {
  for ( const path of [ '/voice/stream', '/anything' ] ) {
    const c = net.connect( port, '127.0.0.1' );
    c.on( 'error', () => {} );
    await new Promise( ( r ) => { c.once( 'connect', r ); } );
    c.write( `GET ${ path } HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n` );
    c.resetAndDestroy();
    await alive( `an upgrade to ${ path }` );
  }
} );
test( 'the same, with the check of who it is still under way; and an address nobody serves is told so', async () => {
  process.env.VOICE_STREAMING_ENABLED = 'true';
  const { attachVoiceStream } = await import( '../voice/voice-stream-server.js' );
  const s = createHttp( ( q, r ) => r.end() );
  await attachVoiceStream( s, { authenticate: () => new Promise( ( r ) => { setTimeout( () => r( { ok: false, status: 401 } ), 120 ); } ) } );
  await new Promise( ( r ) => { s.listen( 0, '127.0.0.1', r ); } );
  const seen = [];
  const note = ( e ) => seen.push( e.code );
  process.on( 'uncaughtException', note );
  const ask = async ( path, drop ) => {
    const c = net.connect( s.address().port, '127.0.0.1' );
    let got = ''; c.on( 'data', ( d ) => { got += d; } ); c.on( 'error', () => {} );
    await new Promise( ( r ) => { c.once( 'connect', r ); } );
    c.write( `GET ${ path } HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n` );
    await pause( 40 ); if ( drop ) c.resetAndDestroy();
    await pause( 200 ); c.destroy();
    return got.split( '\r\n' )[ 0 ];
  };
  try {
    await ask( '/voice/stream', true );
    assert.deepEqual( seen, [] );
    assert.equal( await ask( '/voice/stream', false ), 'HTTP/1.1 401 unauthorised' );
    assert.equal( await ask( '/other', false ), 'HTTP/1.1 404 not_found' );
  } finally { process.off( 'uncaughtException', note ); s.close(); }
} );

test( 'the principles are asked for with the key, and not at all without one', async () => {
  const { fetchRelationalPrinciples } = await import( '../tools/ti-relational-principles-client.js' );
  const asked = [];
  const fetchImpl = async ( url, opts ) => { asked.push( [ url, opts.headers[ 'X-Admin-Key' ] ] ); return { status: 200, ok: true, json: async () => ( { principles: { full_text: 'p' } } ) }; };
  const names = [ 'GATEWAY_URL', 'TS_TENANT_GATEWAY_URL', 'GATEWAY_ADMIN_KEY', 'TS_GATEWAY_URL' ];
  const saved = names.map( ( n ) => process.env[ n ] );
  try {
    names.forEach( ( n ) => { delete process.env[ n ]; } );
    process.env.GATEWAY_URL = 'https://gw.test/';
    assert.equal( await fetchRelationalPrinciples( 'lt', '7', { fetchImpl } ), null );
    assert.deepEqual( asked, [] );
    process.env.GATEWAY_ADMIN_KEY = 'k-1';
    assert.equal( ( await fetchRelationalPrinciples( 'l t', '7', { fetchImpl } ) ).principles.full_text, 'p' );
    assert.deepEqual( asked, [ [ 'https://gw.test/ti-relational-principles/l%20t/7', 'k-1' ] ] );
  } finally { names.forEach( ( n, i ) => { if ( saved[ i ] === undefined ) delete process.env[ n ]; else process.env[ n ] = saved[ i ]; } ); }
} );
