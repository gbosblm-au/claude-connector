// src/mail/gmail.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 C1, C9)
// ---------------------------------------------------------------------------
// Reading a Gmail mailbox, and sending one message from it, over Google's
// API with the refresh token the user granted. The hosts are fixed here, so an
// account row cannot point a token anywhere else.
//
// The cursor is { history_id, pending: [ids] }. Google keeps a mailbox's
// history for a limited time and answers 404 past it; the reader then takes
// the last few days again, and the gateway drops what it already has.
//
// Five calls are made and no other: read the profile, list what changed, read
// a message, send a confirmed one and, since v13.79.0, move one message between
// the inbox and Spam. The last is made only for a mailbox whose user turned it
// on and whom Google asked, only for messages the gateway names, and can set no
// other label. Nothing deletes, and an attachment is never asked for.
// ---------------------------------------------------------------------------

import { MailError, errorCode } from './errors.js';
import { FIRST_POLL_DAYS, MAX_PER_POLL, READ_FOR_MS } from './imap.js';
import { HEADERS, MAX_PART_BYTES, decodeBytes, normalise, sortParts } from './message.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

/** An access token for this one poll or send. Never stored. */
export async function accessToken( secret, fetchImpl = fetch ) {
  let res;
  try {
    res = await fetchImpl( TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout( 20_000 ),
      body: new URLSearchParams( { client_id: secret.client_id, client_secret: secret.client_secret, refresh_token: secret.refresh_token, grant_type: 'refresh_token' } ) } );
  } catch ( err ) { throw new MailError( errorCode( err ) ); }
  const body = await res.json().catch( () => null );
  if ( res.ok && body?.access_token ) return body.access_token;
  if ( body?.error === 'invalid_grant' ) throw new MailError( 'token_revoked' );
  if ( body?.error === 'invalid_client' || body?.error === 'unauthorized_client' ) throw new MailError( 'auth_failed' );
  throw new MailError( 'connection_failed', `Google answered ${ res.status }.` );
}

/** One API call. A 404 is returned as null for the caller to read; a rate limit ends the poll, and the next one resumes. */
async function api( token, path, { fetchImpl, method = 'GET', body } ) {
  let res;
  try {
    res = await fetchImpl( `${ API }${ path }`, { method, headers: { Authorization: `Bearer ${ token }`, ...( body ? { 'Content-Type': 'application/json' } : {} ) }, body: body ? JSON.stringify( body ) : undefined, signal: AbortSignal.timeout( 30_000 ) } );
  } catch ( err ) { throw new MailError( errorCode( err ) ); }
  if ( res.status === 404 ) return null;
  const json = await res.json().catch( () => null );
  if ( res.ok && json ) return json;
  if ( res.status === 401 ) throw new MailError( 'token_revoked' );
  if ( res.status === 429 || ( res.status === 403 && /rate|quota/i.test( JSON.stringify( json?.error || '' ) ) ) ) throw new MailError( 'rate_limited' );
  if ( res.status === 403 ) throw new MailError( 'scope_missing' );
  throw new MailError( 'provider_error', `Google answered ${ res.status }.` );
}

const node = ( p ) => ( p ? { type: p.mimeType, disposition: ( p.headers || [] ).find( ( h ) => /^content-disposition$/i.test( h.name ) )?.value?.split( ';' )[ 0 ].trim(), filename: p.filename || null, size: p.body?.size,
  charset: /charset="?([^";\s]+)/i.exec( ( p.headers || [] ).find( ( h ) => /^content-type$/i.test( h.name ) )?.value || '' )?.[ 1 ], data: p.body?.data, children: ( p.parts || [] ).map( node ) } : null );

/** Google's message as the shape normalise() takes. */
export function fromGmail( g ) {
  const headers = new Map();
  for ( const h of g.payload?.headers || [] ) {
    const k = String( h.name ).toLowerCase();
    if ( HEADERS.includes( k ) ) headers.set( k, [ ...( headers.get( k ) || [] ), String( h.value ?? '' ) ] );
  }
  const labels = g.labelIds || [];
  const raw = { id: g.id, threadId: g.threadId, headers, received: Number( g.internalDate ) ? new Date( Number( g.internalDate ) ).toISOString() : null, labels,
    providerSpam: labels.includes( 'SPAM' ) ? 'Gmail put it in Spam' : null, parts: [], attachments: [], truncated: false };
  try {
    const { text, attachments } = sortParts( node( g.payload ) );
    raw.attachments = attachments;
    for ( const p of text ) {
      if ( ! p.data ) { if ( p.size ) raw.truncated = true; continue; }
      const bytes = Buffer.from( p.data, 'base64url' );
      if ( bytes.length > MAX_PART_BYTES ) raw.truncated = true;
      raw.parts.push( { type: String( p.type ).toLowerCase(), content: decodeBytes( bytes.subarray( 0, MAX_PART_BYTES ), p.charset ) } );
    }
    return normalise( raw );
  } catch { return { ...normalise( { ...raw, parts: [] } ), unreadable: true }; }
}

/** The label ids to read: the user's named labels, or the inbox and Spam. */
async function labelScope( token, named, opts ) {
  if ( ! named.length ) return new Set( [ 'INBOX', 'SPAM' ] );
  const list = ( await api( token, '/labels', opts ) )?.labels || [];
  const found = named.map( ( n ) => list.find( ( l ) => l.id === n || l.name.toLowerCase() === n.toLowerCase() )?.id );
  if ( found.some( ( f ) => ! f ) ) throw new MailError( 'folder_not_found', `No such label: ${ named.filter( ( _, i ) => ! found[ i ] ).join( ', ' ) }.` );
  return new Set( found );
}

/** Ids from the last few days, newest first, cut at `max`. */
async function recent( token, scope, now, max, opts ) {
  const out = [];
  for ( const label of scope ) {
    const q = new URLSearchParams( { labelIds: label, includeSpamTrash: 'true', maxResults: String( max ), q: `after:${ Math.floor( now / 1000 ) - FIRST_POLL_DAYS * 86_400 }` } );
    for ( const m of ( await api( token, `/messages?${ q }`, opts ) )?.messages || [] ) if ( ! out.includes( m.id ) ) out.push( m.id );
  }
  return out;
}

/** @see pollImap in ./imap.js for the contract; `fetchImpl` stands in for the network in tests. */
export async function pollGmail( account, secret, { onMessage, wanted = null, now = Date.now(), fetchImpl = fetch, max = MAX_PER_POLL, readForMs = READ_FOR_MS } ) {
  const stopAt = Date.now() + readForMs;
  const opts = { fetchImpl };
  const token = await accessToken( secret, fetchImpl );
  const scope = await labelScope( token, account.rules?.scope?.folders || [], opts );
  const was = account.sync_cursor || {};
  const pending = Array.isArray( was.pending ) ? was.pending.filter( ( x ) => typeof x === 'string' ) : [];
  // Read before anything is listed: whatever arrives during this poll is after it, and is found by the next one.
  const profile = await api( token, '/profile', opts );
  if ( ! profile?.historyId ) throw new MailError( 'provider_error', 'Google returned no mailbox position.' );
  if ( String( profile.emailAddress || '' ).toLowerCase() !== String( account.username ).toLowerCase() ) throw new MailError( 'credential_mismatch', 'The saved sign-in belongs to another mailbox.' );

  let found = null;
  if ( was.history_id ) {
    found = [];
    let page = '';
    for ( let i = 0; i < 50; i++ ) {
      const q = new URLSearchParams( { startHistoryId: String( was.history_id ), historyTypes: 'messageAdded', maxResults: '500', ...( page ? { pageToken: page } : {} ) } );
      const r = await api( token, `/history?${ q }`, opts );
      if ( ! r ) { found = null; break; }
      for ( const h of r.history || [] ) for ( const a of h.messagesAdded || [] ) if ( a.message?.id && ! found.includes( a.message.id ) ) found.push( a.message.id );
      page = r.nextPageToken || '';
      if ( ! page ) break;
      if ( i === 49 ) found = null;
    }
  }
  if ( ! found ) found = ( await recent( token, scope, now, max, opts ) ).reverse();

  const queue = [ ...pending, ...found.filter( ( x ) => ! pending.includes( x ) ) ];
  let read = 0;
  let skipped = 0;
  let taken = 0;
  for ( const id of queue.slice( 0, max ) ) {
    if ( Date.now() > stopAt ) break;
    taken++;
    const meta = `/messages/${ encodeURIComponent( id ) }`;
    const head = wanted ? await api( token, `${ meta }?format=metadata&metadataHeaders=From`, opts ) : null;
    if ( wanted && ( ! head || ! wanted( fromGmail( head ).from.address ) ) ) { skipped++; continue; }
    const g = await api( token, `${ meta }?format=full`, opts );
    // Gone since it was listed, or never in scope: a sent message, a draft, another label.
    if ( ! g || ! ( g.labelIds || [] ).some( ( l ) => scope.has( l ) ) || ( g.labelIds || [] ).includes( 'DRAFT' ) ) { skipped++; continue; }
    await onMessage( fromGmail( g ) );
    read++;
  }
  const left = queue.slice( taken );
  return { cursor: { history_id: String( profile.historyId ), pending: left.slice( 0, 2000 ) }, read, skipped, more: left.length > 0 };
}

/** The two moves there are, and every label either can touch. */
const MOVES = Object.freeze( { spam: { addLabelIds: [ 'SPAM' ], removeLabelIds: [ 'INBOX' ] }, inbox: { addLabelIds: [ 'INBOX' ], removeLabelIds: [ 'SPAM' ] } } );

/**
 * Make the gateway's moves in one mailbox. Each message is looked at first: one
 * the user has deleted is left where it is, and one already in place is not
 * touched. What is not in the answer was not tried, and is given again next time.
 *
 * @param {Array<{ message_id: number, provider_message_id: string, to: 'spam'|'inbox' }>} moves
 * @returns {Promise<Array<{ message_id: number, to: string, ok: boolean, moved?: boolean }>>}
 */
export async function moveGmail( secret, moves, { fetchImpl = fetch, forMs = 2 * 60_000 } = {} ) {
  const stopAt = Date.now() + forMs;
  const token = await accessToken( secret, fetchImpl );
  const results = [];
  for ( const { message_id, provider_message_id, to } of moves ) {
    if ( Date.now() > stopAt ) break;
    if ( ! Object.hasOwn( MOVES, to ) || typeof provider_message_id !== 'string' || ! provider_message_id ) continue;
    const at = `/messages/${ encodeURIComponent( provider_message_id ) }`;
    try {
      const labels = ( await api( token, `${ at }?format=minimal`, { fetchImpl } ) )?.labelIds;
      if ( ! labels || labels.includes( 'TRASH' ) ) { results.push( { message_id, to, ok: true, moved: false } ); continue; }
      const there = labels.includes( 'SPAM' ) === ( to === 'spam' );
      const done = there || await api( token, `${ at }/modify`, { fetchImpl, method: 'POST', body: MOVES[ to ] } );
      results.push( { message_id, to, ok: true, moved: !! done } );
    } catch ( err ) {
      // A refusal of this one message is counted against it. Anything wider ends the round and counts against nothing.
      if ( ! [ 'provider_error', 'scope_missing' ].includes( err.code ) ) break;
      results.push( { message_id, to, ok: false } );
    }
  }
  return results;
}

/** Send one finished message. Returns Google's id for it and the Message-ID it went out with. */
export async function sendGmail( secret, rawMessage, fetchImpl = fetch ) {
  const token = await accessToken( secret, fetchImpl );
  let sent;
  try { sent = await api( token, '/messages/send', { fetchImpl, method: 'POST', body: { raw: Buffer.from( rawMessage ).toString( 'base64url' ) } } ); }
  catch ( err ) {
    // No answer is not a refusal: Google may have taken it.
    throw [ 'connection_failed', 'provider_error', 'unknown_error' ].includes( err.code ) ? new MailError( 'outcome_unknown' ) : err;
  }
  if ( ! sent?.id ) throw new MailError( 'outcome_unknown' );
  const back = await api( token, `/messages/${ encodeURIComponent( sent.id ) }?format=metadata&metadataHeaders=Message-ID`, { fetchImpl } ).catch( () => null );
  const messageId = ( back?.payload?.headers || [] ).find( ( h ) => /^message-id$/i.test( h.name ) )?.value || null;
  return { id: sent.id, messageId };
}
