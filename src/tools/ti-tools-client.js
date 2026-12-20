// src/tools/ti-tools-client.js
//
// Thin client for the gateway's server-to-server /ti-tools endpoints, plus the
// session-identity resolver used by the Postgres-primary profile tools.
//
// Identity is resolved per call, in priority order, so it is concurrency-safe
// and never hardcoded to a single user:
//   1. per-call context supplied by the gateway on a proxied /tool-call
//   2. explicit tenant_id / user_id on the tool args
//   3. the connector session context (seeded at ts_gateway_session_init)
//   4. tenant only: TS_TENANT_ID (the owner connector's own tenant)
//
// When the user cannot be resolved, callers fall back to PROFILES.md on the
// volume (the store's designed degradation path).

import { log } from "../utils/logger.js";
import { getCurrentUser } from "../tools-self-model/sessionContext.js";
// v13.70.0 (WORK-ORDER-2026-12-15-01 Part B, R-B2): the admin route to the gateway is resolved in one place, which the
// renderer grant (render-tools.js) also calls. The rules are the ones this file applied before: GATEWAY_URL, else
// TS_TENANT_GATEWAY_URL, one trailing slash removed; GATEWAY_ADMIN_KEY trimmed.
import { resolveGatewayConfig } from "../utils/gatewayConfig.js";

const GATEWAY_CONFIG = resolveGatewayConfig();
const GATEWAY_URL = GATEWAY_CONFIG.url;
const ADMIN_KEY   = GATEWAY_CONFIG.admin_key;
// Default per-call budget. v13.26.0 made it overridable per call rather than
// raising it globally: the profile endpoints are small and fast and should keep
// failing quickly, while a full-page ingest carries megabytes and a Postgres
// transaction. All four pre-existing callers are unaffected.
const TIMEOUT_MS  = 5000;
const INGEST_TIMEOUT_MS = parseInt(process.env.WEB_SOURCE_INGEST_TIMEOUT_MS || "20000", 10);

/** True when the connector is configured to reach the gateway ti-tools API. */
export function gatewayConfigured() {
  return Boolean(GATEWAY_URL && ADMIN_KEY);
}

function firstNonEmpty(...vals) {
  for (const v of vals) {
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim();
  }
  return null;
}

/**
 * Resolve { tenantId, userId } for the current call.
 * @param {object|null} context  Per-call { tenant_id, user_id } from the gateway.
 * @param {object|null} args     Tool args (may carry tenant_id / user_id).
 * @returns {{ tenantId: string|null, userId: string|null }}
 */
export function resolveSessionIdentity(context = null, args = null) {
  const ctxTenant = context && (context.tenant_id ?? context.tenantId);
  const ctxUser   = context && (context.user_id  ?? context.userId);
  const argTenant = args && (args.tenant_id ?? args.tenantId);
  const argUser   = args && (args.user_id  ?? args.userId);

  let sc = { tenantId: null, userId: null };
  try { sc = getCurrentUser() || sc; } catch { /* self-model may be disabled */ }

  const tenantId = firstNonEmpty(ctxTenant, argTenant, sc.tenantId, process.env.TS_TENANT_ID);
  const userId   = firstNonEmpty(ctxUser, argUser, sc.userId);
  return { tenantId, userId };
}

async function callGateway(method, path, { body = null, query = null, timeoutMs = TIMEOUT_MS } = {}) {
  if (!gatewayConfigured()) {
    const err = new Error("gateway_not_configured");
    err.code = "gateway_not_configured";
    throw err;
  }
  let url = `${GATEWAY_URL}${path}`;
  if (query) {
    const qs = new URLSearchParams(
      Object.entries(query).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])
    ).toString();
    if (qs) url += `?${qs}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Admin-Key": ADMIN_KEY,
        "User-Agent": "claude-connector/12.26.0 (ti-tools-client)",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    let json = null;
    try { json = await resp.json(); } catch { json = null; }
    return { status: resp.status, ok: resp.ok, json };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read a user's profile from Postgres.
 *
 * 13.55.0 (WORK-ORDER-2026-12-12-05 R10, R13): a 404 now passes the gateway's
 * body through (from Gateway 2.429.0: revision, the base a first write sends,
 * and freshness / freshness_line, the visible count). An older gateway sends
 * none of them, and none is invented.
 *
 * @returns {Promise<{existing:boolean, content?:string, revision?:number, updated_at?:string, source?:string, freshness?:object, freshness_line?:string}>}
 * @throws on network / non-(200|404) responses.
 */
export async function profileReadRemote(tenantId, userId) {
  const { status, json } = await callGateway("POST", "/ti-tools/profile-read", {
    body: { tenant_id: tenantId, user_id: userId },
  });
  if (status === 200) return { existing: true, ...(json || {}) };
  if (status === 404) return { ...(json || {}), existing: false };
  const err = new Error(`profile-read failed: HTTP ${status}`);
  err.status = status;
  throw err;
}

/**
 * Write a user's profile to Postgres.
 *
 * 13.55.0 (WORK-ORDER-2026-12-12-05 R10): baseRevision, when given, is sent as
 * base_revision; Gateway 2.429.0 refuses the write (409
 * refused_stale_base_revision) unless it is the current revision.
 *
 * @returns {Promise<object>} the gateway response body ({ ok, changed, revision, ... }).
 * @throws on network / non-2xx responses; err.status and err.body carry the
 *   gateway's answer (a 409 refusal names its outcome).
 */
export async function profileWriteRemote({ tenantId, userId, mode, content, section, reason, source, baseRevision, removeSections, calibration, writer }) {
  const body = { tenant_id: tenantId, user_id: userId, mode, content, section, reason, source };
  if (baseRevision !== undefined && baseRevision !== null) body.base_revision = baseRevision;
  // 13.69.0 (WORK-ORDER-2026-12-15-01): optional, for personality_write. The
  // gateway route has accepted both since 2.428.0 (remove_sections for a
  // replace, calibration for mode calibration). Omitted when not given, so
  // profile_write_person's calls are unchanged.
  if (Array.isArray(removeSections)) body.remove_sections = removeSections;
  if (calibration && typeof calibration === 'object' && !Array.isArray(calibration)) body.calibration = calibration;
  // 13.73.0 (WORK-ORDER-2026-12-20-01 C5): which tool made the write, kept in
  // the gateway's revision history from Gateway 2.450.0. An older gateway
  // ignores it.
  if (writer) body.writer = writer;
  const { status, ok, json } = await callGateway("POST", "/ti-tools/profile-write", { body });
  if (!ok) {
    const err = new Error(`profile-write failed: HTTP ${status}`);
    err.status = status;
    err.body = json;
    throw err;
  }
  return json || {};
}

/**
 * Aggregate module frequency for a user from self_model.
 * @returns {Promise<Array<{module_id:string, sessions_total:number, sessions_active:number, frequency:number}>>}
 * @throws on network / non-2xx responses.
 */
export async function moduleFrequencyRemote(tenantId, userId) {
  const { status, ok, json } = await callGateway("POST", "/ti-tools/module-frequency", {
    body: { tenant_id: tenantId, user_id: userId },
  });
  if (!ok) {
    const err = new Error(`module-frequency failed: HTTP ${status}`);
    err.status = status;
    throw err;
  }
  return Array.isArray(json?.modules) ? json.modules : [];
}

/**
 * Resolve the effective assistant name for a user.
 * @returns {Promise<{assistant_name:string, source:string}>}
 * @throws on network / non-2xx responses.
 */
export async function assistantNameRemote(tenantId, userId) {
  const { status, ok, json } = await callGateway("GET", "/ti-tools/assistant-name", {
    query: { tenant_id: tenantId, user_id: userId },
  });
  if (!ok) {
    const err = new Error(`assistant-name failed: HTTP ${status}`);
    err.status = status;
    throw err;
  }
  return json || { assistant_name: "Ava", source: "default" };
}

/**
 * Forward a fetched page's FULL text to the gateway for passive ingestion.
 * v13.26.0.
 *
 * Sends the page and nothing else. There is deliberately no tenant_id, no
 * user_id, no session and no query in this body: the stored artefact is the
 * public page, and the gateway attaches no identity to it either (it never
 * passes confirmedBy, so web_sources.confirmed_by stays NULL by construction).
 *
 * The gateway answers 200 with `ingested: false` for a page its authority gate
 * declines. That is a normal outcome, NOT an error, and is why this returns the
 * body rather than throwing on a refusal -- the connector holds no authority
 * model and must not infer one from status codes.
 *
 * @param {{url: string, text: string, title?: string|null,
 *          stream_truncated?: boolean}} payload
 * @returns {Promise<object>} The gateway's decision.
 * @throws on network failure, timeout, or a non-2xx response.
 */
export async function webSourceIngestRemote(payload) {
  const { status, ok, json } = await callGateway("POST", "/ti-tools/web-source-ingest", {
    body: payload,
    timeoutMs: INGEST_TIMEOUT_MS,
  });
  if (!ok) {
    const err = new Error(`web-source-ingest failed: HTTP ${status}`);
    err.status = status;
    throw err;
  }
  return json || { ingested: false, reason: "no_response_body" };
}

/**
 * Build the error thrown for a non-2xx books response. The gateway answers a
 * refusal with { error: <code>, message, detail }, and the code is what the
 * tool reports, so it is carried rather than flattened into the message.
 * @param {string} label
 * @param {number} status
 * @param {object|null} json
 * @returns {Error}
 */
function booksError(label, status, json) {
  const err = new Error((json && json.message) || `${label} failed: HTTP ${status}`);
  err.status = status;
  err.code = (json && typeof json.error === "string") ? json.error : `http_${status}`;
  err.detail = (json && json.detail) || null;
  return err;
}

/**
 * One account's reading list from Postgres. v13.28.0, BOOKS-READ AUTHORITY
 * CUTOVER s6.1. reading_log is the source of truth; BOOKS_READ.md is not read.
 *
 * @param {string} tenantId
 * @param {string|number} userId  ti_users.id
 * @returns {Promise<{entries: Array<object>, last_updated: string|null}>}
 * @throws on network failure, timeout, or a non-2xx response (err.code carries
 *   the gateway's named error, e.g. account_not_found).
 */
export async function booksReadRemote(tenantId, userId) {
  const { status, ok, json } = await callGateway("POST", "/ti-tools/books-read", {
    body: { tenant_id: tenantId, user_id: userId },
  });
  if (!ok) throw booksError("books-read", status, json);
  return {
    entries: Array.isArray(json?.entries) ? json.entries : [],
    last_updated: json?.last_updated || null,
  };
}

/**
 * Record a completed reading in Postgres. v13.28.0, s6.2. The gateway refuses a
 * book the vault does not hold with the named error book_not_in_vault.
 *
 * @param {{tenantId: string, userId: string|number, title: string, author: string,
 *          dateRead: string, genre: string, note: string}} args
 * @returns {Promise<object>} The written entry, with the vault's stored title and author.
 * @throws on network failure, timeout, or a non-2xx response.
 */
export async function booksLogWriteRemote({ tenantId, userId, title, author, dateRead, genre, note }) {
  const { status, ok, json } = await callGateway("POST", "/ti-tools/books-log-write", {
    body: { tenant_id: tenantId, user_id: userId, title, author, date_read: dateRead, genre, note },
  });
  if (!ok) throw booksError("books-log-write", status, json);
  return json?.entry || {};
}
