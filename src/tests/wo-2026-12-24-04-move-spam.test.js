/**
 * src/tests/wo-2026-12-24-04-move-spam.test.js   (claude-connector v13.79.0)
 *
 * Moving held mail between the inbox and Gmail's Spam folder, against a
 * stand-in for Google that keeps each message's labels. No real mailbox.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { encryptSecret } from '../utils/secretBox.js';
import { moveGmail } from '../mail/gmail.js';
import { pollAccount } from '../mail/poller.js';

const KEY = 'ab'.repeat( 32 );
const SECRET = { client_id: 'c', client_secret: 's', refresh_token: 'r' };
const saved = process.env.MAIL_CREDENTIAL_KEY;
before( () => { process.env.MAIL_CREDENTIAL_KEY = KEY; } );
after( () => { if ( saved === undefined ) delete process.env.MAIL_CREDENTIAL_KEY; else process.env.MAIL_CREDENTIAL_KEY = saved; } );

function google( box, { modify = null, token = { access_token: 'at' } } = {} ) {
  const calls = [];
  return { calls, fetchImpl: async ( url, o = {} ) => {
    const u = new URL( url );
    if ( u.host === 'oauth2.googleapis.com' ) return Response.json( token, { status: token.error ? 400 : 200 } );
    const [ , id, act ] = /\/messages\/([^/]+)(\/modify)?$/.exec( decodeURIComponent( u.pathname ) ) || [];
    calls.push( `${ o.method || 'GET' } ${ id }${ act || '' }` );
    if ( ! box[ id ] ) return Response.json( {}, { status: 404 } );
    if ( act ) {
      const bad = modify && modify( id );
      if ( bad ) return bad;
      const b = JSON.parse( o.body );
      box[ id ] = [ ...box[ id ].filter( ( l ) => ! b.removeLabelIds.includes( l ) ), ...b.addLabelIds ];
    }
    return Response.json( { id, labelIds: box[ id ] } );
  } };
}
const mv = ( ...list ) => list.map( ( [ provider_message_id, to ], i ) => ( { message_id: i + 1, provider_message_id, to } ) );

test( 'a message goes to Spam and comes back with its other labels as they were', async () => {
  const box = { a: [ 'UNREAD', 'INBOX', 'Label_7' ] };
  const g = google( box );
  assert.deepEqual( await moveGmail( SECRET, mv( [ 'a', 'spam' ] ), g ), [ { message_id: 1, to: 'spam', ok: true, moved: true } ] );
  assert.deepEqual( box.a, [ 'UNREAD', 'Label_7', 'SPAM' ] );
  await moveGmail( SECRET, mv( [ 'a', 'inbox' ] ), g );
  assert.deepEqual( box.a, [ 'UNREAD', 'Label_7', 'INBOX' ] );
} );

test( 'one the user deleted is left alone, one already there is not touched, and a move that is not one of the two is not made', async () => {
  const box = { bin: [ 'TRASH' ], there: [ 'SPAM' ], home: [ 'INBOX' ], x: [ 'INBOX' ] };
  const g = google( box );
  const r = await moveGmail( SECRET, mv( [ 'bin', 'spam' ], [ 'gone', 'spam' ], [ 'there', 'spam' ], [ 'home', 'inbox' ], [ 'x', 'trash' ], [ 'x', 'constructor' ], [ '', 'spam' ] ), g );
  assert.deepEqual( r.map( ( x ) => [ x.message_id, x.ok, x.moved ] ), [ [ 1, true, false ], [ 2, true, false ], [ 3, true, true ], [ 4, true, true ] ] );
  assert.ok( ! g.calls.some( ( c ) => c.startsWith( 'POST' ) ), 'nothing was changed' );
  assert.deepEqual( box.bin, [ 'TRASH' ] );
} );

test( 'a refusal of one message is counted and the rest go on; a limit or a lost connection ends the round and counts against nothing', async () => {
  const run = async ( answer ) => { const g = google( { a: [ 'INBOX' ], b: [ 'INBOX' ], c: [ 'INBOX' ] }, { modify: ( id ) => ( id === 'b' ? answer() : null ) } ); return ( await moveGmail( SECRET, mv( [ 'a', 'spam' ], [ 'b', 'spam' ], [ 'c', 'spam' ] ), g ) ).map( ( x ) => x.ok ); };
  assert.deepEqual( await run( () => Response.json( {}, { status: 400 } ) ), [ true, false, true ] );
  assert.deepEqual( await run( () => Response.json( {}, { status: 403 } ) ), [ true, false, true ] );
  assert.deepEqual( await run( () => Response.json( {}, { status: 429 } ) ), [ true ] );
  assert.deepEqual( await run( () => { throw new Error( 'reset' ); } ), [ true ] );
  assert.deepEqual( await moveGmail( SECRET, mv( [ 'a', 'spam' ] ), { ...google( { a: [ 'INBOX' ] } ), forMs: -1 } ), [] );
} );

test( 'the poll job moves after a read that worked, only where it is allowed, and a failed move is not a failed mailbox', async () => {
  const row = ( over ) => ( { id: 4, user_id: 7, provider: 'gmail', username: 'me@gmail.com', host: null, port: null, smtp_host: null, smtp_port: null, rules: {}, contacts: [], can_move: true,
    credential_ref: encryptSecret( JSON.stringify( { v: 1, user_id: 7, provider: 'gmail', username: 'me@gmail.com', host: null, port: null, smtp_host: null, smtp_port: null, secret: SECRET } ), Buffer.from( KEY, 'hex' ) ), ...over } );
  const run = async ( { account = {}, read = async () => ( { cursor: {}, read: 0, skipped: 0, more: false } ), g = google( { a: [ 'INBOX' ] } ), due = mv( [ 'a', 'spam' ] ) } = {} ) => {
    const said = [];
    const call = async ( p, b ) => { said.push( [ p.replace( '/accounts/4/', '' ), b.results || b.ok ] ); return p.endsWith( '/moves/due' ) ? { moves: due } : { ok: true }; };
    const r = await pollAccount( row( account ), { call, readers: { gmail: read }, readerOpts: { fetchImpl: g.fetchImpl } } );
    return { ok: r.ok, said, calls: g.calls };
  };
  const good = await run();
  assert.deepEqual( good.said, [ [ 'poll-result', true ], [ 'moves/due', undefined ], [ 'moves/result', [ { message_id: 1, to: 'spam', ok: true, moved: true } ] ] ] );
  assert.deepEqual( ( await run( { account: { can_move: false } } ) ).said, [ [ 'poll-result', true ] ] );
  assert.deepEqual( ( await run( { account: { can_move: undefined } } ) ).said, [ [ 'poll-result', true ] ], 'an older gateway' );
  assert.deepEqual( ( await run( { due: [] } ) ).calls, [] );
  assert.deepEqual( ( await run( { read: async () => { throw new Error( 'x' ); } } ) ).said, [ [ 'poll-result', false ] ] );
  const revoked = await run( { g: google( {}, { token: { error: 'invalid_grant' } } ) } );
  assert.deepEqual( [ revoked.ok, revoked.said.map( ( x ) => x[ 0 ] ) ], [ true, [ 'poll-result', 'moves/due' ] ] );
} );
