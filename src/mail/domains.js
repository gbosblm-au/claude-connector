// src/mail/domains.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 section 5 items 2, 3, 8)
// ---------------------------------------------------------------------------
// Domain names as Tier 0 reads them: the part somebody registered, and whether
// a name is dressed up to look like another one. Pure, no lookups.
//
// There is no public-suffix library in this service. The registrable part is
// found with the second-level labels country registries use (com.au, co.uk and
// the like). Where the rule is wrong it groups two names under one owner less
// often than it should, which costs a signal, not a message.
// ---------------------------------------------------------------------------

import { isIP } from 'node:net';
import { domainToUnicode } from 'node:url';

const SECOND_LEVEL = new Set( [ 'com', 'co', 'net', 'org', 'gov', 'govt', 'edu', 'ac', 'sch', 'school', 'mil', 'id', 'asn', 'ne', 'or', 'go', 'gob', 'gouv', 'nom', 'ltd', 'plc', 'me' ] );

/** Domains anybody can have an address at. */
export const FREEMAIL = new Set( [ 'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'outlook.com.au', 'hotmail.co.uk', 'live.com.au', 'yahoo.com', 'yahoo.com.au', 'yahoo.co.uk', 'ymail.com', 'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'gmx.com', 'gmx.net', 'mail.com', 'proton.me', 'protonmail.com', 'zoho.com', 'yandex.com', 'yandex.ru', 'mail.ru', 'tutanota.com', 'bigpond.com', 'bigpond.net.au', 'optusnet.com.au' ] );

const clean = ( d ) => String( d ?? '' ).trim().toLowerCase().replace( /\.+$/, '' );

/** The registrable part of a host name: mail.shop.example.com.au is example.com.au. */
export function registrable( host ) {
  // A bare network address belongs to nobody by name: it is compared and shown whole.
  if ( isIP( clean( host ).replace( /^\[|\]$/g, '' ) ) ) return clean( host );
  const parts = clean( host ).split( '.' ).filter( Boolean );
  if ( parts.length <= 2 ) return parts.join( '.' );
  const take = parts.at( -1 ).length === 2 && SECOND_LEVEL.has( parts.at( -2 ) ) ? 3 : 2;
  return parts.slice( -take ).join( '.' );
}

/** The registered name without its suffix: example.com.au is example. */
export function nameLabel( host ) { return registrable( host ).split( '.' )[ 0 ] || ''; }

export function sameOwner( a, b ) { return !! a && !! b && registrable( a ) === registrable( b ); }

/** The domain of an address, or an empty string. */
export function domainOf( address ) {
  const at = String( address ?? '' ).lastIndexOf( '@' );
  return at < 0 ? '' : clean( String( address ).slice( at + 1 ) );
}

/** A link's scheme and host. scheme is null for a link that goes nowhere (an anchor), host is null when it has none (mailto). */
export function linkHost( href ) {
  const h = String( href ?? '' ).trim();
  if ( ! h || h.startsWith( '#' ) ) return { scheme: null, host: null };
  try {
    const u = new URL( /^www\./i.test( h ) ? `http://${ h }` : h.startsWith( '//' ) ? `https:${ h }` : h );
    const scheme = u.protocol.slice( 0, -1 );
    return { scheme, host: /^https?$/.test( scheme ) ? clean( u.hostname ) || null : null };
  } catch { return { scheme: 'unreadable', host: null }; }
}

// ---------------------------------------------------------------------------
// Lookalikes
// ---------------------------------------------------------------------------

/** Letters from other alphabets, accents and digits that pass for a Latin letter. */
const LOOKS_LIKE = Object.freeze( { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', ѕ: 's', і: 'i', ј: 'j', ԁ: 'd', ɡ: 'g', ո: 'n', ս: 'u', ν: 'v', ο: 'o', α: 'a', ρ: 'p', τ: 't', ι: 'i', κ: 'k', ı: 'i', ł: 'l', ø: 'o', '0': 'o', '1': 'l', '3': 'e', '5': 's', '7': 't' } );

/** What a name looks like to somebody reading quickly. */
export function skeleton( label ) {
  const u = domainToUnicode( clean( label ) ) || clean( label );
  return [ ...u.normalize( 'NFKD' ).replace( /[\u0300-\u036f]/g, '' ) ].map( ( c ) => LOOKS_LIKE[ c ] ?? c ).join( '' ).replace( /rn/g, 'm' ).replace( /vv/g, 'w' ).replace( /i/g, 'l' );
}

/** Edits between two names, a swap of neighbours counting as one; stops caring past `max`. */
export function editDistance( a, b, max = 3 ) {
  if ( Math.abs( a.length - b.length ) > max ) return max + 1;
  let before = null;
  let prev = Array.from( { length: b.length + 1 }, ( _, j ) => j );
  for ( let i = 1; i <= a.length; i++ ) {
    const row = [ i ];
    for ( let j = 1; j <= b.length; j++ ) {
      row[ j ] = Math.min( prev[ j ] + 1, row[ j - 1 ] + 1, prev[ j - 1 ] + ( a[ i - 1 ] === b[ j - 1 ] ? 0 : 1 ) );
      if ( before && a[ i - 1 ] === b[ j - 2 ] && a[ i - 2 ] === b[ j - 1 ] ) row[ j ] = Math.min( row[ j ], before[ j - 2 ] + 1 );
    }
    before = prev;
    prev = row;
  }
  return prev[ b.length ];
}

/** Words added to a real name to make a false one. */
const ADDED = new Set( [ 'help', 'secure', 'security', 'login', 'signin', 'logon', 'verify', 'verification', 'support', 'account', 'accounts', 'billing', 'update', 'updates', 'delivery', 'deliveries', 'parcel', 'parcels', 'tracking', 'track', 'redelivery',
  'refund', 'refunds', 'payment', 'payments', 'pay', 'invoice', 'service', 'services', 'customer', 'alert', 'alerts', 'notice', 'notification', 'confirm', 'auth', 'id', 'portal', 'online', 'safe', 'unlock', 'recovery', 'claim', 'reward', 'rewards', 'au', 'team', 'center', 'centre' ] );

/**
 * Whether a domain is dressed as one of the protected ones. `known` are the
 * brands' distinctive domains; `own` are the mailbox's own domain and its
 * allow list, whose names can be ordinary words, so for those only characters
 * that look alike count as a lookalike and the rest is one step milder.
 *
 * @param {string} host
 * @param {{ known: string[], own?: string[] }} protectedDomains  the real ones
 * @returns {{ kind: 'lookalike'|'near'|'contains', of: string, how: string }|null}  the strongest match
 */
export function lookalike( host, { known, own = [] } ) {
  const reg = registrable( host );
  if ( ! reg || [ ...known, ...own ].some( ( d ) => registrable( d ) === reg ) ) return null;
  const label = nameLabel( reg );
  const shown = domainToUnicode( label ) || label;
  const skel = skeleton( label );
  const whole = clean( host ).split( '.' );
  let best = null;
  const keep = ( kind, of, how ) => { const rank = { lookalike: 3, near: 2, contains: 1 }; if ( ! best || rank[ kind ] > rank[ best.kind ] ) best = { kind, of, how }; };
  for ( const [ d, brand ] of [ ...known.map( ( x ) => [ x, true ] ), ...own.map( ( x ) => [ x, false ] ) ] ) {
    const added = brand ? 'lookalike' : 'near';
    const real = registrable( d );
    const name = nameLabel( real );
    if ( name.length < 3 ) continue;
    if ( label === name ) {
      // The same name under another ending. A country's own ending may well be the same owner; a general one is not.
      if ( reg.split( '.' ).at( -1 ).length > 2 && name.length >= 4 ) keep( brand ? 'near' : 'contains', real, 'the same name under another ending' );
      continue;
    }
    if ( name.length >= 4 && skel === skeleton( name ) ) { keep( 'lookalike', real, 'characters that look alike' ); continue; }
    // The real name as a whole word of the registered name, or of a subdomain in front of somebody else's name.
    const words = shown.split( /[-_]/ );
    const rest = words.filter( ( w ) => w !== name );
    if ( rest.length < words.length ) {
      if ( rest.some( ( w ) => ADDED.has( w ) ) ) keep( added, real, `added words (${ rest.join( ', ' ) })` );
      else keep( 'contains', real, 'the name inside a longer one' );
      continue;
    }
    if ( name.length >= 5 && shown.startsWith( name ) && ADDED.has( shown.slice( name.length ) ) ) { keep( added, real, `added words (${ shown.slice( name.length ) })` ); continue; }
    if ( real.includes( '.' ) && clean( host ).startsWith( `${ real }.` ) ) { keep( 'lookalike', real, 'the real name put in front of another domain' ); continue; }
    if ( name.length >= 5 && whole.slice( 0, -2 ).includes( name ) ) { keep( 'contains', real, 'the name as a subdomain of another domain' ); continue; }
    if ( name.length >= 6 && editDistance( shown, name, 2 ) <= ( name.length >= 9 ? 2 : 1 ) ) keep( 'near', real, 'one or two letters different' );
  }
  return best;
}
