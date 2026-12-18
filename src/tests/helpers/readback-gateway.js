/**
 * src/tests/helpers/readback-gateway.js   (claude-connector 13.72.0)
 *
 * A stand-in for the gateway's registration read-back
 * (POST /admin/import/documents/:id/read-back, Gateway 2.445.0), on a real
 * local HTTP port, so the connector's read-back runs its real request.
 *
 * It answers with the shape lib/sidebar-documents.js readBackRegistration
 * returns. `mode` decides the answer:
 *
 *   listed        the row is found, in scope, and in the sidebar list
 *   not_found     no row with the id
 *   other_tenant  the row is found under tenant 'ava', not the tenant asked for
 *   no_route      the gateway's catch-all: 404 {"error":"Not found."} (a gateway older than 2.445.0)
 *   error         500 {"error":"..."}
 *
 * Every request is recorded (path, admin key, body) for the tests to read.
 */

import { createServer } from 'node:http';

export async function startReadBackGateway( { adminKey = 'admin-key-0123', mode = 'listed' } = {} ) {
  const state = { mode, requests: [] };
  const server = createServer( ( req, res ) => {
    let raw = '';
    req.on( 'data', ( c ) => { raw += c; } );
    req.on( 'end', () => {
      let body = null;
      try { body = raw ? JSON.parse( raw ) : null; } catch { body = null; }
      state.requests.push( { method: req.method, path: req.url, admin_key: req.headers[ 'x-admin-key' ] || null, body } );
      const send = ( status, obj ) => { res.writeHead( status, { 'Content-Type': 'application/json' } ); res.end( JSON.stringify( obj ) ); };
      const m = /^\/admin\/import\/documents\/([^/]+)\/read-back$/.exec( req.url || '' );
      if ( 'no_route' === state.mode || ! m || 'POST' !== req.method ) return send( 404, { error: 'Not found.' } );
      if ( req.headers[ 'x-admin-key' ] !== adminKey ) return send( 401, { error: 'Invalid admin key.' } );
      if ( 'error' === state.mode ) return send( 500, { error: 'Internal error reading the registration back.', read: false } );
      const id = decodeURIComponent( m[ 1 ] );
      const store = { service: 'gateway', table: 'ti_documents', database: 'railway', list_route: 'GET /ti-documents' };
      const scope = { user_id: body.user_id, tenant_id: body.tenant_id };
      if ( 'not_found' === state.mode ) {
        return send( 200, { read: true, found: false, id: Number( id ), store, scope: { ...scope, matches: false }, row: null,
          sidebar: { listed: false, not_listed_because: [ { code: 'no_row', detail: 'no ti_documents row has this id' } ] },
          links: { download_url: 'refused_no_row', preview_url: 'refused_no_row' }, superseded: false, supersession: 'stub' } );
      }
      const tenant = 'other_tenant' === state.mode ? 'ava' : body.tenant_id;
      const listed = 'listed' === state.mode;
      return send( 200, {
        read: true, found: true, id: Number( id ), store, scope: { ...scope, matches: listed },
        row: { id, user_id: body.user_id, tenant_id: tenant, download_url: listed ? body.download_url || null : null, preview_url: listed ? body.preview_url || null : null },
        sidebar: { listed, not_listed_because: listed ? [] : [ { code: 'other_tenant', detail: `the row belongs to tenant ava, and the read was for tenant ${ body.tenant_id }` } ] },
        links: { download_url: listed && body.download_url ? 'attached' : 'not_given', preview_url: listed && body.preview_url ? 'attached' : 'not_given' },
        superseded: false, supersession: 'stub',
      } );
    } );
  } );
  await new Promise( ( resolve ) => server.listen( 0, '127.0.0.1', resolve ) );
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${ port }`,
    adminKey,
    state,
    close: () => new Promise( ( resolve ) => server.close( () => resolve() ) ),
  };
}

export default { startReadBackGateway };
