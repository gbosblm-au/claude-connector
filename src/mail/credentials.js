// src/mail/credentials.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 S8, C8)
// ---------------------------------------------------------------------------
// The only place a mailbox credential is opened: in memory, for one poll or
// one send. It comes sealed from the gateway's account registry with each
// piece of work, so an account added in the client works at the next tick
// with no redeploy and no environment variable per account.
//
// MAIL_CREDENTIAL_KEY is the same value on both services and is used for
// nothing else. The sealed envelope names the account it was made for; a
// credential whose envelope disagrees with the row it arrived in is refused,
// so changing a host in the database cannot send a password somewhere new.
// ---------------------------------------------------------------------------

import { decryptSecret } from '../utils/secretBox.js';
import { MailError } from './errors.js';

export const MAIL_KEY_NAME = 'MAIL_CREDENTIAL_KEY';

/** The key, or null. The same three forms the gateway's parseKey accepts. */
function mailKey() {
  const raw = ( process.env[ MAIL_KEY_NAME ] || '' ).trim();
  if ( ! raw ) return null;
  if ( /^[0-9a-fA-F]{64}$/.test( raw ) ) return Buffer.from( raw, 'hex' );
  const b = Buffer.from( raw, 'base64' );
  if ( b.length === 32 ) return b;
  return Buffer.byteLength( raw ) === 32 ? Buffer.from( raw ) : null;
}

/** Whether this service can do any mail work at all. */
export function mailConfigured() { return mailKey() !== null; }

/** The envelope's fields that must agree with the account they are used for. */
const BOUND = Object.freeze( [ 'provider', 'username', 'host', 'port', 'smtp_host', 'smtp_port' ] );

/**
 * @param {object} account  { user_id, provider, username, host, port, smtp_host, smtp_port, credential_ref }
 * @returns {object} the secret: { password } or { client_id, client_secret, refresh_token }
 * @throws {MailError} credential_unreadable or credential_mismatch
 */
export function openCredential( account ) {
  const key = mailKey();
  if ( ! key ) throw new MailError( 'credential_unreadable', `${ MAIL_KEY_NAME } is not set.` );
  let envelope;
  try { envelope = JSON.parse( decryptSecret( account.credential_ref, key ) ); }
  catch { throw new MailError( 'credential_unreadable', 'The saved credential could not be opened.' ); }
  const same = envelope && envelope.v === 1 && Number( envelope.user_id ) === Number( account.user_id )
    && BOUND.every( ( k ) => ( envelope[ k ] ?? null ) === ( account[ k ] ?? null ) );
  if ( ! same || ! envelope.secret || typeof envelope.secret !== 'object' ) throw new MailError( 'credential_mismatch', 'The saved credential was made for other settings.' );
  return envelope.secret;
}
