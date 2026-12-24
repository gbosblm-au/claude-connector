// src/mail/credentials.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 S8, C8)
// ---------------------------------------------------------------------------
// The only place a mailbox credential is opened: in memory, for one poll or
// one send. It comes sealed from the gateway's account registry with each
// piece of work, so an account added in the client works at the next tick
// with no redeploy and no environment variable per account.
//
// v13.77.0: there is nothing to set up. The key is derived (HKDF-SHA256) from
// GATEWAY_ADMIN_KEY, which both services already hold; DERIVED_KEY_INFO is the
// gateway's (lib/mail/credentials.js there) and must not change. A sign-in may
// instead be sealed with MAIL_CREDENTIAL_KEY, a key of its own set to the same
// value on both. Both are tried, so setting that one later, or on one service
// first, does not cost anybody a mailbox. MAIL_ENABLED set to 0, false, off or
// no turns mail off here.
//
// The sealed envelope names the account it was made for; a
// credential whose envelope disagrees with the row it arrived in is refused,
// so changing a host in the database cannot send a password somewhere new.
//
// v13.78.0: a Microsoft sign-in is replaced each time it is used, so this file
// also seals the newer one, for the same account and with the same key, for the
// gateway to keep. Nothing else is ever sealed here.
// ---------------------------------------------------------------------------

import { hkdfSync } from 'node:crypto';
import { resolveGatewayConfig } from '../utils/gatewayConfig.js';
import { decryptSecret, encryptSecret } from '../utils/secretBox.js';
import { MailError } from './errors.js';

export const MAIL_KEY_NAME = 'MAIL_CREDENTIAL_KEY';

export const DERIVED_KEY_INFO = 'tenax mailbox credentials v1';

/** MAIL_CREDENTIAL_KEY, or null. The same three forms the gateway's parseKey accepts. */
function ownKey() {
  const raw = ( process.env[ MAIL_KEY_NAME ] || '' ).trim();
  if ( ! raw ) return null;
  if ( /^[0-9a-fA-F]{64}$/.test( raw ) ) return Buffer.from( raw, 'hex' );
  const b = Buffer.from( raw, 'base64' );
  if ( b.length === 32 ) return b;
  return Buffer.byteLength( raw ) === 32 ? Buffer.from( raw ) : null;
}

/** The keys a sign-in may have been sealed with, the gateway's own first choice first. */
function mailKeys() {
  const admin = resolveGatewayConfig( process.env, { quiet: true } ).admin_key;
  return [ ownKey(), admin ? Buffer.from( hkdfSync( 'sha256', admin, '', DERIVED_KEY_INFO, 32 ) ) : null ].filter( Boolean );
}

/** Whether the operator has turned mail off here. */
export const mailSwitchedOff = () => /^(?:0|false|off|no)$/i.test( ( process.env.MAIL_ENABLED || '' ).trim() );

/** Whether this service can do any mail work at all. */
export function mailConfigured() { return ! mailSwitchedOff() && mailKeys().length > 0; }

/** The envelope's fields that must agree with the account they are used for. */
const BOUND = Object.freeze( [ 'provider', 'username', 'host', 'port', 'smtp_host', 'smtp_port' ] );

/** A sealed text's contents and the key that opened it, or null: made with the other key, or with one neither service holds any more. */
function unseal( sealed ) {
  for ( const key of mailKeys() ) {
    try { return { envelope: JSON.parse( decryptSecret( sealed, key ) ), key }; } catch { /* the next key */ }
  }
  return null;
}

/**
 * @param {object} account  { user_id, provider, username, host, port, smtp_host, smtp_port, credential_ref }
 * @returns {object} the secret: { password }, { client_id, client_secret, refresh_token } or { refresh_token }
 * @throws {MailError} credential_unreadable or credential_mismatch
 */
export function openCredential( account ) {
  const opened = unseal( account.credential_ref );
  const envelope = opened?.envelope;
  if ( ! opened ) throw new MailError( 'credential_unreadable', 'The saved credential could not be opened.' );
  const same = envelope && envelope.v === 1 && Number( envelope.user_id ) === Number( account.user_id )
    && BOUND.every( ( k ) => ( envelope[ k ] ?? null ) === ( account[ k ] ?? null ) );
  if ( ! same || ! envelope.secret || typeof envelope.secret !== 'object' ) throw new MailError( 'credential_mismatch', 'The saved credential was made for other settings.' );
  return envelope.secret;
}

/** The app registration a Microsoft mailbox is reached through, sealed by the gateway for this one piece of work. */
export function openClient( account ) {
  const e = account.client_ref ? unseal( account.client_ref )?.envelope : null;
  if ( e?.v !== 1 || e.kind !== 'client' || ! e.client_id || ! e.client_secret || ! /^[a-z0-9][a-z0-9.-]{0,99}$/i.test( e.tenant || '' ) ) throw new MailError( 'app_refused', 'The gateway sent no usable app registration.' );
  return { client_id: e.client_id, client_secret: e.client_secret, tenant: e.tenant };
}

/** The account's sealed sign-in with its refresh token replaced. */
export function resealCredential( account, refreshToken ) {
  const { envelope, key } = unseal( account.credential_ref );
  return encryptSecret( JSON.stringify( { ...envelope, secret: { ...envelope.secret, refresh_token: refreshToken } } ), key );
}
