/**
 * src/tests/wo-2026-12-24-06-imap-junk.test.js   (claude-connector v13.83.0)
 *
 * Moving held mail to the Junk folder of a mailbox read over IMAP, and back.
 * The real modules and imapflow run against an IMAP server on this machine
 * over TLS (fixtures/fake-mail-servers.js), which keeps every command it was
 * sent and refuses a change in a folder opened for reading. No real mailbox.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { fakeImap, makeCertificate } from './fixtures/fake-mail-servers.js';
import { encryptSecret } from '../utils/secretBox.js';
import { chooseFolders, inboxAndJunk, pollImap } from '../mail/imap.js';
import { moveImap } from '../mail/imap-move.js';
import { pollAccount } from '../mail/poller.js';

const KEY = 'ab'.repeat( 32 );
const SECRET = { password: 'app pass word' };
const NOW = Date.parse( '2026-12-23T00:00:00Z' );
const MOVE = 'SPECIAL-USE UIDPLUS MOVE';
const COPY = 'SPECIAL-USE UIDPLUS';
const saved = process.env.MAIL_CREDENTIAL_KEY;
let tls = null;
let noTls = false;

before( () => {
  process.env.MAIL_CREDENTIAL_KEY = KEY;
  tls = makeCertificate();
  if ( ! tls ) { noTls = 'openssl is not on this machine, so no TLS server can be made'; console.log( `# SKIPPING the IMAP move tests: ${ noTls }` ); }
} );
after( () => { if ( saved === undefined ) delete process.env.MAIL_CREDENTIAL_KEY; else process.env.MAIL_CREDENTIAL_KEY = saved; } );
const imap = ( name, fn ) => test( name, async ( t ) => ( noTls ? t.skip( noTls ) : fn( t ) ) );

const mail = ( uid, over = {} ) => ( { uid, date: '2026-12-22', structure: '("text" "plain" ("charset" "utf-8") NIL NIL "7bit" 5 1 NIL NIL NIL NIL)', flags: [],
  headers: `From: "Jane" <jane@x.example>\r\nSubject: Message ${ uid }\r\nMessage-ID: <m${ uid }@x.example>`, parts: { 1: { mime: 'Content-Type: text/plain; charset=utf-8', body: 'Hello' } }, ...over } );
/** INBOX has 5, 6 and 7; Junk has 2. */
const box = ( over = {}, inbox = {}, junk = {} ) => ( { password: SECRET.password, capability: MOVE, ...over,
  folders: { INBOX: { uidvalidity: 7, messages: [ mail( 5 ), mail( 6 ), mail( 7 ) ], ...inbox }, Junk: { flags: '\\Junk', uidvalidity: 9, messages: [ mail( 2 ) ], ...junk }, ...over.folders } } );
const mv = ( ...list ) => list.map( ( [ provider_message_id, to = 'spam', rfc = `<m${ provider_message_id.split( ':' ).pop() }@x.example>` ], i ) => ( { message_id: i + 1, provider_message_id, rfc_message_id: rfc, to } ) );
const uids = ( b, f ) => b.folders[ f ].messages.map( ( m ) => m.uid );
const names = ( b, f ) => b.folders[ f ].messages.map( ( m ) => /Message (\d+)/.exec( m.headers )[ 1 ] );
/** What the server was told to change. */
const changes = ( server ) => server.commands.filter( ( c ) => /^(?:UID (?:MOVE|COPY|STORE|EXPUNGE)|EXPUNGE|APPEND|CREATE|DELETE|RENAME)/i.test( c ) );

async function withServer( b, fn ) {
  const server = await fakeImap( tls, b );
  const account = { host: 'mail.test', port: server.port, username: 'me@mail.test', rules: {}, sync_cursor: {} };
  const connect = { address: '127.0.0.1', tls: { ca: tls.cert } };
  const move = ( moves, opts = {} ) => moveImap( account, SECRET, moves, { connect, ...opts } );
  const read = async ( cursor = {}, over = {} ) => { const got = []; const r = await pollImap( { ...account, sync_cursor: cursor, ...over }, SECRET, { onMessage: async ( m ) => { got.push( m ); }, now: NOW, connect } ); return { ...r, got }; };
  try { return await fn( { server, move, read, account, connect } ); } finally { await server.close(); }
}

imap( 'a message goes to Junk and comes back; each time it is told by the id the next read knows it by', async () => {
  const b = box();
  await withServer( b, async ( { server, move, read } ) => {
    const { cursor } = await read();
    const [ there ] = await move( mv( [ 'INBOX:7:6' ] ) );
    assert.deepEqual( there, { message_id: 1, to: 'spam', ok: true, moved: true, provider_message_id: 'Junk:9:3' } );
    assert.deepEqual( [ uids( b, 'INBOX' ), names( b, 'Junk' ) ], [ [ 5, 7 ], [ '2', '6' ] ] );
    const next = await read( cursor );
    assert.deepEqual( next.got.map( ( m ) => [ m.id, m.labels, m.messageId ] ), [ [ 'Junk:9:3', [ 'Junk', '\\Junk' ], '<m6@x.example>' ] ] );
    const [ back ] = await move( mv( [ 'Junk:9:3', 'inbox', '<m6@x.example>' ] ) );
    assert.deepEqual( [ back.ok, back.moved, back.provider_message_id, names( b, 'INBOX' ), names( b, 'Junk' ) ], [ true, true, 'INBOX:7:8', [ '5', '7', '6' ], [ '2' ] ] );
    assert.deepEqual( ( await read( next.cursor ) ).got.map( ( m ) => m.id ), [ 'INBOX:7:8' ] );
    assert.deepEqual( changes( server ), [ 'UID MOVE 6 Junk', 'UID MOVE 3 INBOX' ] );
  } );
} );

imap( 'without MOVE it is copied first, then the original alone is removed; mail the user marked as deleted is not touched', async () => {
  const b = box( { capability: COPY }, { messages: [ mail( 5, { flags: [ '\\Deleted' ] } ), mail( 6 ), mail( 7 ) ] } );
  await withServer( b, async ( { server, move } ) => {
    assert.deepEqual( await move( mv( [ 'INBOX:7:6' ] ) ), [ { message_id: 1, to: 'spam', ok: true, moved: true, provider_message_id: 'Junk:9:3' } ] );
    assert.deepEqual( [ uids( b, 'INBOX' ), names( b, 'Junk' ) ], [ [ 5, 7 ], [ '2', '6' ] ] );
    assert.deepEqual( changes( server ).map( ( c ) => c.split( ' ' ).slice( 0, 3 ).join( ' ' ) ), [ 'UID COPY 6', 'UID STORE 6', 'UID EXPUNGE 6' ], 'never a plain EXPUNGE, which takes every message marked as deleted' );
  } );
} );

imap( 'mail its owner marked as deleted is still there after moves in more than one folder', async () => {
  for ( const capability of [ MOVE, COPY ] ) {
    const b = box( { capability }, { messages: [ mail( 5, { flags: [ '\\Deleted' ] } ), mail( 6 ) ] }, { messages: [ mail( 2, { flags: [ '\\Deleted' ] } ), mail( 3 ) ] } );
    await withServer( b, async ( { server, move } ) => {
      assert.deepEqual( ( await move( mv( [ 'INBOX:7:6' ], [ 'Junk:9:3', 'inbox' ], [ 'INBOX:7:5' ] ) ) ).map( ( r ) => [ r.ok, r.moved ] ), [ [ true, true ], [ true, true ], [ true, false ] ] );
      assert.deepEqual( [ names( b, 'INBOX' ), names( b, 'Junk' ) ], [ [ '5', '3' ], [ '2', '6' ] ], capability );
      assert.ok( ! server.commands.some( ( c ) => /^CLOSE/.test( c ) ), 'CLOSE removes what is marked as deleted' );
    } );
  }
} );

imap( 'a server that can do neither is found out by the read and changed by nothing', async () => {
  const b = box( { capability: 'SPECIAL-USE' } );
  await withServer( b, async ( { server, move, read } ) => {
    assert.deepEqual( ( await read() ).junk, { folder: 'Junk', can_move: false } );
    await assert.rejects( move( mv( [ 'INBOX:7:6' ] ) ), { code: 'move_unsupported' } );
    assert.deepEqual( [ changes( server ), uids( b, 'INBOX' ) ], [ [], [ 5, 6, 7 ] ] );
  } );
} );

imap( 'which folder is Junk: the one the server names for it, or one with a name mail programs use; and none is none', async () => {
  const say = ( b, over ) => withServer( b, async ( { read } ) => ( await read( {}, over ) ).junk );
  const plain = { uidvalidity: 9, messages: [] };
  assert.deepEqual( await say( box( { folders: { Junk: plain, Bulk: { ...plain, flags: '\\Junk' } } } ) ), { folder: 'Bulk', can_move: true } );
  assert.deepEqual( await say( box( { folders: { Junk: plain } } ) ), { folder: 'Junk', can_move: true }, 'by name, where the server says nothing' );
  assert.deepEqual( await say( { password: SECRET.password, capability: MOVE, folders: { INBOX: { uidvalidity: 7, messages: [] }, 'INBOX/spam': plain, Work: plain } }, { rules: { scope: { folders: [ 'Work' ] } } } ), { folder: 'INBOX/spam', can_move: true }, 'also when it is not one of the folders to read' );
  assert.deepEqual( await say( { password: SECRET.password, capability: MOVE, folders: { INBOX: { uidvalidity: 7, messages: [] }, Work: plain } } ), { folder: '', can_move: false } );
  await withServer( { password: SECRET.password, capability: MOVE, folders: { INBOX: { uidvalidity: 7, messages: [ mail( 6 ) ] } } }, async ( { server, move } ) => {
    await assert.rejects( move( mv( [ 'INBOX:7:6' ] ) ), { code: 'folder_not_found' } );
    assert.deepEqual( changes( server ), [], 'and none is made' );
  } );
  const list = [ { path: 'Inbox', flags: new Set() }, { path: 'Spam', specialUse: '\\Junk', flags: new Set( [ '\\Noselect' ] ) } ];
  assert.deepEqual( [ inboxAndJunk( list ), chooseFolders( list, [] ).folders ], [ { inbox: 'Inbox', junk: null }, [ { path: 'Inbox', junk: false } ] ], 'a folder that cannot be opened is not one' );
} );

imap( 'only the message that was judged is moved: not another under its number, one deleted, or one that is not where it was', async () => {
  const b = box( { folders: { Closed: { uidvalidity: 4, readOnly: true, messages: [ mail( 6 ) ] } } }, { messages: [ mail( 5, { flags: [ '\\Deleted' ] } ), mail( 6 ), mail( 7 ) ] } );
  await withServer( b, async ( { server, move } ) => {
    const r = await move( mv( [ 'INBOX:7:5' ], [ 'INBOX:7:99' ], [ 'INBOX:8:6' ], [ 'INBOX:7:6', 'spam', '<other@x.example>' ], [ 'INBOX:7:6', 'spam', null ], [ 'Gone:1:6' ], [ 'Closed:4:6' ], [ 'INBOX:7:6', 'trash' ], [ 'nonsense' ], [ 'Junk:9:2' ], [ 'INBOX:7:7', 'inbox' ] ) );
    assert.deepEqual( r.map( ( x ) => [ x.message_id, x.ok, x.moved ?? null, x.provider_message_id ?? null ] ), [
      [ 1, true, false, null ], [ 2, true, false, null ], [ 3, false, null, null ], [ 4, false, null, null ], [ 5, false, null, null ], [ 6, false, null, null ], [ 7, false, null, null ],
      [ 10, true, true, 'Junk:9:2' ], [ 11, true, true, 'INBOX:7:7' ] ] );
    assert.deepEqual( [ changes( server ), uids( b, 'INBOX' ), uids( b, 'Junk' ) ], [ [], [ 5, 6, 7 ], [ 2 ] ] );
  } );
} );

imap( 'a message that never had a Message-ID is moved by its folder and number alone', async () => {
  const b = box( {}, { messages: [ mail( 6, { headers: 'From: "Jane" <jane@x.example>\r\nSubject: Message 6' } ) ] } );
  await withServer( b, async ( { move, read } ) => {
    assert.equal( ( await read() ).got.find( ( m ) => m.id === 'INBOX:7:6' ).messageId, null );
    assert.equal( ( await move( mv( [ 'INBOX:7:6', 'spam', null ] ) ) )[ 0 ].provider_message_id, 'Junk:9:3' );
  } );
} );

imap( 'a refusal of one message is counted; a copy whose original stays is not tried again; a lost connection counts against nothing', async () => {
  const run = ( b, moves = mv( [ 'INBOX:7:5' ], [ 'INBOX:7:6' ] ), opts ) => withServer( b, async ( { move } ) => ( await move( moves, opts ) ).map( ( { message_id, ok, last } ) => [ message_id, ok, last ?? false ] ) );
  assert.deepEqual( await run( box( { refuse: [ 'UID MOVE' ] } ) ), [ [ 1, false, false ], [ 2, false, false ] ] );
  const kept = box( { capability: COPY, refuse: [ 'UID COPY' ] } );
  assert.deepEqual( await run( kept ), [ [ 1, false, false ], [ 2, false, false ] ] );
  assert.deepEqual( uids( kept, 'INBOX' ), [ 5, 6, 7 ], 'no copy was made, so nothing is removed' );
  for ( const what of [ 'UID STORE', 'UID EXPUNGE' ] ) assert.deepEqual( await run( box( { capability: COPY, refuse: [ what ] } ), mv( [ 'INBOX:7:6' ] ) ), [ [ 1, false, true ] ], what );
  const lost = box( { dropAfter: 'UID MOVE' } );
  assert.deepEqual( await run( lost ), [] );
  assert.deepEqual( names( lost, 'Junk' ), [ '2', '5' ], 'it was moved, and nobody was told' );
  assert.deepEqual( await run( lost, mv( [ 'INBOX:7:5' ] ) ), [ [ 1, true, false ] ], 'the next round finds it gone' );
  assert.deepEqual( await run( box(), undefined, { forMs: -1 } ), [] );
} );

imap( 'a server that does not say what number it gave a moved message: moved, without a new id', async () => {
  await withServer( box( { noCopyUid: true } ), async ( { move } ) => assert.deepEqual( await move( mv( [ 'INBOX:7:6' ] ) ), [ { message_id: 1, to: 'spam', ok: true, moved: true } ] ) );
} );

imap( 'the poll job reports what it found, moves after a read that worked, and a failed move is not a failed mailbox', async () => {
  const run = ( b, { due = mv( [ 'INBOX:7:6' ] ), over = {} } = {} ) => withServer( b, async ( { server, account, connect } ) => {
    const a = { id: 4, user_id: 7, provider: 'imap', smtp_host: null, smtp_port: null, contacts: [], can_move: false, ...account, ...over };
    const { user_id, provider, username, host, port, smtp_host, smtp_port } = a;
    a.credential_ref = encryptSecret( JSON.stringify( { v: 1, user_id, provider, username, host, port, smtp_host, smtp_port, secret: SECRET } ), Buffer.from( KEY, 'hex' ) );
    const said = [];
    const call = async ( p, body ) => {
      const what = p.replace( '/accounts/4/', '' );
      if ( what === 'context' ) return { seen: [], corresponded: [] };
      if ( what === 'ingest' ) return { stored: true };
      said.push( [ what, body.results || body.junk || body.ok ] );
      return what === 'moves/due' ? { moves: due } : { ok: true };
    };
    const r = await pollAccount( a, { call, readerOpts: { connect, now: NOW } } );
    return { ok: r.ok, said, changed: changes( server ), opened: server.commands.filter( ( c ) => /^(?:SELECT|EXAMINE)/.test( c ) ) };
  } );
  const good = await run( box() );
  assert.deepEqual( good.said, [ [ 'poll-result', { folder: 'Junk', can_move: true } ], [ 'moves/due', undefined ], [ 'moves/result', [ { message_id: 1, to: 'spam', ok: true, moved: true, provider_message_id: 'Junk:9:3' } ] ] ] );
  assert.deepEqual( [ good.ok, good.opened ], [ true, [ 'EXAMINE INBOX', 'EXAMINE Junk', 'SELECT INBOX' ] ], 'read first and for reading only, then opened to move' );
  const idle = await run( box(), { due: [] } );
  assert.deepEqual( [ idle.changed, idle.opened ], [ [], [ 'EXAMINE INBOX', 'EXAMINE Junk' ] ], 'nothing to move: never opened for writing' );
  const unable = await run( box( { capability: 'SPECIAL-USE' } ), { over: { can_move: true } } );
  assert.deepEqual( [ unable.ok, unable.said ], [ true, [ [ 'poll-result', { folder: 'Junk', can_move: false } ] ] ], 'what was found now, not what was known before' );
  const failed = await run( box( { dropAfter: 'UID MOVE' } ) );
  assert.deepEqual( [ failed.ok, failed.said.map( ( x ) => x[ 0 ] ) ], [ true, [ 'poll-result', 'moves/due' ] ] );
} );
