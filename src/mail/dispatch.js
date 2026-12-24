// src/mail/dispatch.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 C9, SEND1 to SEND5)
// ---------------------------------------------------------------------------
// Sending one confirmed message. This service is given a number. It asks the
// gateway for that send, and the gateway hands it over only if the user's
// switch is on, the account allows sending and is out of the sandbox, and a
// confirmation of this exact text is recorded; the same statement marks it
// taken, so it can be taken once. The gates are read again here before
// anything leaves.
//
// It is never retried. If it is not known whether a server took a message, the
// record says that, and the user decides.
//
// utils/email.js is not used: it sends from one address set by environment
// variables, with no switch and no confirmation.
// ---------------------------------------------------------------------------

import SMTPConnection from 'nodemailer/lib/smtp-connection/index.js';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { log } from '../utils/logger.js';
import { resolveAndValidateHost } from '../utils/safeFetch.js';
import { openClient, openCredential } from './credentials.js';
import { MailError, errorCode } from './errors.js';
import { callGateway } from './gatewayClient.js';
import { sendGmail } from './gmail.js';
import { sendMicrosoft } from './microsoft.js';

const ADDRESS = /^[^\s@<>"(),:;\\[\]]{1,64}@[a-z0-9.-]{1,253}$/i;

/** The gates, read from what the gateway handed over. Anything not exactly right is a refusal. */
export function gatesOpen( send ) {
  const g = send?.gates || {};
  const c = send?.confirmation || {};
  return g.switch_on === true && g.account_allows === true && g.sandbox === false && g.confirmed === true
    && !! send.confirmed_at && [ 'user_live_session', 'standing_digest_opt_in' ].includes( c.kind ) && !! send.draft_sha256 && c.draft_sha256 === send.draft_sha256
    && ( c.kind === 'standing_digest_opt_in' ) === ( send.kind === 'system_digest' )
    && Array.isArray( send.to_addrs ) && send.to_addrs.length > 0 && send.to_addrs.length <= 20 && send.to_addrs.every( ( a ) => ADDRESS.test( a ) );
}

/** The message to send: plain text, these recipients, nothing attached, and nothing quoted. */
function compose( send, account ) {
  const answers = send.source_ref?.rfc_message_id;
  const ref = /^<[^<>\s]+>$/.test( answers || '' ) ? answers : undefined;
  return {
    from: account.username, to: send.to_addrs, subject: String( send.subject || '' ).replace( /[\r\n]+/g, ' ' ), text: send.draft_body, messageId: send.rfc_message_id,
    ...( ref ? { inReplyTo: ref, references: ref } : {} ),
    ...( send.kind === 'system_digest' ? { headers: { 'Auto-Submitted': 'auto-generated', 'X-Tenax-Message': 'system-digest' } } : {} ),
    disableFileAccess: true, disableUrlAccess: true,
  };
}

/**
 * One message over SMTP, step by step rather than through a transport: a
 * dropped connection reads the same to nodemailer at any point, and whether
 * the message had been offered yet is exactly what has to be known.
 */
async function sendSmtp( account, secret, { to, raw, messageId }, connect ) {
  if ( ! account.smtp_host ) throw new MailError( 'no_outgoing_server' );
  const { address } = connect || await resolveAndValidateHost( account.smtp_host );
  const smtp = new SMTPConnection( {
    host: address, port: connect?.port ?? account.smtp_port, secure: account.smtp_port === 465 || connect?.implicitTls === true, requireTLS: true,
    tls: { ...( connect?.tls || {} ), servername: account.smtp_host, minVersion: 'TLSv1.2' }, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 40_000,
  } );
  let fail;
  const dropped = new Promise( ( _, reject ) => { fail = reject; } );
  dropped.catch( () => {} );
  smtp.on( 'error', ( err ) => fail( err ) );
  smtp.on( 'end', () => fail( Object.assign( new Error( 'closed' ), { code: 'ECONNECTION' } ) ) );
  const step = ( run ) => Promise.race( [ dropped, new Promise( ( resolve, reject ) => { run( ( err, info ) => ( err ? reject( err ) : resolve( info ) ) ); } ) ] );
  let offered = false;
  try {
    await step( ( done ) => smtp.connect( done ) );
    await step( ( done ) => smtp.login( { user: account.username, pass: secret.password }, done ) );
    offered = true;
    const info = await step( ( done ) => smtp.send( { from: account.username, to }, raw, done ) );
    if ( info.rejected?.length ) log( 'warn', `[mail] a send was accepted for ${ info.accepted.length } of ${ to.length } recipients` );
    return { id: String( info.response || '' ).slice( 0, 200 ), messageId };
  } catch ( err ) {
    if ( ! offered ) throw new MailError( errorCode( err ) );
    // The server's own refusal is an answer. Anything else after the message was offered is not.
    throw new MailError( err.responseCode >= 400 || err.code === 'EENVELOPE' ? 'refused_by_server' : 'outcome_unknown' );
  } finally { smtp.close(); }
}

/**
 * @param {number} sendId
 * @param {{ call?: typeof callGateway, connect?: { address: string, port?: number, tls?: object, implicitTls?: boolean }, fetchImpl?: typeof fetch }} [opts]  connect: a test's own server
 * @returns {Promise<{ ok: boolean, send_id: number, error?: string }>}
 */
export async function dispatchSend( sendId, { call = callGateway, connect = null, fetchImpl = fetch } = {} ) {
  const id = Number( sendId );
  if ( ! Number.isSafeInteger( id ) || id <= 0 ) return { ok: false, send_id: null, error: 'bad_send_id' };
  let claim;
  try { claim = ( await call( `/sends/${ id }/claim`, {} ) ).body; } catch ( err ) { return { ok: false, send_id: id, error: errorCode( err ) }; }
  if ( ! claim?.ok || ! claim.send || ! claim.account ) return { ok: false, send_id: id, error: claim?.code || 'refused' };
  const { send, account } = claim;
  let outcome;
  try {
    if ( ! gatesOpen( send ) ) throw new MailError( 'gate_shut' );
    const secret = openCredential( account );
    const raw = await new MailComposer( compose( send, account ) ).compile().build();
    const sent = account.provider === 'gmail' ? await sendGmail( secret, raw, fetchImpl )
      : account.provider === 'microsoft' ? await sendMicrosoft( secret, openClient( account ), raw, send.rfc_message_id, fetchImpl )
      : await sendSmtp( account, secret, { to: send.to_addrs, raw, messageId: send.rfc_message_id }, connect );
    outcome = { ok: true, provider_sent_id: sent.id, rfc_message_id: sent.messageId };
  } catch ( err ) { outcome = { ok: false, error_code: errorCode( err ) }; }
  log( outcome.ok ? 'info' : 'warn', `[mail] send ${ id }: ${ outcome.ok ? 'sent' : outcome.error_code }` );
  // The result matters more than one lost request: it is reported again before giving up. The send itself is not repeated.
  for ( let i = 0; i < 3; i++ ) {
    try { if ( ( await call( `/sends/${ id }/result`, outcome ) ).status === 200 ) break; } catch { /* tried again below */ }
    if ( i === 2 ) log( 'error', `[mail] send ${ id }: its result could not be recorded; the gateway will mark it as not known` );
  }
  return { ok: outcome.ok, send_id: id, ...( outcome.ok ? {} : { error: outcome.error_code } ) };
}
