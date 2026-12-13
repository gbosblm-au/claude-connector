// src/tools-memory/index.js
// Aggregator for the Memory MCP subsystem.
//
// Store selection (in priority order), from v13.59.0 (WORK-ORDER-2026-12-13-03
// Amendment 1, M1, M3, M4):
//   1. The gateway's Postgres `memory` table - when TS_TENANT_GATEWAY_URL +
//      TS_CLIENT_API_KEY are set. Every memory_* tool routes to the gateway's
//      /memory/* endpoints (routes/memory.js), which is the store the gateway's
//      recall (memory_search over search_norm) reads. The account is the
//      per-call user the gateway sends, else TS_CLIENT_USER_ID.
//   2. SQLite fallback - when MEMORY_AUTH_TOKEN is set (legacy / local dev).
//      Original behaviour unchanged.
//   3. Disabled - when neither is configured.
// Until v13.59.0, option 1 was the WordPress plugin's MySQL store
// (AVA_MEMORY_WP_URL + AVA_MEMORY_WP_KEY, "store=mysql-primary"), and the
// gateway route was taken only in tenant mode. The WordPress route, its boot
// ping and the three ava_memory_* tools are retired; the WordPress store is not
// touched (M7), and the boot line labels it deprecated when its variables are
// still set.

import { resolveMemoryUserId } from '../utils/callContext.js';
import { log } from '../utils/logger.js';
import { asToolResult, formatToolError } from './errors.js';

// SQLite imports - lazy to avoid crashing when better-sqlite3 is unavailable.
let _sqliteHandlers = null;
let _sqliteInit     = null;
let _sqliteHealth   = () => ({ enabled: false });

// WordPress handlers - always importable (pure fetch, no native deps).
import {
  handleWpMemoryWrite,
  handleWpMemoryRead,
  handleWpMemorySearch,
  handleWpMemoryDelete,
  handleWpMemoryList,
  handleWpMemoryGetSessionContext,
  handleWpMemoryRecheckDue,
  getWpMemoryHealthSnapshot,
} from './wp-memory.js';

export {
  memoryWriteToolDefinition,
  memoryReadToolDefinition,
  memorySearchToolDefinition,
  memoryDeleteToolDefinition,
  memoryListToolDefinition,
  memoryGetSessionContextToolDefinition,
  memoryRecheckDueToolDefinition,
  ALL_MEMORY_TOOL_DEFINITIONS,
} from './definitions.js';

// Which store is active for this deployment.
// Resolved once at initMemorySubsystem() time.
let _activeStore = 'disabled'; // 'gateway' | 'sqlite' | 'disabled'

/**
 * Initialise the memory subsystem. Called once at server boot by server-http.js.
 * Determines active store; for SQLite, also opens the database file and starts
 * the TTL worker.
 */
/**
 * Whether the gateway memory route is configured (v13.59.0, M1).
 *
 * @param {object} [env]
 * @returns {boolean}
 */
export function gatewayMemoryConfigured(env = process.env) {
  return Boolean(String(env.TS_TENANT_GATEWAY_URL || '').trim() && String(env.TS_CLIENT_API_KEY || '').trim());
}

/**
 * The boot lines for the memory store (M1, M5): which store, selected by which
 * variables, for which account, with its visible rows and fold versions; and,
 * when the WordPress variables are still set, that store labelled deprecated.
 * Pure: from the configuration and one health snapshot.
 *
 * @param {object} o
 * @param {object} o.env
 * @param {object|null} o.snap   getWpMemoryHealthSnapshot(), or null when not taken.
 * @param {{ ok: boolean, userId?: number, source?: string, reason?: string }} o.who  resolveMemoryUserId().
 * @returns {string[]}
 */
export function memoryBootLines({ env, snap, who }) {
  const url = String(env.TS_TENANT_GATEWAY_URL || '').replace(/\/$/, '');
  const lines = [];
  const account = who && who.ok ? `user ${who.userId} (${who.source})` : `no account named (${who ? who.reason : 'not resolved'}): calls are refused until TS_CLIENT_USER_ID is set or a gateway call names one`;
  lines.push(`[memory] store=gateway-postgres: the gateway's Postgres memory table via ${url}/memory (selected by TS_TENANT_GATEWAY_URL + TS_CLIENT_API_KEY); account ${account}`);
  if (snap && snap.enabled) {
    const folds = Array.isArray(snap.norm_versions)
      ? snap.norm_versions.map((v) => `${v.norm_version === null ? 'unfolded' : `fold ${v.norm_version}`}: ${v.count}`).join(', ')
      : 'fold versions not reported (the gateway is older than 2.432.0)';
    lines.push(`[memory] recall surface: ${snap.table || 'memory'} table, ${snap.entry_count} row(s) visible to this account${snap.scope ? ` (${snap.scope})` : ''}; ${folds}`);
  } else if (snap) {
    lines.push(`[memory] recall surface not measured: ${snap.error || 'the stats call failed'}. Tools will surface the error on first call.`);
  }
  if (String(env.AVA_MEMORY_WP_URL || '').trim()) {
    lines.push(`[memory] WordPress store at ${String(env.AVA_MEMORY_WP_URL).replace(/\/$/, '')}: DEPRECATED. Not read, written or pinged by this connector from 13.59.0 (WORK-ORDER-2026-12-13-03 Amendment 1); left intact (M7). Remove AVA_MEMORY_WP_URL and AVA_MEMORY_WP_KEY once its records are accounted for.`);
  }
  return lines;
}

export async function initMemorySubsystem({
  dbPath = process.env.MEMORY_DB_PATH || process.env.DB_PATH || '/data/memory.db',
  ttlIntervalMs = parseInt(process.env.TTL_WORKER_INTERVAL_MS || '3600000', 10),
} = {}) {

  const sqliteConfigured = !!process.env.MEMORY_AUTH_TOKEN;

  if (gatewayMemoryConfigured()) {
    _activeStore = 'gateway';
    const who = resolveMemoryUserId();
    // The stats call needs an account; without one it is not made, and the
    // line says why rather than reporting a failure.
    let snap = null;
    if (who.ok) {
      try {
        snap = await getWpMemoryHealthSnapshot();
      } catch (err) {
        snap = { enabled: false, error: err.message };
      }
    }
    for (const line of memoryBootLines({ env: process.env, snap, who })) log(snap && !snap.enabled ? 'warn' : 'info', line);
    return;
  }

  if (sqliteConfigured) {
    _activeStore = 'sqlite';
    log('info', `[memory] store=sqlite at ${dbPath}`);

    try {
      const { initDb } = await import('./db.js');
      const { startTtlWorker } = await import('./ttlExpiry.js');
      const handlers = await import('./memory-write.js').then(async () => ({
        write:          (await import('./memory-write.js')).handleMemoryWrite,
        read:           (await import('./memory-read.js')).handleMemoryRead,
        search:         (await import('./memory-search.js')).handleMemorySearch,
        delete:         (await import('./memory-delete.js')).handleMemoryDelete,
        list:           (await import('./memory-list.js')).handleMemoryList,
        sessionContext: (await import('./memory-get-session-context.js')).handleMemoryGetSessionContext,
        recheckDue:     (await import('./memory-recheck-due.js')).handleMemoryRecheckDue,
      }));

      _sqliteHandlers = handlers;

      initDb(dbPath);
      log('info', `[memory] sqlite initialised at ${dbPath} (WAL mode)`);
      startTtlWorker({ intervalMs: ttlIntervalMs });
      log('info', `[memory] TTL worker started (interval ${ttlIntervalMs}ms)`);

      const { getDb } = await import('./db.js');
      _sqliteHealth = () => {
        try {
          const db  = getDb();
          const now = new Date().toISOString();
          const rows = db.prepare(
            'SELECT category, COUNT(*) AS n FROM memories WHERE (ttl IS NULL OR ttl > ?) GROUP BY category',
          ).all(now);
          const byCategory = {};
          let total = 0;
          for (const r of rows) {
            byCategory[r.category] = r.n;
            total += r.n;
          }
          return { enabled: true, store: 'sqlite', entry_count: total, by_category: byCategory };
        } catch (err) {
          return { enabled: false, store: 'sqlite', error: err.message };
        }
      };
    } catch (err) {
      log('error', `[memory] sqlite init failed: ${err.message}. Memory disabled.`);
      _activeStore = 'disabled';
    }
    return;
  }

  _activeStore = 'disabled';
  log('info', '[memory] disabled. Set TS_TENANT_GATEWAY_URL + TS_CLIENT_API_KEY (the gateway\'s Postgres memory table) or MEMORY_AUTH_TOKEN (SQLite) to enable.'
    + (String(process.env.AVA_MEMORY_WP_URL || '').trim() ? ' AVA_MEMORY_WP_URL is set, and is not read: WordPress memory is retired from 13.59.0.' : ''));
}

/**
 * Dispatch a memory tool call to the active store.
 */
export async function dispatchMemoryTool(name, args) {
  try {
    if (_activeStore === 'gateway') {
      return asToolResult(await dispatchToGateway(name, args || {}));
    }

    if (_activeStore === 'sqlite' && _sqliteHandlers) {
      return asToolResult(await dispatchToSqlite(name, args || {}));
    }

    // Disabled.
    return {
      content: [{ type: 'text', text: JSON.stringify({
        error: 'Memory subsystem is disabled. Set TS_TENANT_GATEWAY_URL + TS_CLIENT_API_KEY or MEMORY_AUTH_TOKEN.',
        code:  'MEMORY_DISABLED',
      }, null, 2) }],
      isError: true,
    };
  } catch (err) {
    log('warn', `[memory] ${name} failed: ${err.message}`);
    return formatToolError(err);
  }
}

async function dispatchToGateway(name, args) {
  switch (name) {
    case 'memory_write':               return handleWpMemoryWrite(args);
    case 'memory_read':                return handleWpMemoryRead(args);
    case 'memory_search':              return handleWpMemorySearch(args);
    case 'memory_delete':              return handleWpMemoryDelete(args);
    case 'memory_list':                return handleWpMemoryList(args);
    case 'memory_get_session_context': return handleWpMemoryGetSessionContext(args);
    case 'memory_recheck_due':         return handleWpMemoryRecheckDue(args);
    default: throw new Error(`Unknown memory tool: ${name}`);
  }
}

async function dispatchToSqlite(name, args) {
  const h = _sqliteHandlers;
  switch (name) {
    case 'memory_write':               return h.write(args);
    case 'memory_read':                return h.read(args);
    case 'memory_search':              return h.search(args);
    case 'memory_delete':              return h.delete(args);
    case 'memory_list':                return h.list(args);
    case 'memory_get_session_context': return h.sessionContext(args);
    case 'memory_recheck_due':         return h.recheckDue(args);
    default: throw new Error(`Unknown memory tool: ${name}`);
  }
}

/**
 * Names of the six memory tools - used by server-http.js for fast routing.
 */
export const MEMORY_TOOL_NAMES = new Set([
  'memory_write',
  'memory_read',
  'memory_search',
  'memory_delete',
  'memory_list',
  'memory_get_session_context',
  // v13.39.0 (TENAX-2026-10-15-01 H-10).
  'memory_recheck_due',
]);

/**
 * Health snapshot for the /health endpoint.
 */
export async function getMemoryHealthSnapshot() {
  if (_activeStore === 'gateway') return getWpMemoryHealthSnapshot();
  if (_activeStore === 'sqlite') return _sqliteHealth();
  return { enabled: false, store: 'disabled' };
}

/**
 * Whether memory is active (either store). Used by server-http.js.
 */
export function isMemoryEnabled() {
  return _activeStore !== 'disabled';
}
