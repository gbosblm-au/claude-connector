/**
 * src/utils/uploadGrant.js   (claude-connector 13.82.0)
 *
 * The pass a browser shows to POST /data/upload.
 *
 * The page cannot hold a key of this connector, so until 13.82.0 the route took
 * a file from anyone. The gateway knows who is signed in, and holds the restore
 * token of the tenant's connector; it signs a pass for ten minutes with it
 * (Gateway 2.465.0, lib/upload-grant.js), and this checks it. The key used is
 * made from the restore token for this one purpose, so a pass can be used for
 * nothing else and gives away nothing about the token.
 *
 *   v1.<expires, unix seconds>.<who, base64url>.<16 random bytes, base64url>.<HMAC-SHA256, base64url>
 *
 * Both sides are held to the same example in their tests.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

/** The longest a pass can be good for, whatever it says. */
export const MAX_GRANT_SECONDS = 15 * 60;
const PURPOSE = 'tenax-upload-grant-v1';

/**
 * @param {string} grant
 * @param {string} restoreToken  this connector's RAILWAY_RESTORE_TOKEN
 * @param {number} [now]         unix seconds
 * @returns {{ ok: boolean, who?: string, reason?: 'missing'|'not_configured'|'malformed'|'bad_signature'|'expired' }}
 */
export function verifyUploadGrant( grant, restoreToken, now = Math.floor( Date.now() / 1000 ) ) {
  if ( ! restoreToken ) return { ok: false, reason: 'not_configured' };
  if ( ! grant ) return { ok: false, reason: 'missing' };
  const m = /^v1\.(\d{10})\.([\w-]{1,400})\.([\w-]{16,64})\.([\w-]{43})$/.exec( String( grant ) );
  if ( ! m ) return { ok: false, reason: 'malformed' };
  const key = createHmac( 'sha256', restoreToken ).update( PURPOSE ).digest();
  const want = createHmac( 'sha256', key ).update( `v1.${ m[ 1 ] }.${ m[ 2 ] }.${ m[ 3 ] }` ).digest();
  const got = Buffer.from( m[ 4 ], 'base64url' );
  if ( got.length !== want.length || ! timingSafeEqual( got, want ) ) return { ok: false, reason: 'bad_signature' };
  const exp = Number( m[ 1 ] );
  if ( exp <= now || exp > now + MAX_GRANT_SECONDS ) return { ok: false, reason: 'expired' };
  return { ok: true, who: Buffer.from( m[ 2 ], 'base64url' ).toString( 'utf8' ).slice( 0, 200 ) };
}
