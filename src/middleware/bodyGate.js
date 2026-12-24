/**
 * src/middleware/bodyGate.js   (claude-connector 13.82.0)
 *
 * Who may have a large body read, decided from the headers before any of it is.
 *
 * Until 13.82.0 every request had its body read and parsed first and its key
 * looked at second, up to 72 MB of it on the bulk routes, packed or not. So a
 * few requests from anyone could take the memory of the whole service. Now:
 *
 *   1. mcpAuthMiddleware runs before this, so a route behind the MCP key never
 *      has a body read for a caller without it.
 *   2. The routes with a key of their own have a large body read only for a
 *      caller who has shown a key this connector knows.
 *   3. For anyone else a body over the small limit is left unread, and the
 *      route's own check refuses the caller in its own words.
 */

/** Bytes in a limit written as body-parser takes it: a number, "2mb", "72mb". */
export function limitBytes( spec ) {
  if ( typeof spec === 'number' ) return spec;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?\s*$/i.exec( String( spec ) );
  if ( ! m ) throw new Error( `not a body limit: ${ spec }` );
  return Math.floor( Number( m[ 1 ] ) * { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }[ ( m[ 2 ] || 'b' ).toLowerCase() ] );
}

/**
 * @param {object} o
 * @param {Function} o.small       the parser for everyone
 * @param {Function} o.large       the parser for a bulk route and a caller who is known
 * @param {number|string} o.smallLimit
 * @param {( path: string ) => boolean} o.allowsLarge
 * @param {( req: object ) => boolean} o.known   whether the headers carry a key this connector knows
 */
export function createBodyGate( { small, large, smallLimit, allowsLarge, known } ) {
  const most = limitBytes( smallLimit );
  return function bodyGate( req, res, next ) {
    if ( ! allowsLarge( req.path ) ) return small( req, res, next );
    if ( known( req ) ) return large( req, res, next );
    // Said to be too big for a stranger: not read. Not said, or not true, and the small limit stops it.
    if ( Number( req.headers[ 'content-length' ] ) > most ) return next();
    return small( req, res, next );
  };
}
