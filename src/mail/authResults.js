// src/mail/authResults.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 section 5 item 1)
// ---------------------------------------------------------------------------
// The provider's SPF, DKIM and DMARC results, read from the header it wrote.
// Nothing is checked again here.
//
// Anybody can write an Authentication-Results header into a message they send.
// So a pass counts only from the server known to have written it: Google for a
// Google mailbox, or the server name the user set on the account. From any
// other server the results are kept and shown, a failure still counts against
// the message (nobody forges their own failure), and a pass proves nothing.
// ---------------------------------------------------------------------------

import { sameOwner } from './domains.js';

export const GOOGLE_AUTHSERV = 'mx.google.com';
/**
 * v13.78.0. Microsoft writes its header without a server name. For a Microsoft
 * mailbox the one header without a name is Microsoft's own; when there are two,
 * one came with the message and nothing says which, so neither is believed.
 * The space keeps this from being a name a user could set or a server could have.
 */
export const MICROSOFT_AUTHSERV = 'Microsoft (unnamed)';

/** Comments out of a header value, nested ones included. */
function withoutComments( v ) {
  let depth = 0;
  let out = '';
  for ( const c of String( v ) ) {
    if ( c === '(' ) { depth++; continue; }
    if ( c === ')' ) { if ( depth ) depth--; continue; }
    if ( ! depth ) out += c;
  }
  return out;
}

/** One header: who wrote it, and each method's result with its properties. */
export function parseAuthResults( value ) {
  const parts = withoutComments( String( value ?? '' ).slice( 0, 8000 ) ).split( ';' ).map( ( p ) => p.replace( /\s+/g, ' ' ).trim() ).filter( Boolean );
  // A header may start with its first result: it has no server name then.
  const authserv = /^(?:spf|dkim|dmarc|compauth|arc)\s*=/i.test( parts[ 0 ] || '' ) ? '' : ( parts.shift() || '' ).split( ' ' )[ 0 ].toLowerCase();
  const methods = [];
  for ( const p of parts.slice( 0, 30 ) ) {
    const m = /^(spf|dkim|dmarc)\s*=\s*([a-z]+)/i.exec( p );
    if ( ! m ) continue;
    const props = {};
    for ( const x of p.slice( m[ 0 ].length ).matchAll( /([a-z]+\.[a-z-]+|policy|action)\s*=\s*"?([^\s"]+)"?/gi ) ) props[ x[ 1 ].toLowerCase() ] = x[ 2 ].toLowerCase();
    methods.push( { method: m[ 1 ].toLowerCase(), result: m[ 2 ].toLowerCase(), props } );
  }
  return { authserv, methods };
}

const hostPart = ( v ) => String( v || '' ).replace( /^.*@/, '' );

/**
 * @param {string[]} headers   every Authentication-Results value, topmost first
 * @param {string} fromDomain
 * @param {string|null} trustedAuthserv
 * @returns {{ verified: boolean, authserv: string|null, spf: string|null, dkim: string|null, dmarc: string|null, pass: boolean, fail: boolean, note: string }}
 *   pass: the visible sender's domain is vouched for by the trusted server. fail: DMARC failed, whoever says so.
 */
export function readAuth( headers, fromDomain, trustedAuthserv ) {
  const all = ( headers || [] ).map( parseAuthResults ).filter( ( h ) => h.authserv || h.methods.length );
  const trusted = String( trustedAuthserv || '' ).toLowerCase();
  const unnamed = all.filter( ( h ) => ! h.authserv );
  // The topmost header from the trusted server is its own: it writes above whatever arrived.
  const own = trustedAuthserv === MICROSOFT_AUTHSERV ? ( unnamed.length === 1 ? unnamed[ 0 ] : null ) : trusted ? all.find( ( h ) => h.authserv === trusted ) : null;
  const use = own || all[ 0 ];
  if ( ! use ) return { verified: false, authserv: null, spf: null, dkim: null, dmarc: null, pass: false, fail: false, note: 'The mail server recorded no sender checks.' };
  const best = ( name ) => { const r = use.methods.filter( ( m ) => m.method === name ).map( ( m ) => m.result ); return r.includes( 'pass' ) ? 'pass' : r[ 0 ] ?? null; };
  const dmarc = best( 'dmarc' );
  const aligned = use.methods.some( ( m ) => m.result === 'pass' && ( ( m.method === 'dkim' && sameOwner( hostPart( m.props[ 'header.d' ] || m.props[ 'header.i' ] ), fromDomain ) )
    || ( m.method === 'spf' && sameOwner( hostPart( m.props[ 'smtp.mailfrom' ] ), fromDomain ) ) ) );
  return {
    verified: !! own, authserv: use.authserv.slice( 0, 253 ) || null, spf: best( 'spf' ), dkim: best( 'dkim' ), dmarc,
    pass: !! own && ( dmarc === 'pass' || ( dmarc !== 'fail' && aligned ) ),
    fail: dmarc === 'fail',
    note: own ? 'Checked by your mail provider.' : ! use.authserv ? 'Reported by a server that did not give its name.' : `Reported by ${ use.authserv.slice( 0, 120 ) }, which is not set as this mailbox's own server.`,
  };
}
