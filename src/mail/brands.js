// src/mail/brands.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 section 5 items 2, 3, 8)
// ---------------------------------------------------------------------------
// The names scam mail borrows, and the domains their owners use. Only a
// message that claims one of these names is compared with this list, so a name
// that is missing costs a signal and a sender that is not here is unaffected.
//
// `common` marks a name that is also an ordinary word or a short acronym: it
// counts as a claim only as the whole name, or with a business word after it.
// An owner's domain that is missing here would make its mail look borrowed:
// put that domain on the account's allow list, and add it here.
// ---------------------------------------------------------------------------

export const BRANDS = Object.freeze( [
  { name: 'Australia Post', also: [ 'AusPost' ], domains: [ 'auspost.com.au' ] },
  { name: 'myGov', also: [], domains: [ 'my.gov.au', 'mygov.au', 'servicesaustralia.gov.au' ] },
  { name: 'Services Australia', also: [ 'Centrelink', 'Medicare' ], domains: [ 'servicesaustralia.gov.au', 'my.gov.au', 'humanservices.gov.au', 'medicare.gov' ] },
  { name: 'Australian Taxation Office', also: [ 'Australian Tax Office' ], domains: [ 'ato.gov.au' ] },
  { name: 'ATO', also: [], domains: [ 'ato.gov.au' ], common: true },
  { name: 'Commonwealth Bank', also: [ 'CommBank', 'NetBank' ], domains: [ 'commbank.com.au', 'cba.com.au' ] },
  { name: 'Westpac', also: [], domains: [ 'westpac.com.au', 'westpac.co.nz' ] },
  { name: 'National Australia Bank', also: [], domains: [ 'nab.com.au' ] },
  { name: 'NAB', also: [], domains: [ 'nab.com.au' ], common: true },
  { name: 'ANZ', also: [], domains: [ 'anz.com', 'anz.com.au', 'anz.co.nz' ], common: true },
  { name: 'Bendigo Bank', also: [], domains: [ 'bendigobank.com.au' ] },
  { name: 'Telstra', also: [], domains: [ 'telstra.com', 'telstra.com.au', 'bigpond.com' ] },
  { name: 'Optus', also: [], domains: [ 'optus.com.au', 'optusnet.com.au' ] },
  { name: 'Linkt', also: [], domains: [ 'linkt.com.au', 'transurban.com' ] },
  { name: 'PayPal', also: [], domains: [ 'paypal.com', 'paypal.com.au', 'paypal.co.uk' ] },
  { name: 'Netflix', also: [], domains: [ 'netflix.com' ] },
  { name: 'Microsoft', also: [ 'Office 365', 'Microsoft 365' ], domains: [ 'microsoft.com', 'microsoftonline.com', 'office.com', 'office365.com', 'live.com', 'outlook.com', 'sharepointonline.com', 'sharepoint.com', 'windows.com', 'azure.com', 'linkedin.com', 'github.com' ] },
  { name: 'Google', also: [], domains: [ 'google.com', 'google.com.au', 'googlemail.com', 'youtube.com', 'gmail.com', 'withgoogle.com' ], common: true },
  { name: 'Apple', also: [ 'iCloud' ], domains: [ 'apple.com', 'icloud.com' ], common: true },
  { name: 'Amazon', also: [], domains: [ 'amazon.com', 'amazon.com.au', 'amazon.co.uk', 'amazonses.com', 'amazonaws.com', 'aboutamazon.com', 'amazon.de', 'amazon.jobs' ], common: true },
  { name: 'Facebook', also: [ 'Instagram', 'WhatsApp' ], domains: [ 'facebook.com', 'facebookmail.com', 'fb.com', 'meta.com', 'metamail.com', 'instagram.com', 'whatsapp.com' ] },
  { name: 'LinkedIn', also: [], domains: [ 'linkedin.com' ] },
  { name: 'eBay', also: [], domains: [ 'ebay.com', 'ebay.com.au', 'ebay.co.uk' ] },
  { name: 'DHL', also: [], domains: [ 'dhl.com', 'dhl.de' ], common: true },
  { name: 'FedEx', also: [], domains: [ 'fedex.com' ] },
  { name: 'DocuSign', also: [], domains: [ 'docusign.com', 'docusign.net' ] },
  { name: 'Dropbox', also: [], domains: [ 'dropbox.com', 'dropboxmail.com' ] },
  { name: 'Coinbase', also: [], domains: [ 'coinbase.com' ] },
  { name: 'Binance', also: [], domains: [ 'binance.com' ] },
  { name: 'McAfee', also: [], domains: [ 'mcafee.com' ] },
] );

const BUSINESS = '(?:support|accounts?|security|id|billing|team|delivery|pay|payments?|store|service|services|customer service|help ?desk|help|online|bank|bank australia|australia|express|notifications?|alerts?|refunds?|prime|cloud|web services|parcels?|tracking)';
const words = ( s ) => String( s ?? '' ).toLowerCase().normalize( 'NFKD' ).replace( /[\u0300-\u036f]/g, '' ).replace( /[^a-z0-9]+/g, ' ' ).trim();

const CLAIMS = BRANDS.map( ( b ) => {
  const names = [ b.name, ...b.also ].map( words );
  const any = `(?:${ names.join( '|' ) })`;
  return { brand: b, whole: new RegExp( `^(?:the )?${ any }(?: ${ BUSINESS }){0,3}$` ), inside: b.common ? null : new RegExp( `(?:^| )${ any }(?: |$)` ) };
} );

/** The brand a display name claims to be, or null. */
export function brandInName( name ) {
  const n = words( name );
  return n ? CLAIMS.find( ( c ) => c.whole.test( n ) || ( c.inside && c.inside.test( n ) ) )?.brand ?? null : null;
}

/** The brand a message is headed as: its first line is the brand's name, not merely a mention of it. */
export function brandInHeading( text ) {
  const first = String( text ?? '' ).split( '\n' ).map( ( l ) => l.replace( /\[image: ([^\]]*)\]/g, '$1' ).replace( /\[link: [^\]]*\]/g, '' ).replace( /\blogo\b/gi, '' ).trim() ).find( Boolean ) || '';
  const n = words( first );
  return n && n.length <= 60 ? CLAIMS.find( ( c ) => c.whole.test( n ) )?.brand ?? null : null;
}

/**
 * The domains worth imitating, for lookalike comparison. Their names are
 * distinctive: a domain such as live.com or office.com is left out, because
 * its name is an ordinary word and half the internet would resemble it.
 */
export const DISTINCTIVE_DOMAINS = Object.freeze( [ 'auspost.com.au', 'mygov.au', 'servicesaustralia.gov.au', 'ato.gov.au', 'commbank.com.au', 'westpac.com.au', 'nab.com.au', 'anz.com', 'bendigobank.com.au', 'telstra.com', 'optus.com.au', 'linkt.com.au',
  'paypal.com', 'netflix.com', 'microsoft.com', 'google.com', 'apple.com', 'icloud.com', 'amazon.com', 'facebook.com', 'instagram.com', 'whatsapp.com', 'linkedin.com', 'ebay.com', 'dhl.com', 'fedex.com', 'docusign.com', 'dropbox.com', 'coinbase.com', 'binance.com', 'mcafee.com' ] );

/** Every domain a listed owner uses: none of these is a lookalike of another. */
export const BRAND_DOMAINS = Object.freeze( [ ...new Set( BRANDS.flatMap( ( b ) => b.domains ) ) ] );
