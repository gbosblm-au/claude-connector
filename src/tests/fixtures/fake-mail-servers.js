/**
 * src/tests/fixtures/fake-mail-servers.js   (claude-connector v13.76.0)
 *
 * An IMAP server and an SMTP server on this machine, over real TLS, for tests.
 * Enough of each protocol for the real clients to work against, and both keep
 * every command they were sent, which is what the tests read: a claim such as
 * "nothing is ever marked, moved or deleted" is checked against what arrived.
 *
 * The certificate is made for the run by openssl and thrown away after it.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:tls';

/** @returns {{ key: Buffer, cert: Buffer }|null} null when this machine has no openssl */
export function makeCertificate( host = 'mail.test' ) {
  const dir = mkdtempSync( join( tmpdir(), 'mail-cert-' ) );
  try {
    execFileSync( 'openssl', [ 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${ host }`, '-addext', `subjectAltName=DNS:${ host }`, '-keyout', join( dir, 'k' ), '-out', join( dir, 'c' ) ], { stdio: 'ignore' } );
    return { key: readFileSync( join( dir, 'k' ) ), cert: readFileSync( join( dir, 'c' ) ) };
  } catch { return null; } finally { rmSync( dir, { recursive: true, force: true } ); }
}

const listen = ( server ) => new Promise( ( resolve ) => { server.listen( 0, '127.0.0.1', () => resolve( server.address().port ) ); } );

/** Lines from a socket, one at a time. */
function onLines( socket, handle ) {
  let buffer = '';
  socket.on( 'error', () => {} );
  socket.on( 'data', ( d ) => {
    buffer += d.toString( 'latin1' );
    for ( let i = buffer.indexOf( '\r\n' ); i >= 0; i = buffer.indexOf( '\r\n' ) ) { const line = buffer.slice( 0, i ); buffer = buffer.slice( i + 2 ); handle( line ); }
  } );
}

const q = ( s ) => `"${ String( s ).replace( /[\\"]/g, '\\$&' ) }"`;
const literal = ( s ) => `{${ Buffer.byteLength( s ) }}\r\n${ Buffer.from( s, 'utf8' ).toString( 'latin1' ) }`;

/**
 * @param {{ key, cert }} tls
 * @param {object} box  { password, folders: { <path>: { flags?, uidvalidity, messages: [ { uid, date, headers, structure, parts: { '1': { mime, body } } } ] } } }
 *   v13.83.0, for moving: capability (what the server says it can do, beyond IMAP4rev1 and AUTH=PLAIN), refuse (a list of commands
 *   answered NO, such as 'UID MOVE'), noCopyUid (it does not say what number a moved message was given), dropAfter (a command after
 *   whose work the connection is lost), and for a folder readOnly. A folder opened with EXAMINE refuses every change, and CLOSE on one opened with SELECT
 *   removes every message in it that is marked as deleted, as the protocol has it.
 * @returns {Promise<{ port: number, commands: string[], close: () => Promise<void> }>}
 */
export async function fakeImap( tls, box ) {
  const commands = [];
  const sockets = new Set();
  const server = createServer( tls, ( socket ) => {
    sockets.add( socket );
    let folder = null;
    let writable = false;
    let waiting = null;
    const send = ( s ) => { if ( ! socket.destroyed ) socket.write( `${ s }\r\n`, 'latin1' ); };
    send( '* OK ready' );
    const signIn = ( tag, pass ) => ( pass === box.password ? send( `${ tag } OK signed in` ) : send( `${ tag } NO [AUTHENTICATIONFAILED] Invalid credentials for user me@mail.test` ) );
    onLines( socket, ( line ) => {
      if ( waiting ) { const tag = waiting; waiting = null; signIn( tag, Buffer.from( line, 'base64' ).toString( 'utf8' ).split( '\u0000' )[ 2 ] ); return; }
      const [ , tag, rest ] = /^(\S+) (.*)$/.exec( line ) || [];
      if ( ! tag ) return;
      commands.push( /^(?:LOGIN|AUTHENTICATE)/i.test( rest ) ? rest.split( ' ' )[ 0 ] : rest );
      const verb = rest.toUpperCase();
      if ( verb.startsWith( 'CAPABILITY' ) ) { send( `* CAPABILITY IMAP4rev1 AUTH=PLAIN ${ box.capability ?? 'SPECIAL-USE UIDPLUS' }`.trimEnd() ); return send( `${ tag } OK` ); }
      if ( verb.startsWith( 'AUTHENTICATE PLAIN' ) ) {
        const initial = rest.split( ' ' )[ 2 ];
        if ( initial ) return signIn( tag, Buffer.from( initial, 'base64' ).toString( 'utf8' ).split( '\u0000' )[ 2 ] );
        waiting = tag;
        return send( '+ ' );
      }
      if ( verb.startsWith( 'LOGIN' ) ) return signIn( tag, /"?([^"\s]+)"?\s*$/.exec( rest )[ 1 ] );
      if ( verb.startsWith( 'LIST' ) || verb.startsWith( 'LSUB' ) ) {
        const kind = verb.slice( 0, 4 );
        if ( ! /""\s*"?$/.test( rest ) || /\*/.test( rest ) ) for ( const [ path, f ] of Object.entries( box.folders ) ) send( `* ${ kind } (${ f.flags || '\\HasNoChildren' }) "/" ${ q( path ) }` );
        return send( `${ tag } OK` );
      }
      if ( verb.startsWith( 'EXAMINE' ) || verb.startsWith( 'SELECT' ) ) {
        const path = /^\S+ "?([^"]+)"?/.exec( rest )[ 1 ];
        folder = box.folders[ path ];
        if ( ! folder ) return send( `${ tag } NO no such mailbox` );
        const next = Math.max( folder.uidnext || 1, 1 + Math.max( 0, ...folder.messages.map( ( m ) => m.uid ) ) );
        send( '* FLAGS (\\Seen)' );
        send( `* ${ folder.messages.length } EXISTS` );
        send( '* 0 RECENT' );
        send( `* OK [UIDVALIDITY ${ folder.uidvalidity }] ok` );
        send( `* OK [UIDNEXT ${ next }] ok` );
        writable = verb.startsWith( 'SELECT' ) && ! folder.readOnly;
        if ( writable ) send( '* OK [PERMANENTFLAGS (\\Deleted \\Seen \\*)] ok' );
        return send( `${ tag } OK [READ-${ writable ? 'WRITE' : 'ONLY' }] opened` );
      }
      const change = /^(UID MOVE|UID COPY|UID STORE|UID EXPUNGE|EXPUNGE)\b ?(\d+)? ?(.*)$/i.exec( rest );
      if ( change ) {
        const what = change[ 1 ].toUpperCase();
        if ( ! writable ) return send( `${ tag } NO [READ-ONLY] this folder is open for reading` );
        if ( box.refuse?.includes( what ) ) return send( `${ tag } NO not allowed` );
        const uid = Number( change[ 2 ] );
        const m = folder.messages.find( ( x ) => x.uid === uid );
        const drop = ( gone ) => { for ( const x of gone ) { send( `* ${ folder.messages.indexOf( x ) + 1 } EXPUNGE` ); folder.messages.splice( folder.messages.indexOf( x ), 1 ); } };
        let code = '';
        if ( what === 'UID MOVE' || what === 'UID COPY' ) {
          const to = box.folders[ change[ 3 ].replace( /^"|"$/g, '' ) ];
          if ( ! to ) return send( `${ tag } NO [TRYCREATE] no such mailbox` );
          if ( m ) {
            const given = Math.max( to.uidnext || 1, 1 + Math.max( 0, ...to.messages.map( ( x ) => x.uid ) ) );
            to.messages.push( { ...m, uid: given } );
            to.uidnext = given + 1;
            if ( ! box.noCopyUid ) code = `[COPYUID ${ to.uidvalidity } ${ uid } ${ given }] `;
            if ( what === 'UID MOVE' ) { if ( code ) send( `* OK ${ code }moved` ); code = ''; drop( [ m ] ); }
          }
        } else if ( what === 'UID STORE' ) { if ( m && /\+FLAGS/i.test( change[ 3 ] ) ) m.flags = [ ...new Set( [ ...( m.flags || [] ), ...change[ 3 ].match( /\\\w+/g ) ] ) ]; }
        else drop( folder.messages.filter( ( x ) => x.flags?.includes( '\\Deleted' ) && ( what === 'EXPUNGE' || x.uid === uid ) ) );
        if ( box.dropAfter === what ) return socket.destroy();
        return send( `${ tag } OK ${ code }done` );
      }
      if ( verb.startsWith( 'UID SEARCH' ) ) {
        const range = /UID (\d+):\*/i.exec( rest.slice( 10 ) );
        const since = /SINCE "?(\d{1,2}-\w{3}-\d{4})/i.exec( rest );
        const all = folder.messages.map( ( m ) => m.uid );
        let uids = range ? all.filter( ( u ) => u >= Number( range[ 1 ] ) ) : all;
        // The protocol: "n:*" is never empty in a mailbox that has a message.
        if ( range && ! uids.length && all.length ) uids = [ Math.max( ...all ) ];
        if ( since ) uids = folder.messages.filter( ( m ) => Date.parse( m.date ) >= Date.parse( `${ since[ 1 ] } UTC` ) ).map( ( m ) => m.uid );
        send( `* SEARCH ${ uids.join( ' ' ) }`.trimEnd() );
        return send( `${ tag } OK` );
      }
      if ( verb.startsWith( 'UID FETCH' ) ) {
        const uid = Number( /^UID FETCH (\d+)/i.exec( rest )[ 1 ] );
        const at = folder.messages.findIndex( ( m ) => m.uid === uid );
        if ( at < 0 ) return send( `${ tag } OK` );
        const m = folder.messages[ at ];
        if ( box.dropOn === uid ) return socket.destroy();
        const items = [ `UID ${ uid }` ];
        if ( /\bFLAGS\b/i.test( rest ) ) items.push( `FLAGS (${ ( m.flags || [] ).join( ' ' ) })` );
        if ( /INTERNALDATE/i.test( rest ) ) items.push( `INTERNALDATE ${ q( m.internal || '22-Dec-2026 09:00:00 +0000' ) }` );
        if ( /BODYSTRUCTURE/i.test( rest ) ) items.push( `BODYSTRUCTURE ${ m.structure }` );
        if ( /RFC822\.SIZE/i.test( rest ) ) items.push( 'RFC822.SIZE 1000' );
        for ( const [ , section, start ] of rest.matchAll( /BODY\.PEEK\[([^\]]*)\](?:<(\d+)\.\d+>)?/gi ) ) {
          const s = section.toUpperCase();
          const part = s.replace( /\.MIME$/, '' );
          const own = m.parts[ part ] || ( s === 'TEXT' ? m.parts[ '1' ] : null );
          const text = s.startsWith( 'HEADER' ) ? `${ m.headers }${ s === 'HEADER' ? `\r\n${ m.parts[ '1' ].mime }` : '' }\r\n\r\n` : s.endsWith( '.MIME' ) ? `${ own.mime }\r\n\r\n` : own?.body.slice( Number( start || 0 ), Number( start || 0 ) + 65536 );
          items.push( `BODY[${ section }]${ start === undefined ? '' : `<${ start }>` } ${ text === undefined ? 'NIL' : literal( text ) }` );
        }
        send( `* ${ at + 1 } FETCH (${ items.join( ' ' ) })` );
        return send( `${ tag } OK` );
      }
      if ( verb.startsWith( 'CLOSE' ) && folder ) { if ( writable ) folder.messages = folder.messages.filter( ( x ) => ! x.flags?.includes( '\\Deleted' ) ); folder = null; writable = false; return send( `${ tag } OK closed` ); }
      if ( verb.startsWith( 'LOGOUT' ) ) { send( '* BYE' ); send( `${ tag } OK` ); return socket.end(); }
      return send( `${ tag } OK` );
    } );
  } );
  server.on( 'tlsClientError', () => {} );
  return { port: await listen( server ), commands, close: () => new Promise( ( r ) => { for ( const s of sockets ) s.destroy(); server.close( () => r() ); } ) };
}

/** @param {{ password: string, dropAfterData?: boolean, refuse?: string }} opts */
export async function fakeSmtp( tls, { password, dropAfterData = false, refuse = null } ) {
  const messages = [];
  const sockets = new Set();
  const server = createServer( tls, ( socket ) => {
    sockets.add( socket );
    let m = { from: null, to: [], data: null };
    let reading = null;
    const send = ( s ) => { if ( ! socket.destroyed ) socket.write( `${ s }\r\n` ); };
    send( '220 ready' );
    onLines( socket, ( line ) => {
      if ( reading ) {
        if ( line !== '.' ) { reading.push( line ); return; }
        m.data = reading.join( '\r\n' );
        reading = null;
        messages.push( m );
        if ( dropAfterData ) { socket.destroy(); return; }
        send( '250 2.0.0 queued as T1' );
        m = { from: null, to: [], data: null };
        return;
      }
      const verb = line.toUpperCase();
      if ( verb.startsWith( 'EHLO' ) ) { send( '250-hello' ); send( '250 AUTH PLAIN' ); return; }
      if ( verb.startsWith( 'AUTH PLAIN' ) ) { send( Buffer.from( line.split( ' ' )[ 2 ] || '', 'base64' ).toString().split( '\u0000' )[ 2 ] === password ? '235 ok' : '535 5.7.8 bad credentials for me@mail.test' ); return; }
      if ( verb.startsWith( 'MAIL FROM' ) ) { m.from = /<(.*?)>/.exec( line )[ 1 ]; send( '250 ok' ); return; }
      if ( verb.startsWith( 'RCPT TO' ) ) { const a = /<(.*?)>/.exec( line )[ 1 ]; if ( a === refuse ) { send( '550 no such user' ); return; } m.to.push( a ); send( '250 ok' ); return; }
      if ( verb === 'DATA' ) { reading = []; send( '354 go' ); return; }
      if ( verb === 'QUIT' ) { send( '221 bye' ); socket.end(); return; }
      send( '250 ok' );
    } );
  } );
  server.on( 'tlsClientError', () => {} );
  return { port: await listen( server ), messages, close: () => new Promise( ( r ) => { for ( const s of sockets ) s.destroy(); server.close( () => r() ); } ) };
}
