// src/utils/gatewayConfig.js  v13.70.0
// ---------------------------------------------------------------------------
// The one resolver for the connector's ADMIN route to the gateway: the base URL
// and the admin key that the gateway's server-to-server endpoints accept.
//
// WORK-ORDER-2026-12-15-01 Amendment 1 and 2, Part B (R-B1 to R-B5).
//
// What the order found, read at source: the document renderer's sidebar
// registration reported "GATEWAY_URL and/or GATEWAY_ADMIN_KEY environment
// variables are not set" while both were set on the connector. The names were
// the same on both sides (the Python renderer and src/tools/ti-tools-client.js
// both read GATEWAY_URL and GATEWAY_ADMIN_KEY). The values never reached the
// renderer because src/utils/scriptEnv.js buildScriptEnv builds every spawned
// script's environment from scratch (TNX-C-004), and nothing granted these two.
// So the message described what the child process saw, not what the connector
// holds, and it read as an environment gap.
//
// This module is the single place that answers "is the admin route to the
// gateway configured, under which names, and what resembles it". The gateway
// client (ti-tools-client.js) and the renderer grant (render-tools.js) both
// call it, so the two can no longer disagree about the names (R-B2).
//
// Names (R-B3):
//   GATEWAY_URL            canonical name of the base URL
//   TS_TENANT_GATEWAY_URL  accepted alias of the base URL on this route, as
//                          ti-tools-client.js has always accepted it. Logged on
//                          use, once per process. It is NOT deprecated on the
//                          memory and tenant routes, which read it as their own
//                          canonical name (src/tools-memory/wp-memory.js).
//   GATEWAY_ADMIN_KEY      canonical and only name of the admin key.
//                          TS_CLIENT_API_KEY is a different credential (a tenant
//                          client key, not the admin key) and is never read as
//                          an alias for it.
//
// Values are never logged and never returned in a diagnosis: only names.
// ---------------------------------------------------------------------------

import { log } from './logger.js';

/** The canonical name of the gateway base URL on the admin route. */
export const GATEWAY_URL_KEY = 'GATEWAY_URL';
/** The accepted alias of the base URL on the admin route. */
export const GATEWAY_URL_ALIAS = 'TS_TENANT_GATEWAY_URL';
/** The canonical and only name of the admin key. */
export const GATEWAY_ADMIN_KEY_KEY = 'GATEWAY_ADMIN_KEY';

/** The names this resolver reads, in the order it reads them. */
export const GATEWAY_CONFIG_KEYS = Object.freeze( [ GATEWAY_URL_KEY, GATEWAY_URL_ALIAS, GATEWAY_ADMIN_KEY_KEY ] );

let aliasLogged = false;

/** For tests: forget that the alias was logged. */
export function resetGatewayConfigLog() {
  aliasLogged = false;
}

/**
 * Resolve the admin route to the gateway from an environment.
 *
 * The URL is GATEWAY_URL, else TS_TENANT_GATEWAY_URL, with one trailing slash
 * removed; an empty value counts as unset. The admin key is GATEWAY_ADMIN_KEY,
 * trimmed. These are exactly the rules src/tools/ti-tools-client.js applied
 * before 13.70.0, so its behaviour is unchanged.
 *
 * @param {Record<string, string|undefined>} [env]  Defaults to process.env.
 * @param {{ quiet?: boolean }} [opts]  quiet: do not log the alias on use.
 * @returns {{
 *   url: string, url_key: string|null, alias_used: boolean,
 *   admin_key: string, admin_key_key: string|null,
 *   configured: boolean, missing: string[], similar_present: string[]
 * }}
 */
export function resolveGatewayConfig( env = process.env, opts = {} ) {
  const e = env && typeof env === 'object' ? env : {};
  const canonicalUrl = typeof e[ GATEWAY_URL_KEY ] === 'string' ? e[ GATEWAY_URL_KEY ] : '';
  const aliasUrl     = typeof e[ GATEWAY_URL_ALIAS ] === 'string' ? e[ GATEWAY_URL_ALIAS ] : '';
  const rawKey       = typeof e[ GATEWAY_ADMIN_KEY_KEY ] === 'string' ? e[ GATEWAY_ADMIN_KEY_KEY ] : '';

  const urlKey = canonicalUrl ? GATEWAY_URL_KEY : ( aliasUrl ? GATEWAY_URL_ALIAS : null );
  const url = ( canonicalUrl || aliasUrl || '' ).replace( /\/$/, '' );
  const adminKey = rawKey.trim();
  const aliasUsed = urlKey === GATEWAY_URL_ALIAS;

  if ( aliasUsed && ! aliasLogged && ! ( opts && opts.quiet ) ) {
    aliasLogged = true;
    log( 'info', `[gateway-config] ${ GATEWAY_URL_KEY } is not set; the gateway URL is read from ${ GATEWAY_URL_ALIAS }, its accepted alias on the admin route (canonical name: ${ GATEWAY_URL_KEY }).` );
  }

  const missing = [];
  if ( ! url ) missing.push( GATEWAY_URL_KEY );
  if ( ! adminKey ) missing.push( GATEWAY_ADMIN_KEY_KEY );

  // R-B1: for each name that is missing, the names present that resemble it.
  // Names only; a value is never read into this list. A resembling URL name
  // has GATEWAY and URL in it; a resembling key name has KEY with GATEWAY or
  // ADMIN. A name already used for the other value is not offered.
  const used = new Set( [ urlKey, adminKey ? GATEWAY_ADMIN_KEY_KEY : null ].filter( Boolean ) );
  const present = Object.keys( e ).filter( ( k ) => ! used.has( k ) && ! GATEWAY_CONFIG_KEYS.includes( k )
    && typeof e[ k ] === 'string' && e[ k ].trim() !== '' );
  const similar = [ ...new Set( [
    ...( url ? [] : present.filter( ( k ) => /GATEWAY/i.test( k ) && /URL/i.test( k ) ) ),
    ...( adminKey ? [] : present.filter( ( k ) => /KEY/i.test( k ) && ( /GATEWAY/i.test( k ) || /ADMIN/i.test( k ) ) ) ),
  ] ) ].sort();

  return {
    url,
    url_key: urlKey,
    alias_used: aliasUsed,
    admin_key: adminKey,
    admin_key_key: adminKey ? GATEWAY_ADMIN_KEY_KEY : null,
    configured: Boolean( url && adminKey ),
    missing,
    similar_present: similar,
  };
}

/**
 * The two variables a renderer or editor script receives so that it can
 * register a document in the user's sidebar (Brian's ruling "Code grant to
 * renderers"). Empty when the admin route is not configured: nothing is passed
 * that the connector does not hold. Always under the canonical names, because
 * those are the names the scripts read.
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {Record<string, string>}
 */
export function rendererGatewayEnv( env = process.env ) {
  const cfg = resolveGatewayConfig( env, { quiet: true } );
  if ( ! cfg.configured ) return {};
  return { [ GATEWAY_URL_KEY ]: cfg.url, [ GATEWAY_ADMIN_KEY_KEY ]: cfg.admin_key };
}

/** The renderer reasons that mean the script saw no gateway configuration. */
const NOT_SET_RE = /environment variables? (?:are|is) not set|GATEWAY_URL and\/or GATEWAY_ADMIN_KEY/i;
/** The renderer reason that means the spec named no user to bind to. */
const NO_USER_RE = /no user_id in spec/i;

/**
 * R-B1, R-B4: what a renderer's sidebar_registration means, in a state that
 * cannot be read as an environment gap when it is not one. Pure.
 *
 *   registered                     the script registered the document (read_back says whether it was read back)
 *   not_read_back                  the script reported it registered, and the read-back could not be made (v13.72.0)
 *   not_found                      the script reported it registered, and no row with its id was read back (v13.72.0)
 *   not_in_sidebar                 the row was read back, and the sidebar list does not hold it (v13.72.0)
 *   not_configured                 the connector holds neither name, and nothing resembling them
 *   configured_under_another_name  a name is missing, and a resembling name is present
 *   granted_but_unseen             the connector holds both and passed them, and the script still
 *                                  reports them unset (a script reading other names)
 *   no_user_id                     the spec named no user, and the session identity gave none
 *   refused                        configured and passed, and the registration failed for another
 *                                  reason, quoted
 *   not_reported                   the script returned no sidebar_registration
 *
 * @param {object|undefined|null} reg  The envelope's sidebar_registration.
 * @param {{ config: object, userIdSource?: string|null }} ctx
 *   config: resolveGatewayConfig's result for this call. userIdSource: where
 *   spec.user_id came from ('spec', 'session', or null when there was none).
 * @returns {{ state: string, statement: string, keys_looked_for?: string[], missing?: string[],
 *             similar_present?: string[], granted?: boolean, field?: string, source?: string|null, reason?: string }}
 */
export function diagnoseSidebarRegistration( reg, ctx = {} ) {
  const cfg = ctx && ctx.config ? ctx.config : resolveGatewayConfig( {}, { quiet: true } );
  const keys = [ GATEWAY_URL_KEY, GATEWAY_ADMIN_KEY_KEY ];
  if ( ! reg || typeof reg !== 'object' ) {
    return { state: 'not_reported', statement: 'The renderer returned no sidebar_registration, so whether the document was registered is not known.' };
  }
  // v13.72.0 (WORK-ORDER-2026-12-18-02 R1): a registration counts only once it has been read back
  // (src/utils/sidebarReadBack.js). The states below name what was read and what was not.
  const rb = reg.read_back && typeof reg.read_back === 'object' ? reg.read_back : null;
  if ( reg.registered === true ) {
    if ( rb && rb.read === true ) {
      const where = `${ rb.store && rb.store.table ? rb.store.table : 'ti_documents' }${ rb.store && rb.store.database ? ` (database ${ rb.store.database })` : '' }`;
      return { state: 'registered', read_back: true, granted: cfg.configured, store: rb.store || null,
        statement: `The document was registered in the user's sidebar and read back from it: row ${ reg.id } in ${ where }, `
          + `listed for user ${ rb.scope ? rb.scope.user_id : '?' }, tenant ${ rb.scope ? rb.scope.tenant_id : '?' }.` };
    }
    return { state: 'registered', read_back: false, granted: cfg.configured,
      statement: 'The renderer reports the document registered in the user\'s sidebar. It has not been read back.' };
  }
  if ( reg.script_reported && reg.script_reported.registered === true && rb ) {
    const state = rb.read !== true ? 'not_read_back' : ( ! rb.found ? 'not_found' : 'not_in_sidebar' );
    return {
      state, granted: cfg.configured, read: rb.read === true, found: rb.read === true ? !! rb.found : null,
      listed: rb.read === true && rb.found ? !! ( rb.sidebar && rb.sidebar.listed ) : null,
      ...( rb.sidebar && Array.isArray( rb.sidebar.not_listed_because ) ? { not_listed_because: rb.sidebar.not_listed_because } : {} ),
      ...( rb.cause ? { cause: rb.cause } : {} ),
      statement: `Not counted as registered: ${ reg.reason || 'the registration was not read back' }`,
    };
  }
  const reason = typeof reg.reason === 'string' ? reg.reason : ( typeof reg.error === 'string' ? reg.error : '' );
  if ( NO_USER_RE.test( reason ) ) {
    return {
      state: 'no_user_id', field: 'user_id', source: ctx.userIdSource || null,
      statement: 'Not registered: the spec carried no user_id (the field the renderer binds a sidebar entry to), and the session identity '
        + 'supplied none. This is not a gateway configuration fault.',
    };
  }
  if ( NOT_SET_RE.test( reason ) ) {
    if ( cfg.configured ) {
      return {
        state: 'granted_but_unseen', granted: true, keys_looked_for: keys, missing: [],
        statement: `Not registered: the connector holds ${ keys.join( ' and ' ) } and passed both to the script, and the script still `
          + 'reports them unset. The script reads names other than these: a render or architecture fault, not an environment gap.',
      };
    }
    if ( cfg.similar_present.length ) {
      return {
        state: 'configured_under_another_name', granted: false, keys_looked_for: keys, missing: cfg.missing, similar_present: cfg.similar_present,
        statement: `Not registered: the connector does not hold ${ cfg.missing.join( ' or ' ) }, and it does hold `
          + `${ cfg.similar_present.join( ', ' ) }, which resemble${ cfg.similar_present.length === 1 ? 's' : '' } it. Set the canonical name; `
          + 'a different credential is never read in its place.',
      };
    }
    return {
      state: 'not_configured', granted: false, keys_looked_for: keys, missing: cfg.missing, similar_present: [],
      statement: `Not registered: the connector holds neither ${ cfg.missing.join( ' nor ' ) } nor any name resembling ${ cfg.missing.length === 1 ? 'it' : 'them' }.`,
    };
  }
  return {
    state: 'refused', granted: cfg.configured, reason: reason || 'no reason given',
    statement: `Not registered: ${ cfg.configured ? 'the gateway configuration was passed to the script, and ' : '' }the registration failed: ${ reason || 'no reason given' }.`,
  };
}

export default { resolveGatewayConfig, rendererGatewayEnv, diagnoseSidebarRegistration, resetGatewayConfigLog,
  GATEWAY_URL_KEY, GATEWAY_URL_ALIAS, GATEWAY_ADMIN_KEY_KEY, GATEWAY_CONFIG_KEYS };
