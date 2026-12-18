/**
 * src/utils/sidebarReadBack.js   (connector v13.72.0, WORK-ORDER-2026-12-18-02 R1)
 *
 * A renderer or editor script registers its document in the user's sidebar
 * while it runs (doc_common.register_document, on the volume), and reports
 * `registered: true` when the gateway's write answered success. A write that
 * answers success and a read that returns the record are different
 * observations, and only the second is evidence (C2).
 *
 * verifySidebarRegistration is the second. After the script returns and the
 * connector has signed the links, it asks the gateway to read the row back by
 * the id the script reported (POST /admin/import/documents/:id/read-back,
 * Gateway 2.445.0), attaching the signed links to the row, which the script
 * could not do because the links did not exist yet. The gateway answers with
 * the store, the row as read after the write, and whether the sidebar's own
 * list query returns it.
 *
 * `registered` reads true only when that read found the row and the sidebar
 * list holds it. Anything else is `registered: false` with the reason, the
 * script's own claim kept as `script_reported`, and the read-back as it came
 * (C3). Nothing here retries a failed read until it passes (P1), and a
 * registration that was never claimed is returned unchanged (P2).
 */

import { resolveGatewayConfig, GATEWAY_ADMIN_KEY_KEY } from './gatewayConfig.js';

/** How long the read-back may take before it is reported as not made. */
export const READ_BACK_TIMEOUT_MS = 8000;

/** The gateway route the read-back calls. */
export const READ_BACK_ROUTE = '/admin/import/documents/:id/read-back';

/** The id a script reports, under any of the names doc_common has used. */
export function reportedId( reg ) {
  if ( ! reg || typeof reg !== 'object' ) return null;
  const v = reg.id ?? reg.document_id ?? reg.registration_id ?? reg.doc_id ?? null;
  return null === v || undefined === v || '' === String( v ).trim() ? null : String( v ).trim();
}

/**
 * The verified registration. Pure apart from the one request.
 *
 * @param {object|undefined|null} reg  The script's sidebar_registration.
 * @param {{ userId?: *, tenantId?: *, downloadUrl?: string, previewUrl?: string,
 *           env?: object, config?: object, fetchImpl?: Function, timeoutMs?: number }} [opts]
 *   userId, tenantId: the sidebar the document is meant for (the spec's user, and the spec's tenant or else the
 *   session's). They come before what the script reports it wrote: a row the script wrote under another tenant
 *   (doc_common defaults a missing tenant_id) is not in this user's sidebar, and the read-back must say so
 *   rather than read it back where it was written. The script's values are used only when these are absent.
 *   downloadUrl, previewUrl: the links the connector signed for this file.
 * @returns {Promise<object|undefined|null>}
 */
export async function verifySidebarRegistration( reg, opts = {} ) {
  if ( ! reg || typeof reg !== 'object' || reg.registered !== true ) return reg;
  const id = reportedId( reg );
  const claimed = { registered: true, ...( id ? { id } : {} ) };
  const notRead = ( reason, readBack ) => ( {
    ...reg, registered: false, ...( id ? { id } : {} ), reason,
    script_reported: claimed, read_back: readBack,
  } );

  if ( ! id ) {
    return notRead( 'The renderer reported the document registered and gave no id, so the registration cannot be read back.',
      { read: false, cause: 'no_id' } );
  }
  const cfg = opts.config || resolveGatewayConfig( opts.env || process.env, { quiet: true } );
  if ( ! cfg || ! cfg.configured ) {
    return notRead( `The renderer reported registration ${ id }, and the connector does not hold the gateway's admin route `
      + `(${ ( cfg && cfg.missing && cfg.missing.length ? cfg.missing : [ 'GATEWAY_URL', GATEWAY_ADMIN_KEY_KEY ] ).join( ' and ' ) }), `
      + 'so it cannot be read back.', { read: false, cause: 'not_configured' } );
  }
  const pick = ( a, b ) => ( undefined !== a && null !== a && '' !== String( a ).trim() ? a : ( b ?? null ) );
  const userId = pick( opts.userId, reg.user_id );
  const tenantId = pick( opts.tenantId, reg.tenant_id );
  if ( null === userId || '' === String( userId ).trim() || null === tenantId || '' === String( tenantId ).trim() ) {
    return notRead( `The renderer reported registration ${ id } and named no ${ null === userId || '' === String( userId ).trim() ? 'user_id' : 'tenant_id' }, `
      + 'so there is no sidebar to read it back from.', { read: false, cause: 'no_scope' } );
  }

  const url = `${ String( cfg.url ).replace( /\/+$/, '' ) }/admin/import/documents/${ encodeURIComponent( id ) }/read-back`;
  const body = { user_id: Number( userId ), tenant_id: String( tenantId ) };
  if ( opts.downloadUrl ) body.download_url = String( opts.downloadUrl );
  if ( opts.previewUrl ) body.preview_url = String( opts.previewUrl );
  const doFetch = opts.fetchImpl || globalThis.fetch;
  let res;
  try {
    res = await doFetch( url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': cfg.admin_key },
      body: JSON.stringify( body ),
      signal: AbortSignal.timeout( opts.timeoutMs || READ_BACK_TIMEOUT_MS ),
    } );
  } catch ( err ) {
    const why = err && 'TimeoutError' === err.name ? `no answer within ${ opts.timeoutMs || READ_BACK_TIMEOUT_MS } ms` : ( err && err.message ? err.message : String( err ) );
    return notRead( `The renderer reported registration ${ id }, and the read-back request to the gateway failed (${ why }), so it was not read back.`,
      { read: false, cause: 'request_failed', error: why } );
  }
  let out = null;
  try { out = await res.json(); } catch { out = null; }
  if ( ! res.ok ) {
    // The gateway's catch-all answers a route it does not have with exactly this text: a gateway older than 2.445.0.
    if ( 404 === res.status && out && 'Not found.' === out.error ) {
      return notRead( `The renderer reported registration ${ id }, and the gateway has no read-back route (POST ${ READ_BACK_ROUTE }, `
        + 'Gateway 2.445.0 and later), so it was not read back.', { read: false, cause: 'no_read_back_route', http_status: 404 } );
    }
    const said = out && out.error ? String( out.error ) : `HTTP ${ res.status }`;
    return notRead( `The renderer reported registration ${ id }, and the gateway refused the read-back (HTTP ${ res.status }: ${ said }).`,
      { read: false, cause: 'refused', http_status: res.status, error: said } );
  }
  if ( ! out || true !== out.read ) {
    return notRead( `The renderer reported registration ${ id }, and the gateway's answer to the read-back was not a read-back.`,
      { read: false, cause: 'unreadable_answer' } );
  }
  const where = `${ out.store && out.store.table ? out.store.table : 'ti_documents' }${ out.store && out.store.database ? ` (database ${ out.store.database })` : '' }`;
  if ( ! out.found ) {
    return notRead( `The renderer reported registration ${ id }, and no row with that id was read back from ${ where }.`, out );
  }
  if ( ! out.sidebar || true !== out.sidebar.listed ) {
    const why = out.sidebar && Array.isArray( out.sidebar.not_listed_because ) && out.sidebar.not_listed_because.length
      ? out.sidebar.not_listed_because.map( ( x ) => x.detail || x.code ).join( '; ' ) : 'no reason was given';
    return notRead( `Row ${ id } was read back from ${ where }, and the sidebar list for user ${ body.user_id }, tenant ${ body.tenant_id } `
      + `does not hold it: ${ why }.`, out );
  }
  return { ...reg, registered: true, id, read_back: out };
}

export default { verifySidebarRegistration, reportedId, READ_BACK_TIMEOUT_MS, READ_BACK_ROUTE };
