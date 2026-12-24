// src/mail/errors.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 section 10)
// ---------------------------------------------------------------------------
// Why a poll or a send failed, as one word the gateway stores and shows. The
// AUTH_ERROR_CODES need a person rather than time; the gateway's lib/mail/health.js
// AUTH_ERRORS turns them into "mail has stopped". A server's own message is
// never used as the code or passed on: it can hold a user name.
// ---------------------------------------------------------------------------

/** The errors only a person can clear: the user, or for app_refused the operator (v13.78.0). The gateway's AUTH_ERRORS is the same list. */
export const AUTH_ERROR_CODES = Object.freeze( [ 'auth_failed', 'token_revoked', 'credential_unreadable', 'credential_mismatch', 'scope_missing', 'app_refused' ] );

export class MailError extends Error {
  /** @param {string} code  @param {string} [message] */
  constructor( code, message ) {
    super( message || code );
    this.name = 'MailError';
    this.code = code;
  }
}

const NETWORK = new Set( [ 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ETIMEDOUT', 'NoConnection', 'EConnectionClosed', 'ETIMEOUT', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'ESOCKET', 'ECONNECTION', 'EAI_AGAIN' ] );

/** Any error as a code. An error this module does not know is unknown_error, never its text. */
export function errorCode( err ) {
  if ( err instanceof MailError ) return err.code;
  if ( err?.authenticationFailed === true || err?.code === 'EAUTH' ) return 'auth_failed';
  if ( err?.code === 'SSRF_BLOCKED' ) return 'host_refused';
  if ( err?.code === 'ENOTFOUND' ) return 'host_not_found';
  if ( NETWORK.has( err?.code ) || err?.name === 'TimeoutError' || err?.name === 'AbortError' ) return 'connection_failed';
  if ( /^(ERR_TLS|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|ERR_SSL|ETLS)/.test( String( err?.code || '' ) ) ) return 'tls_failed';
  return 'unknown_error';
}
