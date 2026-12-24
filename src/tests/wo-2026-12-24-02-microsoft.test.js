/**
 * src/tests/wo-2026-12-24-02-microsoft.test.js   (claude-connector v13.78.0)
 *
 * Outlook.com and Microsoft 365 mailboxes. The real modules run against a
 * stand-in for Microsoft that answers as Microsoft's documentation describes
 * and keeps what it was asked. No real Microsoft account is read here.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { encryptSecret, decryptSecret } from '../utils/secretBox.js';
import { readAuth, MICROSOFT_AUTHSERV } from '../mail/authResults.js';
import { openClient, openCredential, resealCredential } from '../mail/credentials.js';
import { dispatchSend } from '../mail/dispatch.js';
import { fromGraph, pollMicrosoft, sendMicrosoft } from '../mail/microsoft.js';
import { pollAccount, trustedAuthserv } from '../mail/poller.js';

const KEY = 'cd'.repeat( 32 );
const NOW = Date.parse( '2026-12-24T00:00:00Z' );
const CLIENT = { client_id: 'app', client_secret: 'sec', tenant: 'common' };
const SECRET = { refresh_token: 'old' };
const G = 'https://graph.microsoft.com/v1.0';
const saved = process.env.MAIL_CREDENTIAL_KEY;
before( () => { process.env.MAIL_CREDENTIAL_KEY = KEY; } );
after( () => { if ( saved === undefined ) delete process.env.MAIL_CREDENTIAL_KEY; else process.env.MAIL_CREDENTIAL_KEY = saved; } );

const seal = ( o, key = KEY ) => encryptSecret( JSON.stringify( o ), Buffer.from( key, 'hex' ) );
const row = ( over = {} ) => ( { id: 1, user_id: 7, provider: 'microsoft', username: 'me@outlook.test', host: null, port: null, smtp_host: null, smtp_port: null, rules: { scope: { folders: [], allowlist_only: false } }, contacts: [], sync_cursor: null,
  credential_ref: seal( { v: 1, user_id: 7, provider: 'microsoft', username: 'me@outlook.test', host: null, port: null, smtp_host: null, smtp_port: null, secret: SECRET } ), client_ref: seal( { v: 1, kind: 'client', ...CLIENT } ), ...over } );
const msg = ( id, over = {} ) => ( { id, conversationId: `c${ id }`, receivedDateTime: '2026-12-23T22:00:00Z', isDraft: false, hasAttachments: false, body: { contentType: 'html', content: `<p>Hi ${ id }</p>` },
  internetMessageHeaders: [ { name: 'From', value: `Jane <${ id }@x.example>` }, { name: 'Subject', value: `S ${ id }` }, { name: 'Message-ID', value: `<${ id }@x>` } ], ...over } );

/** Microsoft. `lists` answers by path and query; `messages` by id. */
function fake( { messages = {}, lists = {}, token = { status: 200, body: { access_token: 'at', refresh_token: 'new' } }, send = () => new Response( null, { status: 202 } ) } = {} ) {
  const calls = [];
  const fetchImpl = async ( url, o = {} ) => {
    const u = new URL( url );
    calls.push( { method: o.method || 'GET', at: `${ u.host }${ u.pathname }`, q: Object.fromEntries( u.searchParams ), headers: o.headers, body: o.body } );
    if ( u.host === 'login.microsoftonline.com' ) return Response.json( token.body, { status: token.status } );
    const p = decodeURIComponent( u.pathname.replace( '/v1.0', '' ) );
    if ( p === '/me/sendMail' ) return send( o );
    const files = /^\/me\/messages\/(\w+)\/attachments$/.exec( p );
    if ( files ) return Response.json( { value: messages[ files[ 1 ] ].files } );
    const one = /^\/me\/messages\/(\w+)$/.exec( p );
    if ( one ) return messages[ one[ 1 ] ] ? Response.json( messages[ one[ 1 ] ] ) : Response.json( { error: { code: 'ErrorItemNotFound' } }, { status: 404 } );
    const at = lists[ p + ( u.searchParams.get( '$deltatoken' ) || u.searchParams.get( '$skiptoken' ) ? `#${ u.searchParams.get( '$deltatoken' ) || u.searchParams.get( '$skiptoken' ) }` : '' ) ];
    if ( at === undefined ) return Response.json( { error: { code: 'ErrorItemNotFound' } }, { status: 404 } );
    return at instanceof Response ? at.clone() : Response.json( at );
  };
  return { fetchImpl, calls };
}
const delta = ( folder, t ) => `${ G }/me/mailFolders/${ folder }/messages/delta?$deltatoken=${ t }`;
const next = ( folder, t ) => `${ G }/me/mailFolders/${ folder }/messages/delta?$skiptoken=${ t }`;
const page = ( ids, link, kind = 'deltaLink' ) => ( { value: ids.map( ( id ) => ( typeof id === 'string' ? { id } : id ) ), [ `@odata.${ kind }` ]: link } );
const inbox = '/me/mailFolders/inbox/messages/delta';
const junk = '/me/mailFolders/junkemail/messages/delta';
async function run( ms, over = {}, opts = {} ) {
  const got = [];
  const renewed = [];
  const r = await pollMicrosoft( row( over ), SECRET, { onMessage: async ( m ) => { got.push( m ); }, client: CLIENT, onRenewed: ( t ) => renewed.push( t ), now: NOW, fetchImpl: ms.fetchImpl, ...opts } );
  return { ...r, got, renewed };
}

test( 'a first read takes Inbox and Junk Email from the last days; the next asks only for what is new', async () => {
  const ms = fake( { messages: { a: msg( 'a' ), b: msg( 'b' ), d: msg( 'd', { isDraft: true } ), n: msg( 'n' ) },
    lists: { [ inbox ]: page( [ 'a' ], next( 'inbox', 'p2' ), 'nextLink' ), [ `${ inbox }#p2` ]: page( [ 'd', 'gone', { id: 'x', '@removed': { reason: 'deleted' } } ], delta( 'inbox', 't1' ) ), [ junk ]: page( [ 'b' ], delta( 'junkemail', 'j1' ) ),
      [ `${ inbox }#t1` ]: page( [ 'n' ], delta( 'inbox', 't2' ) ), [ `${ junk }#j1` ]: page( [], delta( 'junkemail', 'j2' ) ) } } );
  const first = await run( ms );
  assert.deepEqual( first.got.map( ( m ) => [ m.id, m.from.address, m.text, m.providerSpam ] ), [ [ 'a', 'a@x.example', 'Hi a', null ], [ 'b', 'b@x.example', 'Hi b', 'Outlook put it in Junk Email' ] ] );
  assert.deepEqual( [ first.read, first.skipped, first.more ], [ 2, 2, false ], 'a draft and one that has gone are passed over; a removal is not a message' );
  assert.deepEqual( first.cursor, { folders: { inbox: delta( 'inbox', 't1' ), junkemail: delta( 'junkemail', 'j1' ) }, pending: [] } );
  assert.deepEqual( first.renewed, [ 'new' ] );
  const start = ms.calls.find( ( c ) => c.at.endsWith( '/inbox/messages/delta' ) );
  assert.deepEqual( start.q, { changeType: 'created', $select: 'id', $filter: 'receivedDateTime ge 2026-12-21T00:00:00.000Z' } );
  assert.match( start.headers.Prefer, /IdType="ImmutableId"/ );
  assert.equal( new URLSearchParams( ms.calls[ 0 ].body ).get( 'scope' ), 'https://graph.microsoft.com/Mail.Read offline_access', 'this token cannot send' );
  const second = await run( ms, { sync_cursor: first.cursor } );
  assert.deepEqual( [ second.got.map( ( m ) => m.id ), second.cursor.folders.inbox ], [ [ 'n' ], delta( 'inbox', 't2' ) ] );
  for ( const c of ms.calls ) assert.match( `${ c.method } ${ c.at }`, /^(?:POST login\.microsoftonline\.com\/common\/oauth2\/v2\.0\/token|GET graph\.microsoft\.com\/v1\.0\/me\/(?:mailFolders\/\w+\/messages\/delta|messages\/\w+))$/ );
} );

test( 'a position Microsoft has let go of, or one that is not Microsoft\'s, starts that folder again and no other', async () => {
  const base = { [ inbox ]: page( [ 'a' ], delta( 'inbox', 't9' ) ), [ `${ junk }#j1` ]: page( [], delta( 'junkemail', 'j2' ) ) };
  for ( const [ was, gone ] of [ [ delta( 'inbox', 'old' ), new Response( '{"error":{"code":"syncStateNotFound"}}', { status: 410 } ) ], [ delta( 'inbox', 'old' ), undefined ], [ delta( 'inbox', 'old' ), new Response( '{"error":{"code":"SyncStateInvalid"}}', { status: 400 } ) ],
    [ 'https://evil.test/v1.0/me', undefined ], [ 'https://graph.microsoft.com.evil.test/v1.0/me', undefined ], [ 'https://graph.microsoft.com/beta/me', undefined ], [ 'not an address', undefined ] ] ) {
    const ms = fake( { messages: { a: msg( 'a' ) }, lists: { ...base, ...( gone ? { [ `${ inbox }#old` ]: gone } : {} ) } } );
    const r = await run( ms, { sync_cursor: { folders: { inbox: was, junkemail: delta( 'junkemail', 'j1' ) }, pending: [] } } );
    assert.deepEqual( [ r.got.length, r.cursor.folders ], [ 1, { inbox: delta( 'inbox', 't9' ), junkemail: delta( 'junkemail', 'j2' ) } ], was );
    assert.ok( ms.calls.every( ( c ) => /^(?:login\.microsoftonline\.com|graph\.microsoft\.com\/v1\.0)\//.test( c.at ) ), was );
  }
  // Refused twice is refused: no loop.
  const twice = fake( { lists: { [ inbox ]: new Response( '{}', { status: 410 } ) } } );
  await assert.rejects( run( twice, { sync_cursor: { folders: { inbox: delta( 'inbox', 'x' ) } } } ), { code: 'position_gone' } );
  assert.equal( twice.calls.length, 3 );
} );

test( 'what does not fit in one read waits: messages past the limit, and pages past the limit', async () => {
  const messages = Object.fromEntries( [ 'a', 'b', 'c' ].map( ( i ) => [ i, msg( i ) ] ) );
  const ms = fake( { messages, lists: { [ inbox ]: page( [ 'a' ], delta( 'inbox', 't1' ) ), [ junk ]: page( [ 'b', 'c' ], delta( 'junkemail', 'j1' ) ), [ `${ inbox }#t1` ]: page( [ 'c' ], delta( 'inbox', 't2' ) ), [ `${ junk }#j1` ]: page( [], delta( 'junkemail', 'j2' ) ) } } );
  const r = await run( ms, {}, { max: 1 } );
  assert.deepEqual( [ r.cursor.pending, r.more ], [ [ { id: 'b', spam: true }, { id: 'c', spam: true } ], true ] );
  const rest = await run( ms, { sync_cursor: r.cursor } );
  assert.deepEqual( rest.got.map( ( m ) => [ m.id, !! m.providerSpam ] ), [ [ 'b', true ], [ 'c', true ] ], 'each once, and still known as junk' );
  assert.equal( ( await run( ms, {}, { readForMs: -1 } ) ).cursor.pending.length, 3 );
  const endless = fake( { messages, lists: { [ inbox ]: page( [ 'a' ], next( 'inbox', 'more' ), 'nextLink' ), [ `${ inbox }#more` ]: page( [ 'a' ], next( 'inbox', 'more' ), 'nextLink' ), [ junk ]: page( [], delta( 'junkemail', 'j1' ) ) } } );
  const e = await run( endless );
  assert.deepEqual( [ e.got.length, e.cursor.folders.inbox ], [ 1, next( 'inbox', 'more' ) ], 'the next read goes on from there' );
  assert.equal( endless.calls.filter( ( c ) => c.at.endsWith( '/inbox/messages/delta' ) ).length, 20 );
} );

test( 'named folders: found by name at any depth, junk still known as junk, and one that does not exist is said', async () => {
  const lists = { '/me/mailFolders/junkemail': { id: 'J' }, '/me/mailFolders': { value: [ { id: 'C', displayName: 'Clients' }, { id: 'J', displayName: 'Junk-E-Mail' } ] }, '/me/mailFolders/C/childFolders': { value: [ { id: 'O', displayName: 'Orders' } ] },
    '/me/mailFolders/O/messages/delta': page( [ 'a' ], delta( 'O', '1' ) ), '/me/mailFolders/J/messages/delta': page( [ 'b' ], delta( 'J', '1' ) ), [ inbox ]: page( [], delta( 'inbox', '1' ) ) };
  const named = ( ...folders ) => ( { rules: { scope: { folders } } } );
  const r = await run( fake( { messages: { a: msg( 'a' ), b: msg( 'b' ) }, lists } ), named( 'INBOX', 'clients/orders', 'junk-e-mail' ) );
  assert.deepEqual( [ Object.keys( r.cursor.folders ), r.got.map( ( m ) => !! m.providerSpam ) ], [ [ 'inbox', 'O', 'J' ], [ false, true ] ] );
  for ( const n of [ 'Orders', 'Clients/Nothing', 'Nothing/Orders' ] ) await assert.rejects( run( fake( { lists } ), named( n ) ), { code: 'folder_not_found' }, n );
} );

test( 'attachments are a name, a type and a size, never content; a picture in the text is counted; the allow list is read first', async () => {
  const files = [ { name: 'invoice.pdf.exe', contentType: 'Application/X-Msdownload', size: 9 } ];
  const lists = { [ inbox ]: page( [ 'a', 'b', 'c' ], delta( 'inbox', '1' ) ), [ junk ]: page( [], delta( 'junkemail', '1' ) ) };
  const messages = { a: msg( 'a', { hasAttachments: true, files } ), b: msg( 'b', { body: { contentType: 'html', content: '<img src="cid:1">x' }, files: [ { name: 'p.png', contentType: 'image/png', size: 2 } ] } ), c: msg( 'c' ) };
  const ms = fake( { messages, lists } );
  const r = await run( ms );
  assert.deepEqual( r.got.map( ( m ) => m.attachments ), [ [ { name: 'invoice.pdf.exe', mime: 'application/x-msdownload', size: 9 } ], [ { name: 'p.png', mime: 'image/png', size: 2 } ], [] ] );
  const asked = ms.calls.filter( ( c ) => c.at.endsWith( '/attachments' ) );
  assert.deepEqual( asked.map( ( c ) => c.q ), [ { $select: 'name,contentType,size' }, { $select: 'name,contentType,size' } ] );
  const some = fake( { messages, lists } );
  const w = await run( some, {}, { wanted: ( a ) => a === 'c@x.example' } );
  assert.deepEqual( [ w.got.map( ( m ) => m.id ), w.skipped ], [ [ 'c' ], 2 ] );
  assert.ok( ! some.calls.some( ( c ) => /messages\/[ab]$/.test( c.at ) && /body/.test( c.q.$select ) ), 'the text of a message that is not wanted is never asked for' );
} );

test( 'a message without its headers is read from what Microsoft says of it, and a name cannot add an address', () => {
  const m = fromGraph( { id: 'i', body: { contentType: 'text', content: 'Plain.' }, subject: 'Inside', internetMessageId: '<i@corp>', receivedDateTime: '2026-12-23T22:00:00Z',
    from: { emailAddress: { name: 'Boss" <boss@corp.example>, "', address: 'other@corp.example' } }, toRecipients: [ { emailAddress: { name: 'Me', address: 'me@corp.example' } } ], replyTo: [] } );
  assert.deepEqual( [ m.from.address, m.recipients, m.subject, m.messageId, m.text ], [ 'other@corp.example', [ 'me@corp.example' ], 'Inside', '<i@corp>', 'Plain.' ] );
  const own = fromGraph( { ...msg( 'a' ), from: { emailAddress: { name: 'Address book name', address: 'a@x.example' } } } );
  assert.equal( own.from.name, 'Jane', 'what the message itself says comes first: that is what is judged' );
  assert.equal( fromGraph( msg( 'big', { body: { contentType: 'html', content: 'x'.repeat( 1_000_001 ) } } ) ).truncated, true );
} );

test( 'what each refusal is called, and that an expired app secret is not put down to the user', async () => {
  const lists = { [ inbox ]: page( [], delta( 'inbox', '1' ) ), [ junk ]: page( [], delta( 'junkemail', '1' ) ) };
  const tok = ( status, error ) => run( fake( { lists, token: { status, body: { error } } } ) );
  await assert.rejects( tok( 400, 'invalid_grant' ), { code: 'token_revoked' } );
  await assert.rejects( tok( 401, 'invalid_client' ), { code: 'app_refused' } );
  await assert.rejects( tok( 400, 'unauthorized_client' ), { code: 'app_refused' } );
  await assert.rejects( tok( 503, 'temporarily_unavailable' ), { code: 'connection_failed' } );
  for ( const [ status, code ] of [ [ 401, 'token_revoked' ], [ 403, 'scope_missing' ], [ 404, 'folder_not_found' ], [ 429, 'rate_limited' ], [ 500, 'provider_error' ] ] ) await assert.rejects( run( fake( { lists: { [ inbox ]: new Response( '{}', { status } ) } } ) ), { code }, String( status ) );
  await assert.rejects( run( { fetchImpl: async () => { throw Object.assign( new Error( 'x' ), { name: 'TimeoutError' } ); } } ), { code: 'connection_failed' } );
} );

test( 'the poll job hands back the newer sign-in with either result, sealed for the same mailbox, and nothing when there is none', async () => {
  const account = row();
  const reports = [];
  const call = async ( path, body ) => { if ( path.endsWith( '/poll-result' ) ) reports.push( body ); return { seen: [], corresponded: [], stored: true }; };
  const lists = { [ inbox ]: page( [], delta( 'inbox', '1' ) ), [ junk ]: page( [], delta( 'junkemail', '1' ) ) };
  await pollAccount( account, { call, readerOpts: { fetchImpl: fake( { lists } ).fetchImpl } } );
  await pollAccount( account, { call, readerOpts: { fetchImpl: fake( { lists: { [ inbox ]: new Response( '{}', { status: 500 } ) } } ).fetchImpl } } );
  await pollAccount( account, { call, readerOpts: { fetchImpl: fake( { lists, token: { status: 200, body: { access_token: 'at' } } } ).fetchImpl } } );
  await pollAccount( row( { client_ref: null } ), { call, readerOpts: { fetchImpl: () => assert.fail( 'asked' ) } } );
  assert.deepEqual( reports.map( ( r ) => [ r.ok, r.error_code, !! r.credential ] ), [ [ true, undefined, true ], [ false, 'provider_error', true ], [ true, undefined, false ], [ false, 'app_refused', false ] ] );
  for ( const { credential } of reports.slice( 0, 2 ) ) {
    assert.equal( credential.was, account.credential_ref );
    assert.deepEqual( openCredential( { ...account, credential_ref: credential.now } ), { refresh_token: 'new' } );
    assert.throws( () => openCredential( { ...account, username: 'other@outlook.test', credential_ref: credential.now } ), { code: 'credential_mismatch' } );
  }
} );

test( 'a renewed sign-in is sealed with the key it came under, and a registration is read only from its own kind of envelope', () => {
  process.env.GATEWAY_ADMIN_KEY = 'mail-test-admin-key-0123456789';
  try {
    delete process.env.MAIL_CREDENTIAL_KEY;
    process.env.MAIL_CREDENTIAL_KEY = 'ef'.repeat( 32 );
    assert.throws( () => openCredential( row() ), { code: 'credential_unreadable' } );
    process.env.MAIL_CREDENTIAL_KEY = KEY;
    const again = resealCredential( row(), 'n2' );
    assert.equal( JSON.parse( decryptSecret( again, Buffer.from( KEY, 'hex' ) ) ).secret.refresh_token, 'n2' );
  } finally { process.env.MAIL_CREDENTIAL_KEY = KEY; delete process.env.GATEWAY_ADMIN_KEY; }
  assert.deepEqual( openClient( row() ), CLIENT );
  for ( const ref of [ null, 'v1:x:y:z', row().credential_ref, seal( { v: 1, kind: 'client', ...CLIENT, tenant: '../../evil' } ), seal( { v: 1, kind: 'client', client_id: 'a', tenant: 'common' } ), seal( { v: 1, ...CLIENT } ), seal( { v: 1, kind: 'other', ...CLIENT } ) ] ) assert.throws( () => openClient( { client_ref: ref } ), { code: 'app_refused' } );
} );

const MS = 'spf=pass (sender IP is 1.2.3.4) smtp.mailfrom=garden.example; dkim=pass (signature was verified) header.d=garden.example;dmarc=pass action=none header.from=garden.example;compauth=pass reason=100';
test( 'sender checks: Microsoft\'s header has no server name, so one such header is its own and two are nobody\'s', () => {
  assert.equal( trustedAuthserv( row() ), MICROSOFT_AUTHSERV );
  const one = readAuth( [ MS ], 'garden.example', MICROSOFT_AUTHSERV );
  assert.deepEqual( one, { verified: true, authserv: null, spf: 'pass', dkim: 'pass', dmarc: 'pass', pass: true, fail: false, note: 'Checked by your mail provider.' } );
  const forged = readAuth( [ MS.replaceAll( 'pass', 'fail' ), MS ], 'garden.example', MICROSOFT_AUTHSERV );
  assert.deepEqual( [ forged.verified, forged.pass, forged.fail ], [ false, false, true ] );
  assert.equal( readAuth( [ MS, MS ], 'garden.example', MICROSOFT_AUTHSERV ).pass, false );
  assert.equal( readAuth( [ `mx.other.example; ${ MS }` ], 'garden.example', MICROSOFT_AUTHSERV ).pass, false, 'a header that names a server is not Microsoft\'s' );
  assert.equal( readAuth( [ `mx.other.example; ${ MS }`, MS ], 'garden.example', MICROSOFT_AUTHSERV ).pass, true );
  // For every other mailbox a header without a name proves nothing, and its failure still counts.
  for ( const trusted of [ null, 'mx.google.com', 'spf=pass' ] ) assert.deepEqual( [ readAuth( [ MS ], 'garden.example', trusted ).pass, readAuth( [ MS.replace( 'dmarc=pass', 'dmarc=fail' ) ], 'garden.example', trusted ).fail ], [ false, true ], String( trusted ) );
} );

test( 'a confirmed send goes out once as the finished message, with a token that cannot read; no answer is not known, a refusal is a refusal', async () => {
  const claim = { ok: true, account: row( { username: 'me@outlook.test' } ), send: { id: 5, kind: 'reply', to_addrs: [ 'jane@x.example' ], subject: 'Re: Wall', draft_body: 'Thursday works.', draft_sha256: 'h', source_ref: { rfc_message_id: '<m5@x.example>' }, rfc_message_id: '<r5@outlook.test>', confirmed_at: '2026-12-23T00:00:00Z',
    confirmation: { kind: 'user_live_session', draft_sha256: 'h' }, gates: { switch_on: true, account_allows: true, sandbox: false, confirmed: true } } };
  const go = async ( over, c = claim ) => { const ms = fake( over ); const said = []; const r = await dispatchSend( 5, { call: async ( p, b ) => { if ( p.endsWith( '/claim' ) ) return { status: 200, body: c }; said.push( b ); return { status: 200, body: {} }; }, fetchImpl: ms.fetchImpl } ); return { r, said: said[ 0 ], ms }; };
  const ok = await go( {} );
  assert.deepEqual( [ ok.r, ok.said ], [ { ok: true, send_id: 5 }, { ok: true, provider_sent_id: null, rfc_message_id: '<r5@outlook.test>' } ] );
  const sent = ok.ms.calls.filter( ( c ) => c.at.endsWith( '/sendMail' ) );
  assert.equal( sent.length, 1 );
  assert.equal( sent[ 0 ].headers[ 'Content-Type' ], 'text/plain' );
  const mime = Buffer.from( sent[ 0 ].body, 'base64' ).toString();
  assert.match( mime, /^To: jane@x\.example\r$/m );
  assert.match( mime, /^In-Reply-To: <m5@x\.example>\r$/m );
  assert.match( mime, /\r\n\r\nThursday works\./ );
  assert.equal( new URLSearchParams( ok.ms.calls[ 0 ].body ).get( 'scope' ), 'https://graph.microsoft.com/Mail.Send offline_access' );
  for ( const [ send, code ] of [ [ () => { throw new Error( 'reset' ); }, 'outcome_unknown' ], [ () => new Response( '', { status: 504 } ), 'outcome_unknown' ], [ () => new Response( '{}', { status: 200 } ), 'outcome_unknown' ], [ () => Response.json( { error: { code: 'ErrorInvalidRecipients' } }, { status: 400 } ), 'refused_by_server' ],
    [ () => new Response( '{}', { status: 403 } ), 'scope_missing' ], [ () => new Response( '{}', { status: 429 } ), 'rate_limited' ] ] ) {
    const f = await go( { send } );
    assert.deepEqual( [ f.said, f.ms.calls.filter( ( c ) => c.at.endsWith( '/sendMail' ) ).length ], [ { ok: false, error_code: code }, 1 ], code );
  }
  const shut = await go( {}, { ...claim, account: row( { client_ref: null } ) } );
  assert.deepEqual( [ shut.said, shut.ms.calls.length ], [ { ok: false, error_code: 'app_refused' }, 0 ] );
  await assert.rejects( sendMicrosoft( SECRET, CLIENT, 'x', null, fake( { token: { status: 400, body: { error: 'invalid_grant' } } } ).fetchImpl ), { code: 'token_revoked' } );
} );
