// src/tools-memory/wp-memory.js
// Memory handlers on the gateway's Postgres memory table (v13.59.0; the file
// keeps its WordPress-era name). Until v13.59.0 an owner connector sent these
// calls to the WordPress plugin's MySQL store; see the routing note below.
//
// Replaces the SQLite-based handlers in memory-write.js, memory-read.js,
// memory-search.js, memory-delete.js, memory-list.js, and
// memory-get-session-context.js when TS_TENANT_GATEWAY_URL + TS_CLIENT_API_KEY
// are both set.
//
// All six memory_* tools keep identical names, input schemas, and response
// shapes. Claude sees no difference. Only the storage layer changes.
//
// Performance note: each tool call makes one HTTP request to the gateway's
// /memory/* endpoints (from v13.59.0; the WordPress plugin REST API before). This is acceptable because memory operations
// are session-boundary events, not per-turn calls. The gain — permanent
// storage independent of Railway uptime — outweighs the latency cost.

import {
  memoryWriteSchema,
  memoryReadSchema,
  memorySearchSchema,
  memoryDeleteSchema,
  memoryListSchema,
  memorySessionContextSchema,
  memoryRecheckDueSchema,
  MAX_VALUE_LENGTH,
} from './schemas/index.js';
import { ToolError } from './errors.js';
// v13.39.0 (TENAX-2026-10-15-01 H-6, H-10): the shared write guard.
import { guardMemoryWrite, redactDeepForInjection } from './memoryWriteGuard.js';
// v13.41.0 (Gateway WO-ISO-276-001 A3): the account each memory call acts
// for. v13.62.0 (WORK-ORDER-2026-12-14-02 A-R2): only the tenant and user the
// gateway sends with the request; no environment variable names one.
import { resolveMemoryUserId } from '../utils/callContext.js';

/* =========================================================================
   HTTP helper
   ========================================================================= */

// ---------------------------------------------------------------------------
// v12.0.0: Tenant-aware config and fetch.
// v13.59.0 (WORK-ORDER-2026-12-13-03 Amendment 1, M3, M4; Brian, 2026-12-13:
// "the memory subsystem should be working in postgres memory table. wordpress
// memory was supposed to have been deprecated months ago"): every memory call
// goes to the gateway's /memory/* endpoints (routes/memory.js, the Postgres
// `memory` table, a drop-in for the WordPress plugin's API), whatever
// TS_CLIENT_MODE says. Until v13.59.0 that was the tenant-mode route only; an
// owner connector (TS_CLIENT_MODE unset or 'owner') sent every call to the
// WordPress REST API at AVA_MEMORY_WP_URL with X-Ava-Memory-Key, a store the
// gateway's recall surface does not read. That route is deleted: nothing here
// reads AVA_MEMORY_WP_URL or AVA_MEMORY_WP_KEY, and the WordPress store is
// left as it is (M7).
// The file keeps its name so every importer and earlier pin resolves.
// ---------------------------------------------------------------------------

/**
 * The gateway the memory calls go to.
 *
 * @param {object} [env]
 * @returns {{ gatewayUrl: string, apiKey: string, tenantId: string }}
 */
export function getGatewayConfig(env = process.env) {
  const gatewayUrl = (env.TS_TENANT_GATEWAY_URL || '').replace(/\/$/, '');
  const apiKey     = env.TS_CLIENT_API_KEY || '';
  const tenantId   = env.TS_TENANT_ID || '';
  if (!gatewayUrl || !apiKey) {
    throw new ToolError(
      'TENANT_GATEWAY_NOT_CONFIGURED',
      'TS_TENANT_GATEWAY_URL and TS_CLIENT_API_KEY must both be set: memory is the gateway\'s Postgres memory table (WordPress memory is retired from 13.59.0).',
      503,
    );
  }
  return { gatewayUrl, apiKey, tenantId };
}

/**
 * Unified memory fetch: the gateway's /memory/* endpoints, always.
 *
 * The gateway endpoints expect { api_key, user_id, ...payload } in the POST body.
 * The gateway validates the key, resolves the tenant_id, and namespaces the record.
 *
 * v13.62.0 (WORK-ORDER-2026-12-14-02 A-R2, A-R4): the identity is resolved
 * first, from the request's gateway context, and a call without one is
 * refused here with its caller named; nothing is sent and the configuration
 * is not read. `caller` is the tool (or probe) asking.
 *
 * @param {string} path
 * @param {object} [options]
 * @param {string} [caller]
 */
async function wpFetch(path, options = {}, caller = 'memory call') {
    const who = resolveMemoryUserId(caller);
    if (!who.ok) {
      throw new ToolError(who.code, who.reason, 400);
    }
    const { gatewayUrl, apiKey } = getGatewayConfig();
    // Remap owner memory paths to gateway memory paths
    // e.g. /write -> /memory/write, /read -> /memory/read
    const segment = path.replace(/^\//, '');
    const url = `${gatewayUrl}/memory/${segment}`;

    // Inject api_key into the POST body
    let body = {};
    if (options.body) {
      try { body = JSON.parse(options.body); } catch (_) {}
    }
    body.api_key = apiKey;

    // v13.41.0 (Gateway WO-ISO-276-001 A3): name the account. Gateway 2.277.0
    // refuses a memory request without one. v13.62.0: the account is the
    // gateway context's user, resolved above before any configuration was
    // read; the gateway checks it is an account on the api key's tenant.
    body.user_id = who.userId;

    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent':   'claude-connector (gateway-postgres-memory)',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
    } catch (netErr) {
      throw new ToolError(
        'TENANT_GATEWAY_NETWORK_ERROR',
        `Cannot reach tenant memory gateway at ${gatewayUrl}: ${netErr.message}`,
        503,
      );
    }

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      let detail = bodyText.slice(0, 300);
      try {
        const parsed = JSON.parse(bodyText);
        detail = parsed.error || parsed.message || detail;
      } catch (_) {}
      throw new ToolError(
        'TENANT_GATEWAY_API_ERROR',
        `Tenant memory gateway returned ${res.status}: ${detail}`,
        res.status >= 500 ? 502 : res.status,
      );
    }

    return res.json();
}

/* =========================================================================
   memory_write
   ========================================================================= */

export async function handleWpMemoryWrite(rawArgs) {
  const parsed = memoryWriteSchema.safeParse(rawArgs);
  if (!parsed.success) {
    throw new ToolError('VALIDATION_ERROR', 'Invalid input for memory_write.', 400, parsed.error.flatten());
  }
  const args = parsed.data;

  const serialisedValue = JSON.stringify(args.value);
  if (serialisedValue.length > MAX_VALUE_LENGTH) {
    throw new ToolError(
      'VALUE_TOO_LARGE',
      `Serialised value exceeds ${MAX_VALUE_LENGTH} characters (got ${serialisedValue.length}).`,
      400,
    );
  }

  // ── H-6 / H-10: the shared write guard, against the writer's visible scope ──
  //
  // The scope is read before the write: /stats for the count the capacity
  // ceiling applies to, /list?include_value=true for the values the duplicate
  // guard compares (the store's list is bounded at its most recent 500; in
  // tenant mode the gateway route re-checks against every row). If the scope
  // cannot be read the write is refused: a guard that cannot see what it
  // guards has not checked anything, and storing anyway is the fail-open.
  let scopeRows;
  let scopeCount;
  try {
    const [stats, listed] = await Promise.all([
      // Same call shapes as the /stats and handleWpMemoryList calls.
      wpFetch('/stats', {}, 'memory_write'),
      wpFetch('/list?include_value=true', {}, 'memory_write'),
    ]);
    // /stats counts every visible row; /list is bounded, so the true count
    // goes to the guard separately and the ceiling sees it even when the
    // listing was cut. Consolidation candidates come from the listed rows.
    scopeCount = (stats.categories || []).reduce((n, r) => n + (parseInt(r.count, 10) || 0), 0);
    scopeRows = (listed.entries || []).map((e) => ({ category: e.category, key: e.key ?? e.key_name, value: e.value, updated_at: e.updated_at }));
  } catch (err) {
    // v13.62.0 (A-R4): an identity refusal is reported as itself, not as an
    // unreadable store.
    if (err && typeof err.code === 'string' && err.code.startsWith('MEMORY_IDENTITY_')) throw err;
    throw new ToolError('MEMORY_GUARD_UNAVAILABLE',
      `Refused: the memory store's current entries could not be read to check this write (${err.message}). Nothing was stored; try again.`, 503);
  }
  const decision = guardMemoryWrite({
    category: args.category,
    key: args.key,
    value: args.value,
    scopeRows,
    scopeCount,
    recheckClass: args.recheck_class ?? null,
    recheckAfterDays: args.recheck_after_days ?? null,
  });
  if (!decision.ok) {
    const { ok: _ok, code, reason, ...details } = decision;
    throw new ToolError(code, reason, code === 'MEMORY_DUPLICATE' || code === 'MEMORY_AT_CAPACITY' ? 409 : 400,
      Object.keys(details).length ? details : null);
  }
  let storedValue = typeof args.value === 'string' ? JSON.stringify(decision.text) : decision.text;
  try { JSON.parse(storedValue); } catch { storedValue = JSON.stringify(decision.text); }

  // Calculate TTL ISO string if ttl_days provided.
  let ttl = null;
  if (args.ttl_days != null) {
    ttl = new Date(Date.now() + args.ttl_days * 86400000).toISOString();
  }

  const body = {
    category:       args.category,
    key_name:       args.key,
    value:          storedValue,
    tags:           JSON.stringify(args.tags || []),
    ttl,
    source_session: args.source_session ?? null,
    confidence:     args.confidence ?? 1.0,
    // v13.39.0 (H-10): the re-check obligation, decided by the shared guard.
    recheck_class:      decision.recheck.recheck_class,
    recheck_at:         decision.recheck.recheck_at,
    verified_source:    args.verified_source ?? null,
  };

  const result = await wpFetch('/upsert', {
    method:  'POST',
    body:    JSON.stringify(body),
  }, 'memory_write');

  return {
    success:    true,
    id:         result.id,
    operation:  result.operation,
    updated_at: result.updated_at,
    redactions: decision.redactions.length ? decision.redactions : undefined,
    recheck_class: decision.recheck.recheck_class,
    recheck_at: decision.recheck.recheck_at,
    recheck_inferred: decision.recheck.recheck_class ? decision.recheck.inferred : undefined,
  };
}

/* =========================================================================
   memory_recheck_due  (v13.39.0, TENAX-2026-10-15-01 H-10)
   ========================================================================= */

export async function handleWpMemoryRecheckDue(rawArgs) {
  const parsed = memoryRecheckDueSchema.safeParse(rawArgs || {});
  if (!parsed.success) {
    throw new ToolError('VALIDATION_ERROR', 'Invalid input for memory_recheck_due.', 400, parsed.error.flatten());
  }
  const result = await wpFetch(`/recheck-due?limit=${parsed.data.limit}`, {}, 'memory_recheck_due');
  return {
    entries: redactDeepForInjection(result.entries || []),
    count: result.count ?? (result.entries || []).length,
    note: 'Each entry is due to be re-verified by reading its artefact. Nothing has been removed or demoted.',
  };
}

/* =========================================================================
   memory_read
   ========================================================================= */

export async function handleWpMemoryRead(rawArgs) {
  const parsed = memoryReadSchema.safeParse(rawArgs);
  if (!parsed.success) {
    const flat = parsed.error.flatten();
    const message =
      flat?.formErrors?.[0] ||
      Object.values(flat?.fieldErrors || {}).flat()[0] ||
      'Invalid input for memory_read.';

    if (message.includes('At least one of category, key, or a non-empty tags')) {
      throw new ToolError('NO_FILTER_PROVIDED', message, 400, flat);
    }
    throw new ToolError('VALIDATION_ERROR', message, 400, flat);
  }
  const args = parsed.data;

  const params = new URLSearchParams();
  if (args.category) params.set('category', args.category);
  if (args.key)      params.set('key', args.key);
  if (args.tags && args.tags.length > 0) params.set('tags', args.tags.join(','));
  if (args.limit)    params.set('limit', String(args.limit));

  const result = await wpFetch(`/read?${params.toString()}`, {}, 'memory_read');

  // v13.39.0 (H-6): redaction before injection, as on the SQLite store.
  return {
    entries: redactDeepForInjection(result.entries || []),
    count:   result.count ?? 0,
  };
}

/* =========================================================================
   memory_search
   ========================================================================= */

export async function handleWpMemorySearch(rawArgs) {
  const parsed = memorySearchSchema.safeParse(rawArgs);
  if (!parsed.success) {
    throw new ToolError('VALIDATION_ERROR', 'Invalid input for memory_search.', 400, parsed.error.flatten());
  }
  const args = parsed.data;

  const result = await wpFetch('/search', {
    method: 'POST',
    body:   JSON.stringify({
      query:    args.query,
      category: args.category ?? null,
      limit:    args.limit,
    }),
  }, 'memory_search');

  // v13.53.0 (WORK-ORDER-2026-12-03-03 E1.3, E1.4, E1.5; gateway 2.405.0):
  // what the gateway's search did travels with its entries. Until 13.52.0
  // only entries and count were forwarded, so a page of word matches reached
  // the model with nothing to say it was a fallback from the phrase, nor how
  // many entries the page was drawn from. `headline` leads, and is null for a
  // phrase answer. Fields the gateway does not send (an older gateway) are
  // omitted rather than invented.
  const out = {};
  if (result.headline !== undefined) out.headline = result.headline;
  out.entries = redactDeepForInjection(result.entries || []);
  out.count   = result.count ?? 0;
  out.query   = args.query;
  for (const field of ['total', 'population', 'population_exact', 'tier_reached', 'coverage', 'tokens_matched', 'tokens_missed', 'excluded_terms', 'scanned']) {
    if (result[field] !== undefined) out[field] = result[field];
  }
  return out;
}

/* =========================================================================
   memory_delete
   ========================================================================= */

export async function handleWpMemoryDelete(rawArgs) {
  const parsed = memoryDeleteSchema.safeParse(rawArgs);
  if (!parsed.success) {
    throw new ToolError('VALIDATION_ERROR', 'Invalid input for memory_delete.', 400, parsed.error.flatten());
  }
  const args = parsed.data;

  const params = new URLSearchParams({
    category: args.category,
    key_name: args.key,
  });

  const result = await wpFetch(`/delete?${params.toString()}`, { method: 'DELETE' }, 'memory_delete');

  return {
    success: true,
    deleted: result.deleted ?? false,
    key:     args.key,
    category: args.category,
  };
}

/* =========================================================================
   memory_list
   ========================================================================= */

export async function handleWpMemoryList(rawArgs) {
  const parsed = memoryListSchema.safeParse(rawArgs);
  if (!parsed.success) {
    throw new ToolError('VALIDATION_ERROR', 'Invalid input for memory_list.', 400, parsed.error.flatten());
  }
  const args = parsed.data;

  const params = new URLSearchParams();
  if (args.category)     params.set('category', args.category);
  if (args.include_value) params.set('include_value', 'true');

  const result = await wpFetch(`/list?${params.toString()}`, {}, 'memory_list');

  return {
    entries:     redactDeepForInjection(result.entries || []),
    total:       result.total ?? 0,
    by_category: result.by_category ?? {},
  };
}

/* =========================================================================
   memory_get_session_context
   ========================================================================= */

export async function handleWpMemoryGetSessionContext(rawArgs) {
  const parsed = memorySessionContextSchema.safeParse(rawArgs || {});
  if (!parsed.success) {
    throw new ToolError('VALIDATION_ERROR', 'Invalid input for memory_get_session_context.', 400, parsed.error.flatten());
  }
  const args = parsed.data;

  const params = new URLSearchParams();
  if (args.context_hint)        params.set('context_hint', args.context_hint);
  if (args.conversations_limit) params.set('conversations_limit', String(args.conversations_limit));

  const result = await wpFetch(`/session-context?${params.toString()}`, {}, 'memory_get_session_context');

  // Return the response in the exact shape the connector's callers expect.
  //
  // SPEC-2026-09-06 Section 3.5. This is an explicit field whitelist, not a
  // spread, so a field added upstream is DROPPED here rather than forwarded.
  // The gateway's new `tiered` array would therefore have been assembled,
  // serialised, sent, and then discarded one function short of the model --
  // the retrieval would have looked correct in every gateway log and changed
  // nothing the model could see.
  //
  // `tiered` is defaulted to an empty array rather than left undefined so that
  // a gateway running a pre-tiering build yields a readable empty result
  // instead of an absent key that a caller would have to guard. (Until
  // v13.59.0 the WordPress memory router, which was never ported, was the
  // other case; this client no longer calls it.)
  return {
    context:             redactDeepForInjection(result.context),
    assembled_at:        result.assembled_at,
    entry_count:         result.entry_count,
    context_hint:        result.context_hint ?? null,
    conversations_mode:  result.conversations_mode,
    conversations_tiers: result.conversations_tiers ?? {
      exact: 0, related: 0, associative: 0, recency: 0,
    },
    tiered:              Array.isArray( result.tiered ) ? redactDeepForInjection( result.tiered ) : [],
    // v13.39.0 (H-10): the gateway's past-due list. Whitelisted here for the
    // same reason as `tiered`: a field this function does not copy never
    // reaches the model. Defaulted so a pre-2.262.0 gateway reads as empty.
    recheck_due:         Array.isArray( result.recheck_due ) ? redactDeepForInjection( result.recheck_due ) : [],
  };
}

/* =========================================================================
   Gateway reachability probe (boot; reported on /health)
   ========================================================================= */

/** What the reachability probe does not establish (A-R5), stated on every report. */
export const REACHABILITY_NOT_VERIFIED = Object.freeze([
  'the api key (TS_CLIENT_API_KEY) or the tenant it names',
  'any account',
  'any memory row, count or fold version',
]);

/**
 * A tenant-level reachability probe of the gateway this connector's memory
 * uses (v13.62.0, WORK-ORDER-2026-12-14-02 A-R5, A.3).
 *
 * Until v13.62.0 the boot and every /health request took a "health snapshot"
 * by calling /memory/stats. That call names an account, and a boot or a
 * /health request has no request context and so no account: it was refused
 * every time ("[memory] health snapshot failed: Tenant memory refused: no
 * account is named"), which logged as a failed health check when nothing was
 * wrong. A.3's falsifier held: the failing call was a probe with no
 * legitimate per-call context, not a memory call, so the repair is this
 * reclassification alone. A check that cannot name an account is not a
 * memory health check, so this is not reported as one.
 *
 * It asks the gateway's unauthenticated GET /health/live (Gateway server.js)
 * whether the configured gateway answers. It sends no api key and calls no
 * /memory route (A-R2: no memory call reaches the network without a
 * resolved tenant and user). REACHABILITY_NOT_VERIFIED is in every result.
 * Never throws.
 *
 * @param {object} [o]
 * @param {Function} [o.fetchImpl]
 * @param {number} [o.timeoutMs]
 * @param {object} [o.env]
 * @returns {Promise<object>}
 */
export async function probeGatewayReachability({ fetchImpl = fetch, timeoutMs = 5000, env = process.env } = {}) {
  const base = {
    kind:                     'reachability',
    health_check_of_an_account: false,
    store:                    'gateway-postgres',
    probed_at:                new Date().toISOString(),
    not_verified:             [...REACHABILITY_NOT_VERIFIED],
  };
  let gatewayUrl;
  try {
    ({ gatewayUrl } = getGatewayConfig(env));
  } catch (err) {
    return { ...base, url: null, reachable: false, status: null, ms: null, error: err.message };
  }
  const url = `${gatewayUrl}/health/live`;
  const started = Date.now();
  try {
    const res = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
    return { ...base, url, reachable: res.ok, status: res.status, ms: Date.now() - started,
      ...(res.ok ? {} : { error: `the gateway answered ${res.status}` }) };
  } catch (err) {
    return { ...base, url, reachable: false, status: null, ms: Date.now() - started, error: err.message };
  }
}
