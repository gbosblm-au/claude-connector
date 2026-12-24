// src/mail/poller.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 C1, C4, C8, C10; Q1)
// ---------------------------------------------------------------------------
// The poll job. Once a minute it asks the gateway which mailboxes are due and
// reads those. The gateway decides when an account is due (its own interval,
// 5 to 60 minutes), leases it so two connectors cannot read it at once, and
// keeps the cursor, so this process can be restarted at any moment and holds
// nothing that would be lost. The accounts come fresh with every tick: one
// added in the client is read at the next.
//
// node-cron runs it, as it does utils/scheduler.js. With mail turned off, or
// the gateway's address or key unset, the job is not started, and the boot log
// says why. It needs nothing of its own to be set (v13.77.0).
// ---------------------------------------------------------------------------

import cron from 'node-cron';
import { log } from '../utils/logger.js';
import { mailSwitchedOff, openClient, openCredential, resealCredential } from './credentials.js';
import { dispatchSend } from './dispatch.js';
import { domainOf } from './domains.js';
import { MailError, errorCode } from './errors.js';
import { gatewayReady, mustCall } from './gatewayClient.js';
import { moveGmail, pollGmail } from './gmail.js';
import { pollImap } from './imap.js';
import { moveImap } from './imap-move.js';
import { forIngest } from './message.js';
import { pollMicrosoft } from './microsoft.js';
import { GOOGLE_AUTHSERV, MICROSOFT_AUTHSERV } from './authResults.js';
import { CLASSIFIER_VERSION, classify } from './tier0.js';

/** A poll that takes longer than this is given up; the gateway's lease is ten minutes. */
export const POLL_TIMEOUT_MS = 8 * 60_000;

/** The server whose sender checks count for this account: the user's setting, or the provider's own for a Google or Microsoft mailbox. */
export function trustedAuthserv( account ) {
  if ( account.provider === 'gmail' || /^imap\.(?:gmail|googlemail)\.com$/i.test( account.host || '' ) ) return GOOGLE_AUTHSERV;
  if ( account.provider === 'microsoft' ) return MICROSOFT_AUTHSERV;
  return account.rules?.trusted_authserv || null;
}

/**
 * v13.79.0: put held mail in Gmail's Spam folder, and released mail back, for
 * an account whose user turned that on. After the read, so what was just judged
 * goes too, and apart from it: a move that fails is not a mailbox that cannot
 * be read.
 *
 * v13.83.0: and in the Junk folder of a mailbox read over IMAP. Gmail is moved
 * in where Google allowed it, which the gateway knows; an IMAP mailbox where
 * this read found a Junk folder and a server that can move one message to it.
 */
async function moveHeld( account, secret, { call, junk, fetchImpl, connect } ) {
  const can = { gmail: account.can_move === true, imap: junk?.can_move === true };
  if ( can[ account.provider ] !== true ) return;
  try {
    const { moves } = await call( `/accounts/${ account.id }/moves/due`, {} );
    if ( ! moves.length ) return;
    const results = account.provider === 'imap' ? await moveImap( account, secret, moves, { connect } ) : await moveGmail( secret, moves, { fetchImpl } );
    if ( results.length ) await call( `/accounts/${ account.id }/moves/result`, { results } );
    log( 'info', `[mail] account ${ account.id }: ${ results.filter( ( r ) => r.ok ).length } of ${ moves.length } moves between the inbox and ${ account.provider === 'imap' ? 'Junk' : 'Spam' } made` );
  } catch ( err ) { log( 'warn', `[mail] account ${ account.id }: held mail was not moved (${ errorCode( err ) })` ); }
}

/** Read one account, hand each message to the gateway with its Tier 0 result, and report how it went. */
export async function pollAccount( account, { call = mustCall, readers = { imap: pollImap, gmail: pollGmail, microsoft: pollMicrosoft }, readerOpts = {} } = {} ) {
  const counts = { stored: 0, duplicate: 0 };
  const allow = ( account.contacts || [] ).filter( ( c ) => c.trust === 'allow' );
  const wanted = account.rules?.scope?.allowlist_only
    ? ( address ) => allow.some( ( c ) => ( c.entry_type === 'address' ? c.entry === address : domainOf( address ) === c.entry || domainOf( address ).endsWith( `.${ c.entry }` ) ) )
    : null;
  const seenNow = new Set();
  const onMessage = async ( m ) => {
    const ctx = await call( `/accounts/${ account.id }/context`, { senders: [ m.from.address ], refs: m.refs } );
    const result = classify( m, { mailbox: account.username, contacts: account.contacts || [], trustedAuthserv: trustedAuthserv( account ),
      seen: ctx.seen.includes( m.from.address ) || seenNow.has( m.from.address ), corresponded: ctx.corresponded.length > 0 } );
    seenNow.add( m.from.address );
    const r = await call( `/accounts/${ account.id }/ingest`, { message: forIngest( m, result, CLASSIFIER_VERSION ) } );
    counts[ r.stored ? 'stored' : 'duplicate' ]++;
  };
  let timer;
  // Microsoft's newer sign-in goes back with the result, whichever way the poll ended.
  let renewed = {};
  try {
    const reader = readers[ account.provider ];
    if ( ! reader ) throw new MailError( 'unknown_provider' );
    const secret = openCredential( account );
    const forMicrosoft = account.provider !== 'microsoft' ? {} : { client: openClient( account ), onRenewed: ( token ) => { renewed = { credential: { was: account.credential_ref, now: resealCredential( account, token ) } }; } };
    const late = new Promise( ( _, reject ) => { timer = setTimeout( () => reject( new MailError( 'poll_timeout' ) ), POLL_TIMEOUT_MS ); } );
    const r = await Promise.race( [ reader( account, secret, { onMessage, wanted, ...forMicrosoft, ...readerOpts } ), late ] );
    await call( `/accounts/${ account.id }/poll-result`, { ok: true, cursor: r.cursor, ...( r.junk ? { junk: r.junk } : {} ), ...renewed } );
    await moveHeld( account, secret, { call, junk: r.junk, fetchImpl: readerOpts.fetchImpl, connect: readerOpts.connect } );
    if ( counts.stored || r.more ) log( 'info', `[mail] account ${ account.id }: ${ counts.stored } new, ${ counts.duplicate } already held, ${ r.skipped } out of scope${ r.more ? ', more waiting' : '' }` );
    return { ok: true, ...counts, skipped: r.skipped, more: r.more };
  } catch ( err ) {
    const code = errorCode( err );
    // The code only: a mail server's own words can hold a user name.
    log( 'warn', `[mail] account ${ account.id }: not read (${ code })` );
    await call( `/accounts/${ account.id }/poll-result`, { ok: false, error_code: code, ...renewed } ).catch( ( e ) => log( 'warn', `[mail] account ${ account.id }: the failure could not be reported (${ errorCode( e ) })` ) );
    return { ok: false, error: code, ...counts };
  } finally { clearTimeout( timer ); }
}

let running = false;

/** One tick: the due accounts, then the due digests. Never two at once in this process. */
export async function mailTick( opts = {} ) {
  if ( running ) return { skipped: true };
  running = true;
  const call = opts.call || mustCall;
  try {
    const { accounts } = await call( '/accounts/due', { limit: 10 } );
    // Four at a time: a slow server holds up its own mailbox and at most its lane.
    const queue = [ ...accounts ];
    const results = [];
    await Promise.all( Array.from( { length: Math.min( 4, queue.length ) }, async () => { while ( queue.length ) results.push( await pollAccount( queue.shift(), opts ) ); } ) );
    const { send_ids: digests } = await call( '/digests/due', {} );
    const sent = [];
    for ( const id of digests ) sent.push( await ( opts.dispatch || dispatchSend )( id ) );
    return { accounts: results, digests: sent };
  } catch ( err ) {
    log( 'warn', `[mail] tick: ${ errorCode( err ) }` );
    return { error: errorCode( err ) };
  } finally { running = false; }
}

let task = null;

/** Start the job, once. @returns {boolean} whether it runs */
export function startMailPoller() {
  if ( task ) return true;
  const gw = gatewayReady();
  if ( mailSwitchedOff() || ! gw.configured ) {
    log( 'info', `Mail: off (${ mailSwitchedOff() ? 'MAIL_ENABLED' : `not set: ${ gw.missing.join( ', ' ) }` })` );
    return false;
  }
  task = cron.schedule( '* * * * *', () => { mailTick(); } );
  log( 'info', 'Mail: on. Mailboxes are read when the gateway says they are due.' );
  return true;
}

export function stopMailPoller() {
  if ( task ) task.stop();
  task = null;
}
