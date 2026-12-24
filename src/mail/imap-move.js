// src/mail/imap-move.js  (claude-connector v13.83.0)
// ---------------------------------------------------------------------------
// Moving one held message to the mailbox's own Junk folder over IMAP, and one
// the user released back to the inbox. This is the only file that opens an
// IMAP folder for writing; imap.js reads, and opens every folder with EXAMINE.
//
// What is moved is decided by the gateway: only for a user who turned it on,
// out of the sandbox, and never a sender on the allow list. What is checked
// here is that the message is still the one that was judged. An IMAP message
// is known by its folder, the folder's validity number and its own number, so
// all three have to match, and its Message-ID as well, because not every
// server keeps those numbers as it should.
//
// Nothing is deleted. A server with MOVE (RFC 6851) moves the message itself.
// On one without it, a move is a copy and then the removal of the original by
// its own number (UID EXPUNGE, RFC 4315), and the original is not touched
// until the server has said that the copy is made. A server with neither is
// left alone: there, removing one message removes every message the user has
// marked as deleted. For the same reason a folder opened here is never closed
// with CLOSE, which does that too: opening the next one, or signing out, leaves
// it without removing anything.
// ---------------------------------------------------------------------------

import { MailError, errorCode } from './errors.js';
import { canMoveOne, imapClient, inboxAndJunk, parseHeaderLines, signOut } from './imap.js';
import { normalise } from './message.js';

/** An id from pollImap: folder, validity, number. A folder's name may hold a colon. */
const ID_RE = /^([\s\S]+):(\d+):(\d+)$/;

/** One message to `to`, by the safest way the server has. @returns {Promise<{ ok: boolean, map?: object, last?: boolean }>} */
async function carry( client, uid, to ) {
  if ( client.capabilities.has( 'MOVE' ) ) {
    const map = await client.messageMove( uid, to, { uid: true } );
    return map ? { ok: true, map } : { ok: false };
  }
  const map = await client.messageCopy( uid, to, { uid: true } );
  if ( ! map ) return { ok: false };
  // The copy is made and the original could not be removed: another try would only make another copy.
  return await client.messageDelete( uid, { uid: true } ) ? { ok: true, map } : { ok: false, last: true };
}

/**
 * Make the moves the gateway asked for.
 *
 * @param {object} account  from the gateway: host, port, username
 * @param {{ password: string }} secret
 * @param {Array<{ message_id: number, provider_message_id: string, rfc_message_id: string|null, to: 'spam'|'inbox' }>} moves
 * @param {{ connect?: object, forMs?: number }} [opts]  connect: a test's own server, as for pollImap
 * @returns {Promise<Array<{ message_id: number, to: string, ok: boolean, moved?: boolean, provider_message_id?: string, last?: true }>>}
 *   One for each move that was tried; the others are given again next time.
 *   moved: false where the message is no longer in the folder it was judged in,
 *   or the user has marked it as deleted. provider_message_id: its new id.
 */
export async function moveImap( account, secret, moves, { connect = null, forMs = 2 * 60_000 } = {} ) {
  const stopAt = Date.now() + forMs;
  const client = await imapClient( account, secret, connect );
  const results = [];
  try {
    await client.connect();
    const { inbox, junk } = inboxAndJunk( await client.list() );
    if ( ! junk ) throw new MailError( 'folder_not_found' );
    // Asked again here, on this connection: the answer from the read is not what this one is served by.
    if ( ! canMoveOne( client ) ) throw new MailError( 'move_unsupported' );
    let open = null;
    for ( const { message_id, provider_message_id, rfc_message_id = null, to } of moves ) {
      if ( Date.now() > stopAt || ! client.usable ) break;
      const [ , path, validity, uid ] = ID_RE.exec( provider_message_id ) || [];
      if ( ! path || ! [ 'spam', 'inbox' ].includes( to ) ) continue;
      if ( open?.path !== path ) open = await client.mailboxOpen( path ).then( ( box ) => ( { path, box } ), () => ( { path, box: null } ) );
      if ( ! client.usable ) break;
      // A folder that has gone, was renumbered or is open to reading only: this message is not where it was, or cannot be moved.
      if ( ! open.box || open.box.readOnly || String( open.box.uidValidity ) !== validity ) { results.push( { message_id, to, ok: false } ); continue; }
      const m = await client.fetchOne( uid, { uid: true, flags: true, headers: [ 'message-id' ] }, { uid: true } );
      if ( ! client.usable ) break;
      if ( ! m || m.flags?.has( '\\Deleted' ) ) { results.push( { message_id, to, ok: true, moved: false } ); continue; }
      if ( normalise( { headers: parseHeaderLines( m.headers ), parts: [] } ).messageId !== rfc_message_id ) { results.push( { message_id, to, ok: false } ); continue; }
      // To Junk, or out of it. One that is already on the right side stays in the folder it is in.
      if ( ( path === junk ) === ( to === 'spam' ) ) { results.push( { message_id, to, ok: true, moved: true, provider_message_id } ); continue; }
      const there = to === 'spam' ? junk : inbox;
      const { ok, map, last } = await carry( client, uid, there );
      if ( ok ) {
        const at = map.uidMap?.get( Number( uid ) );
        // A server need not say what number the message was given. The next read finds it in that case, by what it is.
        results.push( { message_id, to, ok: true, moved: true, ...( at && map.uidValidity ? { provider_message_id: `${ there }:${ map.uidValidity }:${ at }` } : {} ) } );
      } else if ( last ) results.push( { message_id, to, ok: false, last: true } );
      else if ( ! client.usable ) break; // The connection went, not the message: whether it was moved is seen next time.
      else results.push( { message_id, to, ok: false } );
    }
    return results;
  } catch ( err ) {
    // What was done before the connection went is still told.
    if ( results.length ) return results;
    throw err instanceof MailError ? err : new MailError( errorCode( err ) );
  } finally {
    await signOut( client );
  }
}
