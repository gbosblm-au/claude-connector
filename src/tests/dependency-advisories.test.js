/**
 * src/tests/dependency-advisories.test.js   (claude-connector 13.81.0, 13.82.0)
 *
 * The faults that were published against the web framework's packages, tried on
 * the packages that are installed. The first one mattered: a request body that
 * was read before the key was looked at could stop the whole service. The gateway
 * has the same file for its own copies (Gateway 2.464.0).
 *
 * The last test holds the versions, in the lock file and on disk, so that a
 * change of the lock cannot bring an old one back unseen.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import compression from 'compression';
import express from 'express';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const require = createRequire( import.meta.url );
/** What Express itself loads, which is not always the copy at the top. */
const viaExpress = createRequire( require.resolve( 'express' ) );
const pause = ( ms ) => new Promise( ( r ) => { setTimeout( r, ms ); } );

/** The first version of each that has the fix, by the advisory. */
const FIXED = Object.freeze( {
  'body-parser': '2.4.0',   // GHSA-27r3-jxmh-p828
  compression:   '1.8.2',   // GHSA-vc2v-76pw-4v95
  'proxy-addr':  '2.0.8',   // GHSA-jqcg-44mw-7w3h
  qs:            '6.16.1',  // GHSA-x5fp-wj9c-mxmx, GHSA-4mjr-xmp4-gh2g, GHSA-6pq8-jhm2-2vcw
  semver:        '7.8.6',   // GHSA-rfgr-cjwv-66j6
  // 13.82.0. Where the fix is in more than one line of versions, the first in each.
  '@hono/node-server': '2.1.3', '@modelcontextprotocol/sdk': '1.31.1', 'brace-expansion': { 1: '1.1.21', 2: '2.1.7' }, 'cross-spawn': '7.1.1', 'css-what': '8.0.1', 'csv-parse': '7.0.2',
  'fast-uri': '3.1.9', hono: '4.13.25', 'ip-address': '10.7.4', nodemailer: '10.1.4', parse5: '8.1.1', tmp: '0.2.6', undici: '7.30.1', unzipper: '0.12.5', uuid: '11.1.1', ws: '8.22.3', zod: '4.6.6',
} );

async function listen( app ) {
  const server = app.listen( 0, '127.0.0.1' );
  await once( server, 'listening' );
  return { port: server.address().port, close: () => { server.closeAllConnections(); return new Promise( ( r ) => { server.close( r ); } ); } };
}

test( 'body-parser: bytes that come after a compressed body do not stop the service', { timeout: 20_000 }, async () => {
  // In a process of its own, as the fault ends the process.
  const child = spawn( process.execPath, [ '--input-type=module', '-e', `
    import express from 'express';
    const app = express();
    app.use( express.json() );
    app.post( '/', ( req, res ) => res.json( req.body ) );
    const s = app.listen( 0, '127.0.0.1', () => console.log( s.address().port ) );` ], { cwd: ROOT, stdio: [ 'ignore', 'pipe', 'pipe' ] } );
  let said = '';
  child.stderr.on( 'data', ( d ) => { said += d; } );
  try {
    const port = Number( String( ( await once( child.stdout, 'data' ) )[ 0 ] ).trim() );
    const body = Buffer.concat( [ zlib.gzipSync( '{"a":1}' ), Buffer.from( [ 0 ] ) ] );
    const c = net.connect( port, '127.0.0.1' );
    c.on( 'error', () => {} );
    let reply = '';
    c.on( 'data', ( d ) => { reply += d; } );
    c.write( `POST / HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nContent-Length: ${ body.length + 8 }\r\n\r\n` );
    c.write( body );
    for ( let i = 0; i < 100 && ! reply.includes( '{"a":1}' ); i ++ ) await pause( 20 );
    assert.match( reply, /^HTTP\/1\.1 200[\s\S]*\{"a":1\}/, 'the body was read' );
    c.write( 'zzzzzzzz' );
    await pause( 300 );
    c.destroy();
    assert.equal( child.exitCode, null, `the process ended: ${ said.slice( 0, 300 ) }` );
    const again = await fetch( `http://127.0.0.1:${ port }/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"b":2}' } );
    assert.deepEqual( await again.json(), { b: 2 }, 'and it still answers' );
  } finally { child.kill(); }
} );

test( 'body-parser: a compressed body is still read, and a broken one is still refused', async () => {
  const app = express();
  app.use( express.json( { limit: '1kb' } ) );
  app.post( '/', ( req, res ) => res.json( req.body ) );
  app.use( ( err, req, res, _next ) => res.status( err.status || 500 ).json( { type: err.type || null } ) );
  const s = await listen( app );
  const post = async ( body, headers = {} ) => { const r = await fetch( `http://127.0.0.1:${ s.port }/`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body } ); return [ r.status, await r.json() ]; };
  try {
    assert.deepEqual( await post( zlib.gzipSync( '{"a":1}' ), { 'content-encoding': 'gzip' } ), [ 200, { a: 1 } ] );
    assert.equal( ( await post( 'not gzip at all', { 'content-encoding': 'gzip' } ) )[ 0 ], 400 );
    // The limit is on what the body unpacks to, not on what was sent.
    assert.deepEqual( await post( zlib.gzipSync( JSON.stringify( 'x'.repeat( 5000 ) ) ), { 'content-encoding': 'gzip' } ), [ 413, { type: 'entity.too.large' } ] );
    assert.deepEqual( await post( '{"a":' ), [ 400, { type: 'entity.parse.failed' } ] );
  } finally { await s.close(); }
} );

test( 'compression: a client that leaves half way leaves no compressor behind, and what is written after is dropped quietly', { timeout: 20_000 }, async ( t ) => {
  const made = new Set();
  const write = zlib.Gzip.prototype.write;
  Object.defineProperty( zlib.Gzip.prototype, 'write', { configurable: true, writable: true, value( ...a ) { made.add( this ); return write.apply( this, a ); } } );
  t.after( () => { delete zlib.Gzip.prototype.write; } );
  const app = express();
  let finished = 0;
  app.use( compression( { threshold: 1024 } ) );
  app.get( '/', ( req, res ) => {
    res.type( 'text/plain' );
    let n = 0;
    const timer = setInterval( () => { res.write( `${ 'x'.repeat( 100_000 ) }${ Math.random() }` ); n += 1; if ( n === 12 ) { clearInterval( timer ); res.end(); finished += 1; } }, 20 );
  } );
  const s = await listen( app );
  try {
    const req = http.get( { port: s.port, host: '127.0.0.1', headers: { 'accept-encoding': 'gzip' } } );
    req.on( 'error', () => {} );
    const [ res ] = await once( req, 'response' );
    assert.equal( res.headers[ 'content-encoding' ], 'gzip' );
    await once( res, 'data' );
    req.destroy();
    for ( let i = 0; i < 100 && ! finished; i ++ ) await pause( 20 );
    await pause( 50 );
    assert.equal( finished, 1, 'the handler ran to its end' );
    assert.equal( made.size, 1 );
    assert.deepEqual( [ ...made ].map( ( x ) => x.destroyed ), [ true ], 'released' );
  } finally { await s.close(); }
} );

test( 'compression: a whole answer arrives whole, and a live stream is passed on as it is written', async () => {
  const app = express();
  // The filter of server-http.js, in the part that matters here.
  app.use( compression( { threshold: 1024, filter: ( req, res ) => ! String( res.getHeader( 'Content-Type' ) || '' ).includes( 'text/event-stream' ) && compression.filter( req, res ) } ) );
  const big = { rows: Array.from( { length: 500 }, ( _, i ) => ( { i, text: `row ${ i }` } ) ) };
  app.get( '/big', ( req, res ) => res.json( big ) );
  let more;
  app.get( '/live', ( req, res ) => { res.setHeader( 'Content-Type', 'text/event-stream' ); res.write( 'data: one\n\n' ); more = () => res.end( 'data: two\n\n' ); } );
  const s = await listen( app );
  try {
    const r = await fetch( `http://127.0.0.1:${ s.port }/big` );
    assert.equal( r.headers.get( 'content-encoding' ), 'gzip' );
    assert.deepEqual( await r.json(), big );
    const live = await fetch( `http://127.0.0.1:${ s.port }/live` );
    assert.equal( live.headers.get( 'content-encoding' ), null );
    const reader = live.body.getReader();
    assert.equal( new TextDecoder().decode( ( await reader.read() ).value ), 'data: one\n\n', 'before the answer has ended' );
    more();
    assert.equal( new TextDecoder().decode( ( await reader.read() ).value ), 'data: two\n\n' );
    assert.equal( ( await reader.read() ).done, true );
  } finally { await s.close(); }
} );

test( 'proxy-addr: an IPv4 address written as IPv6 is not taken for one of the proxies', () => {
  const { compile } = viaExpress( 'proxy-addr' );
  assert.equal( compile( '::/8' )( '::ffff:203.0.113.9' ), false );
  assert.equal( compile( '10.0.0.0/8' )( '::ffff:10.1.2.3' ), true, 'a proxy that is one still is' );
} );

test( 'domutils is held at 3 and why: cheerio calls what 4 no longer has, so the pages given to it are bounded instead', async () => {
  // Its published faults are all of a page nested or repeated without end. src/tests/hostile-pages.test.js holds the bounds.
  const lock = JSON.parse( readFileSync( join( ROOT, 'package-lock.json' ), 'utf8' ) ).packages;
  assert.equal( lock[ 'node_modules/domutils' ].version.split( '.' )[ 0 ], '3' );
  const { load } = await import( 'cheerio' );
  assert.equal( load( '<p>a<b>c</b>' )( 'p > b' ).text(), 'c' );
  // Nothing here gives cheerio a page of its own accord.
  const src = join( ROOT, 'src' );
  const users = readdirSync( src, { recursive: true } ).map( String ).filter( ( f ) => f.endsWith( '.js' ) && ! f.includes( 'tests' ) && /from ['"]cheerio['"]/.test( readFileSync( join( src, f ), 'utf8' ) ) );
  assert.deepEqual( users, [ join( 'utils', 'boundedHtml.js' ) ] );
} );

test( 'the fixed versions are the ones locked and the ones on disk, in every copy', () => {
  const parts = ( v ) => v.split( '.' ).map( Number );
  const atLeast = ( v, min ) => { const [ a, b ] = [ parts( v ), parts( min ) ]; for ( let i = 0; i < 3; i ++ ) if ( a[ i ] !== b[ i ] ) return a[ i ] > b[ i ]; return true; };
  assert.deepEqual( [ atLeast( '1.20.10', '1.20.9' ), atLeast( '1.20.8', '1.20.9' ), atLeast( '2.0.0', '1.20.9' ) ], [ true, false, true ] );
  const lock = JSON.parse( readFileSync( join( ROOT, 'package-lock.json' ), 'utf8' ) ).packages;
  for ( const [ name, min ] of Object.entries( FIXED ) ) {
    const copies = Object.entries( lock ).filter( ( [ path ] ) => path.endsWith( `node_modules/${ name }` ) );
    assert.ok( copies.length, `${ name } is in the lock file` );
    for ( const [ path, { version } ] of copies ) {
      const from = typeof min === 'string' ? min : min[ version.split( '.' )[ 0 ] ];
      assert.ok( from && atLeast( version, from ), `${ path } is ${ version }, and the fix is in ${ from }` );
      const disk = join( ROOT, path, 'package.json' );
      if ( existsSync( disk ) ) assert.equal( JSON.parse( readFileSync( disk, 'utf8' ) ).version, version, `${ path } on disk is not what is locked: run npm ci` );
    }
  }
} );
