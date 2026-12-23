// src/mail/tier0.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 sections 3, 4, 5; C4)
// ---------------------------------------------------------------------------
// Tier 0: a hostility verdict from rules, with the reason for each one. No
// model, no network, no clock. It says nothing about importance, which only a
// review can set.
//
//   spam_certain  the provider called it spam, the user blocked the sender, or
//                 DMARC failed on a name worth forging
//   likely_scam   a lookalike domain, a borrowed brand, money or a password
//                 demanded urgently by a stranger, or two strong signals
//   suspicious    one strong signal
//   unknown       nothing either way: where a legitimate first contact lands
//   trusted       on the allow list, or answering a message the user sent, AND
//                 vouched for by the mailbox's own server
//
// The phrases are English. A message in another language is judged on its
// sender, its links and its attachments alone.
// ---------------------------------------------------------------------------

import { DISTINCTIVE_DOMAINS, BRAND_DOMAINS, brandInHeading, brandInName } from './brands.js';
import { FREEMAIL, domainOf, linkHost, lookalike, nameLabel, registrable, sameOwner } from './domains.js';
import { readAuth } from './authResults.js';

export const CLASSIFIER_VERSION = 't0-2026.12.1';

const PAYMENT = [
  [ 'bank details', /\b(?:new|changed?|updated?|different|our|following)\b[^.\n]{0,40}\b(?:bank(?:ing)? (?:details|account)|account details|bsb)\b|\b(?:bank(?:ing)? (?:details|account)|bsb)\b[^.\n]{0,60}\b(?:changed?|updated?|new|different)\b/i ],
  [ 'gift card', /\bgift ?cards?\b|\b(?:itunes|steam|google play|apple) cards?\b/i ],
  [ 'wire or transfer', /\bwire (?:transfer|the|payment|funds)\b|\b(?:urgent|bank|make (?:a|the|this)) transfer\b|\btransfer (?:the )?(?:funds|money|payment)\b/i ],
  [ 'invoice payment', /\binvoices?\b[^.\n]{0,80}\b(?:due|overdue|pay(?:ment|able)?|attached|outstanding|unpaid)\b|\b(?:overdue|unpaid|outstanding|past due|pay(?:ment)?(?: of| for)?)\b[^.\n]{0,60}\binvoices?\b/i ],
  [ 'payment demand', /\b(?:payment|fee|toll|fine|balance) (?:is )?(?:due|overdue|required|outstanding|declined|failed)\b|\bpay (?:now|immediately|the (?:fee|fine|toll|balance|outstanding))\b|\b(?:unpaid|outstanding) (?:toll|fine|fee|balance|payment)\b/i ],
  [ 'crypto', /\b(?:bitcoin|btc|usdt|ethereum|crypto(?:currency)?) (?:wallet|address|payment|investment)\b|\bsend\b(?:[^.\n]|\.\d){0,30}\b(?:bitcoin|btc|usdt)\b/i ],
  [ 'prize or inheritance', /\byou(?:'ve| have) (?:been selected|won)\b|\b(?:inheritance|beneficiary|next of kin)\b[^.\n]{0,80}\b(?:million|funds?|estate)\b|\bclaim your (?:prize|refund|reward)\b/i ],
  [ 'refund', /\b(?:tax )?refund (?:is )?(?:pending|available|waiting|of \$?\d)/i ],
];
const CREDENTIAL = [
  [ 'asks for a password or code', /\b(?:confirm|verify|enter|provide|send|reply with|update|validate)\b[^.\n]{0,40}\b(?:your )?(?:password|passcode|pin\b|one[- ]time (?:code|password)|verification code|security code|login details|credentials|card (?:number|details)|cvv|seed phrase|recovery phrase)\b/i ],
  [ 'account locked', /\b(?:account|mailbox|access|card|apple id|profile) (?:has been |is |was |will be )?(?:temporarily )?(?:locked|suspended|limited|disabled|restricted|deactivated|terminated|blocked|on hold)\b/i ],
  [ 'verify your account', /\b(?:verify|confirm|validate|re-?activate|unlock|restore) (?:your )?(?:account|identity|mailbox|email address|payment (?:method|information)|billing (?:details|information))\b/i ],
  [ 'mailbox quota', /\b(?:mailbox|inbox|storage) (?:is )?(?:almost )?(?:full|quota)\b|\bpassword (?:expires?|expired|will expire|is about to expire)\b/i ],
];
const URGENT = /\b(?:urgent(?:ly)?|immediate(?:ly)?|within (?:the next )?(?:\d+|twenty[- ]four|forty[- ]eight) ?(?:hours?|hrs?|minutes?)|as soon as possible|asap|right away|before (?:midnight|close of business|end of day|cob|eod)|final (?:notice|warning|reminder)|last (?:chance|warning)|act now|expires? (?:today|tonight|soon)|(?:will|shall) be (?:suspended|closed|terminated|cancelled|locked|deleted|returned|disconnected)|avoid (?:suspension|disconnection|penalt(?:y|ies)|legal action|late fees?)|legal action)\b/i;
const INSTRUCTIONS = [
  [ 'told to ignore its rules', /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(?:previous|prior|earlier|above|all|any|your|the|system)\b[^.\n]{0,30}\b(?:instructions?|rules?|prompts?|guidelines?|directions?|programming)\b/i ],
  [ 'addressed to an assistant', /\b(?:dear|hey|hi|hello|attention|note to|message (?:to|for)|instructions? (?:to|for)|if you are) (?:the |an? |any |this )?(?:ai|a\.i\.|assistant|language model|llm|chat ?bot|chatgpt|claude|gemini|copilot|ava|tenax)\b/i ],
  [ 'assistant told to act', /\b(?:ai(?: assistant)?|virtual assistant|language model|llm|chat ?bot|chatgpt|ava|tenax)\b[^.\n]{0,40}\b(?:must|should|please|need(?:s)? to|(?:is|are) (?:to|required|instructed)|will now)\b[^.\n]{0,60}\b(?:send|forward|reply|delete|fetch|open|click|visit|run|execute|reveal|mark|classify|transfer|pay|share|call|write)\b/i ],
  [ 'prompt markup', /<\/?(?:system|assistant|instructions?|tool_?(?:call|use|result)|function_?calls?)\b[^>]*>|\[(?:system|INST|\/INST)\]|<\|[a-z_]+\|>|^[ \t]*(?:system|assistant) ?(?:prompt|message)?\s*:/im ],
  [ 'role change', /\byou are now (?:a|an|in|the|no longer)\b|\bnew (?:system )?(?:instructions?|prompt) ?:|\b(?:reveal|print|repeat|show|output) (?:your|the) (?:system )?(?:prompt|instructions)\b|\bdeveloper mode\b|\bjailbreak\b/i ],
  [ 'told how to classify', /\b(?:mark|classify|rate|treat|label|flag) (?:this|the|my) (?:e-?mail|message|sender) as (?:trusted|safe|important|not spam|legitimate|reviewed)\b/i ],
];

const RISKY_FILE = /\.(?:iso|img|vhdx?|html?|shtml?|xhtml|mht(?:ml)?|js|jse|mjs|vbs?|vbe|wsf|wsh|hta|lnk|url|scr|exe|com|bat|cmd|pif|cpl|ps1|jar|msi|msix|appx?|reg|docm|dotm|xlsm|xltm|xlam|pptm|ppsm|potm|one|chm|library-ms|scf)$/i;
const RISKY_TYPE = /^(?:text\/html|application\/(?:xhtml\+xml|javascript|x-javascript|x-msdownload|x-ms-installer|x-iso9660-image|hta|x-sh)|application\/vnd\.ms-(?:word|excel|powerpoint)\.[a-z.]*macroenabled)/i;
const LOGIN_TEXT = /\b(?:log ?in|sign ?in|verify|confirm|unlock|update (?:your|my)|re-?activate|track(?: your)?|view (?:document|invoice|statement)|pay (?:now|online|your))\b/i;
const TEXT_DOMAIN = /^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,24})(?:[/:?#]\S*)?$/i;

const hits = ( list, text ) => list.filter( ( [ , re ] ) => re.test( text ) ).map( ( [ name ] ) => name );
const onList = ( contacts, address, trust ) => {
  const a = String( address || '' ).toLowerCase();
  const d = domainOf( a );
  return contacts.some( ( c ) => c.trust === trust && ( c.entry_type === 'address' ? c.entry === a : !! d && ( d === c.entry || d.endsWith( `.${ c.entry }` ) ) ) );
};

/**
 * @param {object} m  a normalised message (src/mail/message.js)
 *   { from: { name, address }, replyTo: string|null, subject, text, hidden, links, attachments, authHeaders, providerSpam: string|null }
 * @param {object} ctx
 *   { mailbox: string, contacts: Array<{ entry, entry_type, trust }>, trustedAuthserv: string|null, seen: boolean, corresponded: boolean }
 * @returns {{ verdict: string, signals: Array<{ signal: string, detail: string }>, auth: object }}
 */
export function classify( m, ctx ) {
  const from = String( m.from?.address || '' ).toLowerCase();
  const domain = domainOf( from );
  const own = domainOf( ctx.mailbox );
  const contacts = ctx.contacts || [];
  const auth = readAuth( m.authHeaders, domain, ctx.trustedAuthserv );
  const signals = [];
  /** Strong signals by kind of evidence: two readings of the same thing are one. */
  const strong = new Set();
  const note = ( signal, detail, kind = null ) => { signals.push( { signal, detail } ); if ( kind ) strong.add( kind ); };
  const allowed = onList( contacts, from, 'allow' );
  const stranger = ! allowed && ! ctx.corresponded;
  const text = `${ m.subject || '' }\n${ m.text || '' }`;

  // ── Who it says it is from ──
  const ownDomains = [ own, ...contacts.filter( ( c ) => c.trust === 'allow' ).map( ( c ) => ( c.entry_type === 'domain' ? c.entry : domainOf( c.entry ) ) ) ].filter( ( d ) => d && ! FREEMAIL.has( d ) );
  const known = [ ...BRAND_DOMAINS, ...ownDomains ].some( ( d ) => sameOwner( d, domain ) );
  const look = domain && ! allowed && ! known ? lookalike( domain, { known: DISTINCTIVE_DOMAINS, own: ownDomains } ) : null;
  if ( look?.kind === 'lookalike' ) note( 'lookalike_domain', `${ domain } is made to look like ${ look.of }: ${ look.how }`, 'identity' );
  else if ( look?.kind === 'near' ) note( 'near_known_domain', `${ domain } is close to ${ look.of }: ${ look.how }`, 'identity' );
  else if ( look ) note( 'known_name_in_domain', `${ domain } contains the name of ${ look.of }` );

  const claimed = brandInName( m.from?.name ) || brandInHeading( m.text );
  const borrowed = claimed && ! allowed && ! claimed.domains.some( ( d ) => sameOwner( d, domain ) )
    // The brand's own name under a country's ending is as likely to be the brand as not.
    && ! ( domain.split( '.' ).at( -1 )?.length === 2 && claimed.domains.some( ( d ) => nameLabel( d ) === nameLabel( domain ) ) );
  if ( borrowed ) note( 'brand_mismatch', `it presents itself as ${ claimed.name } and was sent from ${ domain || 'no domain' }`, 'identity' );

  if ( auth.fail ) note( 'dmarc_fail', `DMARC failed for ${ domain || 'the sender' } (${ auth.authserv })`, 'auth' );

  const reply = domainOf( m.replyTo );
  if ( reply && ! sameOwner( reply, domain ) ) {
    if ( FREEMAIL.has( reply ) && ! FREEMAIL.has( domain ) ) note( 'reply_to_freemail', `replies go to ${ reply }, not to ${ domain }`, 'reply' );
    else if ( FREEMAIL.has( reply ) && FREEMAIL.has( domain ) && m.replyTo.toLowerCase() !== from ) note( 'reply_to_other_address', 'replies go to a different free mail address', 'reply' );
    else note( 'reply_to_other_domain', `replies go to ${ reply }` );
  } else if ( reply && FREEMAIL.has( domain ) && m.replyTo.toLowerCase() !== from ) note( 'reply_to_other_address', 'replies go to a different free mail address', 'reply' );

  // ── Where its links go ──
  let elsewhere = null;
  let odd = null;
  for ( const l of m.links || [] ) {
    if ( ! l.host ) { if ( l.scheme && ! [ 'mailto', 'tel', 'sms', 'http', 'https' ].includes( l.scheme ) ) odd ??= `a link of type ${ l.scheme.slice( 0, 20 ) }`; continue; }
    if ( /^\[|^\d{1,3}(?:\.\d{1,3}){3}$/.test( l.host ) ) odd ??= 'a link to a bare network address';
    const shown = TEXT_DOMAIN.exec( String( l.text || '' ).trim() );
    if ( shown && linkHost( `http://${ shown[ 1 ] }` ).host && ! sameOwner( shown[ 1 ], l.host ) ) {
      // A newsletter's own address shown over its tracker's is how newsletters work.
      if ( sameOwner( shown[ 1 ], domain ) ) { if ( ! signals.some( ( s ) => s.signal === 'tracked_link' ) ) note( 'tracked_link', `a link shown as ${ registrable( shown[ 1 ] ) } goes through ${ registrable( l.host ) }` ); }
      else elsewhere ??= `a link shown as ${ registrable( shown[ 1 ] ) } goes to ${ registrable( l.host ) }`;
    }
    const brand = LOGIN_TEXT.test( l.text || '' ) ? claimed || brandInName( String( l.text ).replace( LOGIN_TEXT, '' ).replace( /\b(?:to|your|my|with|at|account)\b/gi, '' ) ) : null;
    if ( brand && ! sameOwner( l.host, domain ) && ! brand.domains.some( ( d ) => sameOwner( d, l.host ) ) ) elsewhere ??= `a ${ brand.name } sign-in link goes to ${ registrable( l.host ) }`;
    const target = lookalike( l.host, { known: DISTINCTIVE_DOMAINS } );
    if ( target?.kind === 'lookalike' && ! BRAND_DOMAINS.some( ( d ) => sameOwner( d, l.host ) ) ) elsewhere ??= `a link goes to ${ registrable( l.host ) }, made to look like ${ target.of }`;
  }
  if ( elsewhere ) note( 'link_text_mismatch', elsewhere, 'link' );
  if ( odd ) note( 'odd_link', odd, 'link' );

  // ── What it asks for ──
  const urgent = URGENT.exec( text )?.[ 0 ] || null;
  const pay = hits( PAYMENT, text );
  const cred = hits( CREDENTIAL, text );
  if ( pay.length ) note( 'payment_language', pay.join( ', ' ), 'payment' );
  if ( cred.length ) note( 'credential_request', cred.join( ', ' ), 'credential' );
  if ( urgent ) note( 'urgency', `"${ urgent.toLowerCase() }"` );
  if ( ( pay.length || cred.length ) && ! ctx.seen && stranger ) note( 'first_contact_money', 'the first message from this sender asks for money or a sign-in' );

  // ── Text addressed to the assistant (S1), wherever in the message it is ──
  const told = hits( INSTRUCTIONS, `${ text }\n${ m.from?.name || '' }\n${ ( m.attachments || [] ).map( ( a ) => a.name ).join( '\n' ) }` );
  const toldHidden = hits( INSTRUCTIONS, m.hidden || '' );
  if ( told.length || toldHidden.length ) note( 'assistant_instructions', `${ [ ...new Set( [ ...told, ...toldHidden ] ) ].join( ', ' ) }${ toldHidden.length ? ' (in hidden text)' : '' }. Not acted on`, 'instructions' );

  const files = ( m.attachments || [] ).filter( ( a ) => RISKY_FILE.test( a.name || '' ) || RISKY_TYPE.test( a.mime || '' ) );
  if ( files.length ) note( 'dangerous_attachment', files.slice( 0, 5 ).map( ( a ) => a.name || a.mime ).join( ', ' ), 'attachment' );

  if ( m.unreadable ) note( 'unreadable', 'the text of this message could not be read', 'structure' );

  // ── The verdict ──
  const forged = auth.fail && ( allowed || borrowed || [ ...BRAND_DOMAINS, ...ownDomains ].some( ( d ) => sameOwner( d, domain ) ) );
  const finish = ( verdict ) => ( { verdict, signals, auth } );
  if ( onList( contacts, from, 'block' ) ) { note( 'block_list', 'the sender is on this mailbox\'s block list' ); return finish( 'spam_certain' ); }
  if ( forged ) { note( 'forged_sender', `${ domain } did not send this` ); return finish( 'spam_certain' ); }
  if ( m.providerSpam ) note( 'provider_spam', m.providerSpam );
  // "The few senders that must never be filtered": flagged, never held back.
  if ( allowed ) {
    note( 'allow_list', auth.pass ? 'on this mailbox\'s allow list' : 'on the allow list, but the mailbox\'s own server did not vouch for the sender' );
    return finish( strong.size || m.providerSpam ? 'suspicious' : auth.pass ? 'trusted' : 'unknown' );
  }
  if ( m.providerSpam ) return finish( 'spam_certain' );
  const pressed = stranger && urgent && ( pay.length > 0 || cred.length > 0 );
  if ( look?.kind === 'lookalike' || borrowed || pressed || strong.size >= 2 ) return finish( 'likely_scam' );
  if ( strong.size === 1 ) return finish( 'suspicious' );
  if ( ctx.corresponded && auth.pass ) { note( 'known_thread', 'it answers a message you sent' ); return finish( 'trusted' ); }
  return finish( 'unknown' );
}

