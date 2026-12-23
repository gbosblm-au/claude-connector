// src/mail/gatewayClient.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01)
// ---------------------------------------------------------------------------
// Calls to the gateway's /ti-mail-service routes (routes/ti-mail.js there),
// over the admin route every other server-to-server call uses. The gateway
// holds the cursor, the leases, the messages and every gate, so nothing about
// mail is kept on this service's disk.
// ---------------------------------------------------------------------------

import { resolveGatewayConfig } from '../utils/gatewayConfig.js';
import { MailError } from './errors.js';

/** @returns {{ configured: boolean, missing: string[] }} */
export function gatewayReady() {
  const { configured, missing } = resolveGatewayConfig( process.env, { quiet: true } );
  return { configured, missing };
}

/**
 * POST one call.
 * @param {string} path  under /ti-mail-service, starting with a slash
 * @param {object} [body]
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [opts]
 * @returns {Promise<{ status: number, body: any }>}
 * @throws {MailError} gateway_unconfigured, gateway_unreachable
 */
export async function callGateway( path, body = {}, { fetchImpl = fetch, timeoutMs = 30_000 } = {} ) {
  const cfg = resolveGatewayConfig();
  if ( ! cfg.configured ) throw new MailError( 'gateway_unconfigured', `Not set on this service: ${ cfg.missing.join( ', ' ) }.` );
  let res;
  try {
    res = await fetchImpl( `${ cfg.url }/ti-mail-service${ path }`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Key': cfg.admin_key }, body: JSON.stringify( body ), signal: AbortSignal.timeout( timeoutMs ) } );
  } catch { throw new MailError( 'gateway_unreachable', 'The gateway did not answer.' ); }
  return { status: res.status, body: await res.json().catch( () => null ) };
}

/** As callGateway, for a call that must succeed. */
export async function mustCall( path, body, opts ) {
  const r = await callGateway( path, body, opts );
  if ( r.status !== 200 || ! r.body ) throw new MailError( 'gateway_refused', `The gateway answered ${ r.status } to ${ path }${ r.body?.error ? ` (${ r.body.error })` : '' }.` );
  return r.body;
}
