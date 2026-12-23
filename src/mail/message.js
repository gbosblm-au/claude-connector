// src/mail/message.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 C2, C3)
// ---------------------------------------------------------------------------
// One message, from what either provider returned to the shape Tier 0 reads
// and the gateway stores. Attachments are a name, a type and a size: no code
// in this service asks a mail server for one.
// ---------------------------------------------------------------------------

import addressparser from 'nodemailer/lib/addressparser/index.js';
import libmime from 'libmime';
import { htmlToText, linksInText } from './htmlText.js';

/** The headers either provider is asked for. */
export const HEADERS = Object.freeze( [ 'from', 'to', 'cc', 'reply-to', 'subject', 'date', 'message-id', 'in-reply-to', 'references', 'authentication-results', 'x-spam-flag', 'x-spam-status' ] );
/** A text part is read up to here. */
export const MAX_PART_BYTES = 1_000_000;
/** What is kept of a body. The gateway bounds what it stores again. */
export const MAX_TEXT = 100_000;

const oneLine = ( v ) => String( v ?? '' ).replace( /\s+/g, ' ' ).trim();

/** An encoded header as text. A header that cannot be decoded is itself. */
export function decodeHeader( v ) {
  const raw = oneLine( v );
  try { return oneLine( libmime.decodeWords( raw ) ); } catch { return raw; }
}

/** An address header as a flat list. Parsed before it is decoded, so an encoded name cannot add an address. */
export function addresses( v ) {
  let list;
  try { list = addressparser( oneLine( v ).slice( 0, 20_000 ), { flatten: true } ); } catch { return []; }
  return list.filter( ( a ) => a && ( a.address || a.name ) ).slice( 0, 100 ).map( ( a ) => ( { name: decodeHeader( a.name ), address: String( a.address || '' ).trim().toLowerCase() } ) );
}

const ids = ( v ) => ( String( v ?? '' ).match( /<[^<>\s]{1,900}>/g ) || [] ).slice( -30 );

/** Bytes as text: UTF-8 when they are valid UTF-8, otherwise the character set the part names. */
export function decodeBytes( bytes, charset ) {
  try { return new TextDecoder( 'utf-8', { fatal: true } ).decode( bytes ); } catch { /* not UTF-8 */ }
  try { return new TextDecoder( String( charset || 'windows-1252' ).trim().toLowerCase() ).decode( bytes ); } catch { return new TextDecoder( 'windows-1252' ).decode( bytes ); }
}

/**
 * Which parts of a message are its text, and which are attachments. Nodes are
 * { id, type, disposition, filename, size, children }.
 */
export function sortParts( root ) {
  const text = [];
  const attachments = [];
  const queue = root ? [ root ] : [];
  for ( let seen = 0; queue.length && seen < 1000; seen++ ) {
    const n = queue.shift();
    const type = String( n.type || '' ).toLowerCase();
    if ( n.children?.length && type !== 'message/rfc822' ) { queue.unshift( ...n.children ); continue; }
    if ( type.startsWith( 'multipart/' ) ) continue;
    const isText = ( type === 'text/plain' || type === 'text/html' ) && ! n.filename && String( n.disposition || '' ).toLowerCase() !== 'attachment';
    if ( isText ) { if ( text.length < 10 ) text.push( n ); }
    else if ( attachments.length < 50 ) attachments.push( { name: n.filename ? decodeHeader( n.filename ).slice( 0, 200 ) : 'unnamed', mime: type || 'application/octet-stream', size: Number.isFinite( n.size ) ? n.size : null } );
  }
  return { text, attachments };
}

/**
 * @param {object} raw
 *   { id, threadId, headers: Map<string, string[]> (lower-case names, in message order), received: string|null,
 *     labels: string[], providerSpam: string|null, parts: Array<{ type, content: string }>, attachments, truncated: boolean }
 * @returns {object} the normalised message
 */
export function normalise( raw ) {
  const all = ( k ) => raw.headers.get( k ) || [];
  const first = ( k ) => all( k )[ 0 ] ?? '';
  const from = addresses( first( 'from' ) )[ 0 ] || { name: '', address: '' };
  const plain = raw.parts.filter( ( p ) => p.type === 'text/plain' ).map( ( p ) => p.content ).join( '\n' ).replace( /\r\n?/g, '\n' ).slice( 0, MAX_TEXT ).trim();
  const html = raw.parts.filter( ( p ) => p.type === 'text/html' ).map( ( p ) => htmlToText( p.content ) );
  const rich = html.map( ( h ) => h.text ).join( '\n\n' ).slice( 0, MAX_TEXT ).trim();
  // Both forms are judged. The one a mail program would show, the HTML, is the one kept; the other could say something else.
  const text = rich || plain;
  const spamHeader = /^yes\b/i.test( first( 'x-spam-flag' ).trim() ) || /^yes\b/i.test( first( 'x-spam-status' ).trim() );
  return {
    id: raw.id, threadId: raw.threadId ?? null, messageId: ids( first( 'message-id' ) )[ 0 ] ?? null,
    refs: [ ...new Set( [ ...ids( first( 'in-reply-to' ) ), ...ids( first( 'references' ) ) ] ) ],
    from, replyTo: addresses( first( 'reply-to' ) )[ 0 ]?.address || null,
    recipients: [ ...new Set( [ ...addresses( first( 'to' ) ), ...addresses( first( 'cc' ) ) ].map( ( a ) => a.address ).filter( Boolean ) ) ].slice( 0, 50 ),
    subject: decodeHeader( first( 'subject' ) ).slice( 0, 500 ), received: raw.received,
    labels: raw.labels || [], providerSpam: raw.providerSpam || ( spamHeader ? 'the mail server marked it as spam' : null ),
    authHeaders: all( 'authentication-results' ),
    text, chars: text.length, truncated: raw.truncated === true,
    links: [ ...html.flatMap( ( h ) => h.links ), ...linksInText( plain ), ...linksInText( rich ) ].slice( 0, 400 ),
    hidden: [ ...html.map( ( h ) => h.hidden ), rich && plain ? plain : '' ].join( '\n' ).slice( 0, 200_000 ),
    attachments: raw.attachments || [],
  };
}

/** What the gateway's ingest route takes, from a message and its Tier 0 result. No link address is in it. */
export function forIngest( m, { verdict, signals, auth }, classifierVersion ) {
  return {
    provider_message_id: m.id, thread_id: m.threadId, rfc_message_id: m.messageId,
    sender_name: m.from.name || null, sender_addr: m.from.address || null, reply_to_addr: m.replyTo, recipient_addrs: m.recipients,
    subject: m.subject, received_at: m.received, provider_labels: m.labels, auth_results: auth,
    body_text: m.text, body_chars: m.chars, attachment_meta: m.attachments,
    link_domains: [ ...new Set( m.links.map( ( l ) => l.host ).filter( Boolean ) ) ].slice( 0, 100 ),
    verdict, verdict_signals: signals, classifier_version: classifierVersion,
  };
}
