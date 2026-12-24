// src/mail/imap.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 C1, C2, C3)
// ---------------------------------------------------------------------------
// Reading an IMAP mailbox. The mailbox is opened with EXAMINE, so nothing here
// can mark a message read, move it or delete it: the server refuses a change
// on a mailbox opened that way, whatever this code asks for. Moving held mail
// to Junk, for a user who asked for it, is imap-move.js, on a connection of its
// own (v13.83.0).
//
// The cursor is { folders: { <path>: { uidvalidity, uidnext } } }. A folder
// not seen before, or renumbered by its server, starts from the last few days,
// not from the beginning of the mailbox.
//
// imapflow (MIT) speaks the protocol. Nothing in this repository or its
// dependencies did, and it is by the author of nodemailer, already used here.
// ---------------------------------------------------------------------------

import { ImapFlow } from 'imapflow';
import { resolveAndValidateHost } from '../utils/safeFetch.js';
import { MailError, errorCode } from './errors.js';
import { HEADERS, MAX_PART_BYTES, normalise, sortParts } from './message.js';

/** The most messages read from one mailbox in one poll. The rest wait for the next, oldest first. */
export const MAX_PER_POLL = 100;
export const FIRST_POLL_DAYS = 3;
/** A poll stops taking new messages after this and keeps its place, so a slow server is read in pieces rather than never. */
export const READ_FOR_MS = 5 * 60_000;

/** Header lines to a map of lower-case name to values, in the order the message has them. */
export function parseHeaderLines( buffer ) {
  const map = new Map();
  const text = Buffer.isBuffer( buffer ) ? buffer.toString( 'utf8' ) : String( buffer ?? '' );
  for ( const line of text.replace( /\r?\n(?=[ \t])/g, ' ' ).split( /\r?\n/ ) ) {
    const m = /^([!-9;-~]+):[ \t]*(.*)$/.exec( line );
    if ( ! m ) continue;
    const k = m[ 1 ].toLowerCase();
    map.set( k, [ ...( map.get( k ) || [] ), m[ 2 ].trim() ] );
  }
  return map;
}

/** imapflow's structure as the nodes sortParts() reads. */
const node = ( s ) => ( s ? { id: s.part || '1', type: s.type, disposition: s.disposition, filename: s.dispositionParameters?.filename || s.parameters?.name || null, size: s.size, children: ( s.childNodes || [] ).map( node ) } : null );

async function readPart( client, uid, part ) {
  const { content } = await client.download( String( uid ), part.id, { uid: true, maxBytes: MAX_PART_BYTES } );
  if ( ! content ) return null;
  const chunks = [];
  for await ( const c of content ) chunks.push( c );
  // imapflow has removed the transfer encoding and converted a text part to UTF-8.
  return { type: String( part.type ).toLowerCase(), content: Buffer.concat( chunks ).toString( 'utf8' ) };
}

const isUsable = ( f ) => ! f.flags?.has?.( '\\Noselect' ) && ! f.flags?.has?.( '\\NonExistent' );
const isInbox = ( f ) => f.path.toUpperCase() === 'INBOX';
/** The provider's own junk folder: the one the server names for that use, or failing that one with a name mail programs give it. imapflow marks one folder at most. */
const isJunk = ( f ) => f.specialUse === '\\Junk';

/** v13.83.0: the paths of the inbox and of the junk folder, null where there is none. */
export function inboxAndJunk( list ) {
  const path = ( is ) => list.filter( isUsable ).find( is )?.path ?? null;
  return { inbox: path( isInbox ) ?? 'INBOX', junk: path( isJunk ) };
}

/**
 * v13.83.0: whether this server can move one message without touching another,
 * by what it says itself: MOVE, or UIDPLUS to remove one message by its number.
 */
export function canMoveOne( client ) {
  return client.capabilities.has( 'MOVE' ) || client.capabilities.has( 'UIDPLUS' );
}

/** The folders to read: the ones the user named, or the inbox and the provider's own junk folder. */
export function chooseFolders( list, named ) {
  const usable = list.filter( isUsable );
  const junk = isJunk;
  if ( named.length ) {
    const found = named.map( ( n ) => [ n, usable.find( ( f ) => f.path === n ) || usable.find( ( f ) => f.path.toLowerCase() === n.toLowerCase() ) ] );
    const missing = found.filter( ( [ , f ] ) => ! f ).map( ( [ n ] ) => n );
    return { folders: found.filter( ( [ , f ] ) => f ).map( ( [ , f ] ) => ( { path: f.path, junk: junk( f ) } ) ), missing };
  }
  return { folders: usable.filter( ( f ) => isInbox( f ) || junk( f ) ).map( ( f ) => ( { path: f.path, junk: junk( f ) } ) ), missing: [] };
}

/** LOGOUT where the server still answers, waiting at most three seconds; a connection that is gone is only closed. */
export async function signOut( client ) {
  if ( client.usable ) {
    let timer;
    const wait = new Promise( ( resolve ) => { timer = setTimeout( resolve, 3000 ); } );
    await Promise.race( [ client.logout().catch( () => {} ), wait ] );
    clearTimeout( timer );
  }
  client.close();
}

/**
 * A client for this mailbox, not yet connected. The address is resolved and
 * checked here; `connect` is a test's own server address, and port, in its place.
 */
export async function imapClient( account, secret, connect = null ) {
  const { address } = connect || await resolveAndValidateHost( account.host ).catch( ( err ) => { throw new MailError( errorCode( err ) ); } );
  const client = new ImapFlow( {
    host: address, port: connect?.port ?? account.port, secure: true, servername: account.host, auth: { user: account.username, pass: secret.password },
    logger: false, disableAutoIdle: true, connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 60_000,
    tls: { ...( connect?.tls || {} ), servername: account.host, minVersion: 'TLSv1.2' },
  } );
  // A connection that drops between commands emits an error; the command that needs it rejects as well.
  client.on( 'error', () => {} );
  return client;
}

/**
 * Read what is new, calling `onMessage` for each in order, and return the cursor to store.
 *
 * @param {object} account  from the gateway: host, port, username, rules, sync_cursor
 * @param {{ password: string }} secret
 * @param {{ onMessage: (m: object) => Promise<void>, wanted?: (address: string) => boolean, now?: number,
 *           connect?: { address: string, tls?: object }, max?: number }} opts
 *   wanted: the account's allow-list scope; a message it refuses is never downloaded.
 *   connect: a test's own server address. In use the address is resolved and checked.
 * @returns {Promise<{ cursor: object, read: number, skipped: number, more: boolean, junk: { folder: string, can_move: boolean } }>}
 *   junk: the junk folder found ('' for none), and whether this server can move one message to it (v13.83.0)
 */
export async function pollImap( account, secret, { onMessage, wanted = null, now = Date.now(), connect = null, max = MAX_PER_POLL, readForMs = READ_FOR_MS } ) {
  const stopAt = Date.now() + readForMs;
  const client = await imapClient( account, secret, connect );
  const cursor = { folders: { ...( account.sync_cursor?.folders || {} ) } };
  let read = 0;
  let skipped = 0;
  let more = false;
  try {
    await client.connect();
    const list = await client.list();
    const { folders, missing } = chooseFolders( list, account.rules?.scope?.folders || [] );
    const { junk } = inboxAndJunk( list );
    if ( ! folders.length || missing.length ) throw new MailError( 'folder_not_found', `Not on the server: ${ missing.join( ', ' ) || 'INBOX' }.` );
    for ( const f of folders ) {
      const box = await client.mailboxOpen( f.path, { readOnly: true } );
      const validity = String( box.uidValidity );
      const at = cursor.folders[ f.path ];
      const known = at && at.uidvalidity === validity && Number.isInteger( at.uidnext );
      let uids;
      if ( known ) uids = box.uidNext && box.uidNext <= at.uidnext ? [] : await client.search( { uid: `${ at.uidnext }:*` }, { uid: true } );
      else uids = box.exists ? await client.search( { since: new Date( now - FIRST_POLL_DAYS * 86_400_000 ) }, { uid: true } ) : [];
      if ( ! Array.isArray( uids ) ) throw new MailError( 'search_failed', 'The server refused the search.' );
      // The oldest first, so a backlog is worked through in order. "n:*" always answers with the last message, even one already read.
      uids = uids.filter( ( u ) => ! known || u >= at.uidnext ).sort( ( a, b ) => a - b );
      const left = Math.max( 0, max - read - skipped );
      const batch = known ? uids.slice( 0, left ) : uids.slice( -left || uids.length );
      if ( known ? batch.length < uids.length : left === 0 && uids.length > 0 ) more = true;
      if ( ! known && left === 0 ) continue; // Not started: the next poll takes its first look.
      for ( const uid of batch ) {
        if ( Date.now() > stopAt ) { more = true; break; }
        const m = await client.fetchOne( String( uid ), { uid: true, internalDate: true, bodyStructure: true, headers: [ ...HEADERS ] }, { uid: true } );
        if ( m ) {
          const headers = parseHeaderLines( m.headers );
          const raw = { id: `${ f.path }:${ validity }:${ uid }`, headers, received: m.internalDate ? new Date( m.internalDate ).toISOString() : null, labels: [ f.path, ...( f.junk ? [ '\\Junk' ] : [] ) ],
            providerSpam: f.junk ? `your mail provider put it in ${ f.path }` : null, parts: [], attachments: [], truncated: false };
          const from = normalise( raw ).from.address;
          if ( wanted && ! wanted( from ) ) skipped++;
          else {
            let message;
            try {
              const { text, attachments } = sortParts( node( m.bodyStructure ) );
              raw.attachments = attachments;
              for ( const part of text ) {
                const p = await readPart( client, uid, part );
                if ( p ) raw.parts.push( p );
                if ( part.size > MAX_PART_BYTES ) raw.truncated = true;
              }
              message = normalise( raw );
            } catch ( err ) {
              // One message this code cannot read must not stop the mailbox behind it: it is stored without its text, and says so.
              if ( ! client.usable ) throw err;
              message = { ...normalise( { ...raw, parts: [] } ), unreadable: true };
            }
            await onMessage( message );
            read++;
          }
        }
        cursor.folders[ f.path ] = { uidvalidity: validity, uidnext: uid + 1 };
      }
      if ( ! known && ! batch.length ) cursor.folders[ f.path ] = { uidvalidity: validity, uidnext: Number( box.uidNext ) || 1 };
      await client.mailboxClose();
    }
    return { cursor, read, skipped, more, junk: { folder: junk ?? '', can_move: junk !== null && canMoveOne( client ) } };
  } catch ( err ) {
    throw err instanceof MailError ? err : new MailError( errorCode( err ) );
  } finally {
    await signOut( client );
  }
}
