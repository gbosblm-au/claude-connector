// src/utils/callContext.js  (claude-connector v13.41.0; v13.62.0)
// ---------------------------------------------------------------------------
// The identity of the caller of ONE tool call, for the code that call runs.
//
// WHY THIS EXISTS (WO-ISO-276-001 A3, the connector half)
// ------------------------------------------------------
// In tenant mode every memory_* tool calls the gateway's /memory/* routes.
// Until Gateway 2.277.0 those routes accepted a request with no user_id and
// fell back to tenant-wide rows: every account on the tenant read the same
// ownerless rows, and an ownerless write became readable by all of them. The
// gateway now refuses a memory request that does not name an account on the
// api key's tenant. This module is how the connector names one.
//
// The gateway sends { tenant_id, user_id } as `context` with every proxied
// tool call (POST /tool-call). dispatchToolCall() opens a scope with
// runWithCallContext(); anything the call awaits reads it back with
// currentCallContext(), without a parameter threaded through every handler.
// AsyncLocalStorage keeps concurrent calls apart: two users' calls in flight
// at once each see their own identity.
//
// v13.62.0 (WORK-ORDER-2026-12-14-02 Part A; Brian, 2026-12-14: "CLIENT USER
// ID should be provided by the gateway not set as a variable. A single tenant
// may have multiple users so hardcoding a variable will break the
// functionality."): the identity is the (tenant, user) pair the gateway sends
// with the request, and nothing else. Until v13.62.0 a call with no gateway
// context fell back to a process-wide environment variable naming one
// account, which would have made every such call on a multi-user tenant act
// as that one account. That fallback is removed, not deprecated or defaulted
// (A-R1, P1): no variable, file or setting can name the account.
//
// WHAT IS DELIBERATELY NOT USED
// -----------------------------
// - tools-self-model/sessionContext.js getCurrentUser(): a process-wide value
//   set by the last ts_gateway_session_init. With two sessions open it holds
//   whichever started last.
// - ti-tools-client.js resolveSessionIdentity(): the compile's resolver and
//   the working reference for it (A-R6). It is not replaced or duplicated
//   here (P2). Its first priority is the same gateway context read below;
//   its lower priorities (the tool's own arguments, the process-wide session
//   value, TS_TENANT_ID) are right for attributing a compile and wrong for
//   choosing whose memory rows to read or write, where a guess is a leak.
//
// RESOLUTION (resolveMemoryUserId)
// --------------------------------
//   1. The call's gateway context names a tenant and a user, and the user is
//      a positive whole number: that pair.
//   2. Otherwise a refusal, here, before anything is sent (A-R4), naming the
//      caller and saying no identity was available:
//        MEMORY_IDENTITY_UNAVAILABLE  no gateway context, or one that names
//                                     no tenant or no user;
//        MEMORY_IDENTITY_INVALID      a user_id that is not a positive whole
//                                     number.
//      The refusal says it never left this process, so it cannot be read in
//      the log as a gateway fault (P6).
// ---------------------------------------------------------------------------

import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

/** The refusal codes resolveMemoryUserId returns (A-R4). */
export const MEMORY_IDENTITY_CODES = Object.freeze( {
  UNAVAILABLE: 'MEMORY_IDENTITY_UNAVAILABLE',
  INVALID: 'MEMORY_IDENTITY_INVALID',
} );

/** The one source an account may come from. */
export const MEMORY_IDENTITY_SOURCE = 'gateway_request_context';

/**
 * @param {object|null|undefined} context  { tenant_id, user_id } as the gateway sends it.
 * @returns {{ tenantId: string|null, userId: unknown }}
 */
function normalise( context ) {
  if ( ! context || typeof context !== 'object' ) return { tenantId: null, userId: null };
  const t = context.tenant_id ?? context.tenantId ?? null;
  const u = context.user_id ?? context.userId ?? null;
  return {
    tenantId: t !== null && t !== undefined && String( t ).trim() !== '' ? String( t ).trim() : null,
    userId: u === undefined ? null : u,
  };
}

/**
 * Run `fn` with `context` as the current call's identity.
 *
 * @template T
 * @param {object|null|undefined} context
 * @param {() => T} fn
 * @returns {T}
 */
export function runWithCallContext( context, fn ) {
  return store.run( normalise( context ), fn );
}

/** The current call's identity, or null outside a call scope. */
export function currentCallContext() {
  return store.getStore() || null;
}

/**
 * A positive whole number, or null when the value is not one.
 *
 * @param {unknown} raw
 * @returns {number|null}
 */
export function positiveUserId( raw ) {
  const shaped = typeof raw === 'number' || ( typeof raw === 'string' && /^\s*\d+\s*$/.test( raw ) );
  const n = shaped ? Number( raw ) : NaN;
  return Number.isInteger( n ) && n > 0 ? n : null;
}

const LOCAL = 'Refused in this process before any request: nothing was sent to the gateway.';

/**
 * The (tenant, user) a memory call acts for: the pair the gateway sent with
 * this request, or a refusal. Reads no environment variable.
 *
 * @param {string} [caller]  What is asking, named in a refusal (a tool name,
 *                           'health_probe', 'boot').
 * @returns {{ ok: true, tenantId: string, userId: number, source: 'gateway_request_context' }
 *         | { ok: false, code: string, caller: string, reason: string }}
 */
export function resolveMemoryUserId( caller = 'memory call' ) {
  const who = String( caller || 'memory call' );
  const ctx = currentCallContext();
  const hasUser = Boolean( ctx ) && ctx.userId !== null && ctx.userId !== undefined && ctx.userId !== '';
  const hasTenant = Boolean( ctx && ctx.tenantId );
  if ( ! hasTenant || ! hasUser ) {
    const what = ! ctx || ( ! hasTenant && ! hasUser )
      ? 'this call carries no gateway request context naming a tenant and a user'
      : ( hasTenant
        ? `the gateway request context names tenant ${ JSON.stringify( ctx.tenantId ) } and no user`
        : 'the gateway request context names a user and no tenant' );
    return {
      ok: false, code: MEMORY_IDENTITY_CODES.UNAVAILABLE, caller: who,
      reason: `${ who }: no identity was available (${ what }). Memory acts only for the tenant and user the gateway sends with each call. ${ LOCAL }`,
    };
  }
  const id = positiveUserId( ctx.userId );
  if ( id === null ) {
    return {
      ok: false, code: MEMORY_IDENTITY_CODES.INVALID, caller: who,
      reason: `${ who }: the gateway request context sent user_id ${ JSON.stringify( ctx.userId ) }, which is not a positive whole number. ${ LOCAL }`,
    };
  }
  return { ok: true, tenantId: ctx.tenantId, userId: id, source: MEMORY_IDENTITY_SOURCE };
}

export default { runWithCallContext, currentCallContext, resolveMemoryUserId, positiveUserId, MEMORY_IDENTITY_CODES, MEMORY_IDENTITY_SOURCE };
