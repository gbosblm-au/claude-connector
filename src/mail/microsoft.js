// src/mail/microsoft.js  (claude-connector v13.78.0)
// ---------------------------------------------------------------------------
// Reading an Outlook.com or Microsoft 365 mailbox, and sending one message
// from it, over Microsoft Graph with the sign-in the user granted. The hosts
// are fixed here, so an account row cannot point a token anywhere else, and a
// page address Graph gives is followed only when it is Graph's own.
//
// Every refresh answers with a newer refresh token, and each lasts 90 days,
// so the newest is handed to `onRenewed` for the gateway to keep. The app
// registration comes sealed with the work (./credentials.js openClient) and is
// never part of the mailbox's own saved sign-in.
//
// The cursor is { folders: { <folder>: address }, pending: [ { id, spam } ] }:
// for each folder the address Graph gave for "what is new since", or for the
// next page when a poll ended before the last one. Graph answers 410 when it
// has let one go; the folder's last few days are then taken again, and the
// gateway drops what it already has.
//
// Ids are asked for in the form that survives a move between folders.
// A token for reading cannot send, and one for sending cannot read. Nothing
// here modifies, moves or deletes, and an attachment's content is never asked
// for: only its name, type and size.
// ---------------------------------------------------------------------------

import { MailError, errorCode } from './errors.js';
import { FIRST_POLL_DAYS, MAX_PER_POLL, READ_FOR_MS } from './imap.js';
import { HEADERS, MAX_PART_BYTES, normalise } from './message.js';

const LOGIN = 'https://login.microsoftonline.com';
const API = 'https://graph.microsoft.com/v1.0';
const READ = 'https://graph.microsoft.com/Mail.Read offline_access';
const SEND = 'https://graph.microsoft.com/Mail.Send offline_access';
/** Pages of new message ids read from one folder in one poll, 100 to a page. The rest wait for the next. */
const MAX_PAGES = 20;
const MESSAGE = 'id,conversationId,receivedDateTime,isDraft,hasAttachments,subject,from,replyTo,toRecipients,ccRecipients,internetMessageId,internetMessageHeaders,body';

/** An access token for this one poll or send, never stored, and the refresh token that replaces the one used. */
async function signIn( secret, client, scope, fetchImpl ) {
  let res;
  try {
    res = await fetchImpl( `${ LOGIN }/${ client.tenant }/oauth2/v2.0/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout( 20_000 ),
      body: new URLSearchParams( { client_id: client.client_id, client_secret: client.client_secret, refresh_token: secret.refresh_token, grant_type: 'refresh_token', scope } ) } );
  } catch ( err ) { throw new MailError( errorCode( err ) ); }
  const body = await res.json().catch( () => null );
  if ( res.ok && body?.access_token ) return { token: body.access_token, refresh: body.refresh_token || null };
  if ( body?.error === 'invalid_grant' || body?.error === 'interaction_required' ) throw new MailError( 'token_revoked' );
  // The operator's registration, not the user's sign-in: its secret has expired, or it was removed.
  if ( body?.error === 'invalid_client' || body?.error === 'unauthorized_client' ) throw new MailError( 'app_refused' );
  throw new MailError( 'connection_failed', `Microsoft answered ${ res.status }.` );
}

/** What a refusal means. A 404 and a position Graph has let go of are the caller's to read. */
function refusal( status, json ) {
  const code = String( json?.error?.code || '' );
  if ( status === 410 || /^(?:syncState|resync)/i.test( code ) ) return new MailError( 'position_gone' );
  if ( status === 401 ) return new MailError( 'token_revoked' );
  if ( status === 429 ) return new MailError( 'rate_limited' );
  if ( status === 403 ) return new MailError( 'scope_missing' );
  return new MailError( 'provider_error', `Microsoft answered ${ status }.` );
}

/** One read. `where` is a path, or a page address Graph gave. Null for a 404. */
async function get( token, where, fetchImpl ) {
  let url = `${ API }${ where }`;
  if ( ! where.startsWith( '/' ) ) {
    const u = URL.canParse( where ) ? new URL( where ) : null;
    if ( ! u || u.origin !== new URL( API ).origin || ! u.pathname.startsWith( '/v1.0/' ) ) throw new MailError( 'position_gone' );
    url = u.toString();
  }
  let res;
  try { res = await fetchImpl( url, { headers: { Authorization: `Bearer ${ token }`, Prefer: 'IdType="ImmutableId", odata.maxpagesize=100' }, signal: AbortSignal.timeout( 30_000 ) } ); }
  catch ( err ) { throw new MailError( errorCode( err ) ); }
  if ( res.status === 404 ) return null;
  const json = await res.json().catch( () => null );
  if ( res.ok && json ) return json;
  throw refusal( res.status, json );
}

/** An address as it would stand in a header. Only for a message that came without its headers. */
const inHeader = ( a ) => { const e = a?.emailAddress || {}; return e.address ? `"${ String( e.name || '' ).replace( /["\\\r\n]/g, ' ' ) }" <${ String( e.address ).replace( /[<>\s]/g, '' ) }>` : ''; };

/** Graph's message as the shape normalise() takes. `files` is its attachments' names, types and sizes. */
export function fromGraph( g, { spam = false, files = [] } = {} ) {
  const headers = new Map();
  for ( const h of g.internetMessageHeaders || [] ) {
    const k = String( h.name ).toLowerCase();
    if ( HEADERS.includes( k ) ) headers.set( k, [ ...( headers.get( k ) || [] ), String( h.value ?? '' ) ] );
  }
  // Mail between two mailboxes of one organisation can come with few headers or none.
  const own = { from: inHeader( g.from ), 'reply-to': ( g.replyTo || [] ).map( inHeader ).join( ', ' ), to: ( g.toRecipients || [] ).map( inHeader ).join( ', ' ), cc: ( g.ccRecipients || [] ).map( inHeader ).join( ', ' ), subject: g.subject || '', 'message-id': g.internetMessageId || '' };
  for ( const [ k, v ] of Object.entries( own ) ) if ( v && ! headers.has( k ) ) headers.set( k, [ v ] );
  const body = String( g.body?.content ?? '' );
  const raw = { id: g.id, threadId: g.conversationId, headers, received: g.receivedDateTime || null, labels: [], providerSpam: spam ? 'Outlook put it in Junk Email' : null,
    parts: body ? [ { type: String( g.body.contentType ).toLowerCase() === 'text' ? 'text/plain' : 'text/html', content: body.slice( 0, MAX_PART_BYTES ) } ] : [],
    attachments: files.slice( 0, 50 ).map( ( f ) => ( { name: String( f.name || 'unnamed' ).slice( 0, 200 ), mime: String( f.contentType || 'application/octet-stream' ).toLowerCase(), size: Number.isFinite( f.size ) ? f.size : null } ) ),
    truncated: body.length > MAX_PART_BYTES };
  try { return normalise( raw ); } catch { return { ...normalise( { ...raw, parts: [] } ), unreadable: true }; }
}

/** The folders to read: Inbox and Junk Email, or the user's named ones ("Clients/Orders" is a folder in a folder). */
async function folderScope( token, named, fetchImpl ) {
  if ( ! named.length ) return [ { at: 'inbox', spam: false }, { at: 'junkemail', spam: true } ];
  const junk = ( await get( token, '/me/mailFolders/junkemail?$select=id', fetchImpl ) )?.id;
  const inside = async ( at ) => {
    const all = [];
    let where = `/me/mailFolders${ at ? `/${ encodeURIComponent( at ) }/childFolders` : '' }?$select=id,displayName&$top=100`;
    for ( let i = 0; where && i < 10; i++ ) { const r = await get( token, where, fetchImpl ); all.push( ...( r?.value || [] ) ); where = r?.[ '@odata.nextLink' ]; }
    return all;
  };
  const top = await inside( null );
  const out = [];
  for ( const name of named ) {
    if ( /^inbox$/i.test( name.trim() ) ) { out.push( { at: 'inbox', spam: false } ); continue; }
    const is = ( f, n ) => String( f.displayName ).toLowerCase() === n.trim().toLowerCase();
    let hit = top.find( ( f ) => is( f, name ) );
    if ( ! hit && name.includes( '/' ) ) {
      let level = top;
      for ( const step of name.split( '/' ) ) { if ( hit ) level = await inside( hit.id ); hit = level.find( ( f ) => is( f, step ) ); if ( ! hit ) break; }
    }
    if ( ! hit ) throw new MailError( 'folder_not_found', `No such folder: ${ name }.` );
    out.push( { at: hit.id, spam: hit.id === junk } );
  }
  return out;
}

/** What is new in one folder, and the address to ask at next time. */
async function newIn( token, folder, from, now, fetchImpl ) {
  const start = `/me/mailFolders/${ encodeURIComponent( folder.at ) }/messages/delta?${ new URLSearchParams( { changeType: 'created', $select: 'id', $filter: `receivedDateTime ge ${ new Date( now - FIRST_POLL_DAYS * 86_400_000 ).toISOString() }` } ) }`;
  const walk = async ( first ) => {
    const ids = [];
    let where = first;
    for ( let i = 0; i < MAX_PAGES; i++ ) {
      const r = await get( token, where, fetchImpl );
      if ( ! r ) throw new MailError( where === start ? 'folder_not_found' : 'position_gone' );
      for ( const m of r.value || [] ) if ( m.id && ! m[ '@removed' ] ) ids.push( m.id );
      if ( r[ '@odata.deltaLink' ] ) return { ids, next: r[ '@odata.deltaLink' ] };
      where = r[ '@odata.nextLink' ];
      if ( ! where ) throw new MailError( 'provider_error', 'Microsoft returned no mailbox position.' );
    }
    return { ids, next: where };
  };
  if ( ! from ) return walk( start );
  try { return await walk( from ); } catch ( err ) { if ( err.code !== 'position_gone' ) throw err; }
  return walk( start );
}

/**
 * @see pollImap in ./imap.js for the contract; `fetchImpl` stands in for the network in tests.
 * `client` is the app registration; `onRenewed` is given the refresh token that replaces the one used.
 */
export async function pollMicrosoft( account, secret, { onMessage, client, onRenewed = () => {}, wanted = null, now = Date.now(), fetchImpl = fetch, max = MAX_PER_POLL, readForMs = READ_FOR_MS } ) {
  const stopAt = Date.now() + readForMs;
  const { token, refresh } = await signIn( secret, client, READ, fetchImpl );
  if ( refresh && refresh !== secret.refresh_token ) onRenewed( refresh );
  const was = account.sync_cursor || {};
  const queue = ( Array.isArray( was.pending ) ? was.pending : [] ).filter( ( p ) => typeof p?.id === 'string' );
  const held = new Set( queue.map( ( p ) => p.id ) );
  const folders = {};
  for ( const folder of await folderScope( token, account.rules?.scope?.folders || [], fetchImpl ) ) {
    const from = was.folders?.[ folder.at ];
    const r = await newIn( token, folder, typeof from === 'string' ? from : null, now, fetchImpl );
    folders[ folder.at ] = r.next;
    for ( const id of r.ids ) if ( ! held.has( id ) ) { held.add( id ); queue.push( { id, spam: folder.spam } ); }
  }

  let read = 0;
  let skipped = 0;
  let taken = 0;
  for ( const { id, spam } of queue.slice( 0, max ) ) {
    if ( Date.now() > stopAt ) break;
    taken++;
    const at = `/me/messages/${ encodeURIComponent( id ) }`;
    const head = wanted ? await get( token, `${ at }?$select=id,from,internetMessageHeaders`, fetchImpl ) : null;
    if ( wanted && ( ! head || ! wanted( fromGraph( head ).from.address ) ) ) { skipped++; continue; }
    const g = await get( token, `${ at }?$select=${ MESSAGE }`, fetchImpl );
    // Gone since it was listed, or never sent.
    if ( ! g || g.isDraft ) { skipped++; continue; }
    // hasAttachments does not count a picture placed in the text.
    const files = g.hasAttachments || /\bcid:/i.test( g.body?.content || '' ) ? ( await get( token, `${ at }/attachments?$select=name,contentType,size`, fetchImpl ) )?.value || [] : [];
    await onMessage( fromGraph( { ...g, id }, { spam: spam === true, files } ) );
    read++;
  }
  const left = queue.slice( taken );
  return { cursor: { folders, pending: left }, read, skipped, more: left.length > 0 };
}

/** Send one finished message. Graph takes it with no body in its answer, so there is no id of its own to keep. */
export async function sendMicrosoft( secret, client, rawMessage, messageId, fetchImpl = fetch ) {
  const { token } = await signIn( secret, client, SEND, fetchImpl );
  let res;
  try {
    res = await fetchImpl( `${ API }/me/sendMail`, { method: 'POST', headers: { Authorization: `Bearer ${ token }`, 'Content-Type': 'text/plain' }, body: Buffer.from( rawMessage ).toString( 'base64' ), signal: AbortSignal.timeout( 30_000 ) } );
  } catch { throw new MailError( 'outcome_unknown' ); } // No answer is not a refusal: Microsoft may have taken it.
  if ( res.status === 202 ) return { id: null, messageId };
  if ( res.ok || res.status >= 500 ) throw new MailError( 'outcome_unknown' );
  const why = refusal( res.status, await res.json().catch( () => null ) );
  throw why.code === 'provider_error' || why.code === 'position_gone' ? new MailError( 'refused_by_server' ) : why;
}
