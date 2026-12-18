#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-15-01-render-mutations.mjs   (claude-connector 13.70.0)
 *
 * WORK-ORDER-2026-12-15-01 Amendments 1 and 2: Part B (the one gateway
 * resolver, the renderer grant, the registration diagnosis, user_id from the
 * session) and Part E MW2 (the write record). Every pin in
 * src/tests/wo-2026-12-15-01-render-gateway.test.js and
 * src/tests/wo-2026-12-15-01-write-record.test.js has a mutation that puts
 * one defect back on a scratch copy; its probe must go red there and be green
 * on the unmutated tree (scripts/mutation-verifier.mjs). Named apart from
 * scripts/verify-wo-2026-12-15-01-mutations.mjs, the personality order that
 * shares the id.
 *
 *   node scripts/verify-wo-2026-12-15-01-render-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const B  = 'src/tests/wo-2026-12-15-01-render-gateway.test.js';
const W  = 'src/tests/wo-2026-12-15-01-write-record.test.js';
const GC = 'src/utils/gatewayConfig.js';
const RT = 'src/tools/render-tools.js';
const TT = 'src/tools/ti-tools-client.js';
const SH = 'src/server-http.js';
const SC = 'src/tools/skill-content.js';

const m = ( test, claim, name, pattern, file, find, replace ) => ( { claim, name, test, pattern, edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  // R-B2, R-B3: the one resolver
  m( B, 'R-B3', 'the alias wins over the canonical name', 'the URL alias is accepted', GC,
    '  const urlKey = canonicalUrl ? GATEWAY_URL_KEY : ( aliasUrl ? GATEWAY_URL_ALIAS : null );',
    '  const urlKey = aliasUrl ? GATEWAY_URL_ALIAS : ( canonicalUrl ? GATEWAY_URL_KEY : null );' ),
  m( B, 'R-B2', 'the admin key is not trimmed', 'the canonical names, the trailing slash', GC,
    '  const adminKey = rawKey.trim();', '  const adminKey = rawKey;' ),
  m( B, 'R-B3', 'the tenant client key is read as the admin key', 'TS_CLIENT_API_KEY is a different credential', GC,
    "  const rawKey       = typeof e[ GATEWAY_ADMIN_KEY_KEY ] === 'string' ? e[ GATEWAY_ADMIN_KEY_KEY ] : '';",
    "  const rawKey       = typeof e[ GATEWAY_ADMIN_KEY_KEY ] === 'string' ? e[ GATEWAY_ADMIN_KEY_KEY ] : ( e.TS_CLIENT_API_KEY || '' );" ),
  m( B, 'R-B1', 'a resembling key name is not offered', 'a missing name is reported with the names present', GC,
    '( /GATEWAY/i.test( k ) || /ADMIN/i.test( k ) )', '/GATEWAY/i.test( k )' ),
  m( B, 'Grant', 'half a configuration is passed to the renderer', 'the renderer grant is both canonical names, or nothing', GC,
    '  if ( ! cfg.configured ) return {};\n  return { [ GATEWAY_URL_KEY ]', '  return { [ GATEWAY_URL_KEY ]' ),
  m( B, 'R-B2', 'the gateway client reads the admin key a second way', 'the gateway client reads its configuration', TT,
    'const ADMIN_KEY   = GATEWAY_CONFIG.admin_key;', 'const ADMIN_KEY   = (process.env.GATEWAY_ADMIN_KEY || "").trim();' ),
  // R-B1, R-B4: the diagnosis
  m( B, 'R-B4', 'a configured connector is reported as not configured', 'the not-set sentence becomes one of three states', GC,
    "        state: 'granted_but_unseen', granted: true,", "        state: 'not_configured', granted: true," ),
  m( B, 'R-B4', 'a name under another name is reported as not configured', 'the not-set sentence becomes one of three states', GC,
    '    if ( cfg.similar_present.length ) {', '    if ( false ) {' ),
  m( B, 'R-B4', 'no user_id reads as a gateway fault', 'registered, not reported and no_user_id', GC,
    'const NO_USER_RE = /no user_id in spec/i;', 'const NO_USER_RE = /no such reason/i;' ),
  // v13.72.0 (WORK-ORDER-2026-12-18-02 R1): the diagnosis now reads the read-back registration; anchor follows.
  m( B, 'R-B4', 'the render reply carries no diagnosis', 'not configured on the connector', RT,
    '      sidebar_registration_diagnosis: diagnoseSidebarRegistration( registration,',
    '      sidebar_registration_unused: diagnoseSidebarRegistration( registration,' ),
  // "Code grant to renderers"
  m( B, 'Grant', 'the renderer is not granted the gateway', 'Code grant to renderers', RT,
    '  const env = buildScriptEnv( { outputDir, scriptKey: scriptFile, extra: rendererGatewayEnv() } );',
    '  const env = buildScriptEnv( { outputDir, scriptKey: scriptFile } );' ),
  // "Fill from session"
  m( B, 'Fill', 'a spec without user_id is not bound to the session', 'Fill from session', RT,
    '  if ( ! identity || ! identity.userId ) return { spec, source: null };', '  return { spec, source: null };' ),
  m( B, 'Fill', 'a spec\'s own user_id is overwritten by the session', 'a spec that names its user_id is left', RT,
    "  if ( given !== undefined && given !== null && String( given ).trim() !== '' ) return { spec, source: 'spec' };",
    "  if ( false ) return { spec, source: 'spec' };" ),
  m( B, 'Fill', 'a spec\'s own tenant is overwritten', 'returns the caller', RT,
    '    spec: { ...spec, user_id: identity.userId, ...( ! tenantGiven && identity.tenantId ?',
    '    spec: { ...spec, user_id: identity.userId, ...( identity.tenantId ?' ),
  m( B, 'Fill', 'the server does not pass the call context to the renderer', 'runRenderer passes the grant', SH,
    'const _renderResult = await dispatchRenderTool(name, args, context);', 'const _renderResult = await dispatchRenderTool(name, args);' ),
  m( B, 'Fill', 'pdf from_spec drops the call context', 'runRenderer passes the grant', RT,
    '    const docxResult = await handleDocumentRender( { spec: args.spec }, context );', '    const docxResult = await handleDocumentRender( { spec: args.spec } );' ),
  // MW2: the write record
  m( W, 'MW2', 'module_write reports the after hash as the before hash', 'module_write: an overwrite records the file it replaced', SC,
    '          before_sha256:  beforeDigest.sha256,', '          before_sha256:  afterDigest.sha256,' ),
  m( W, 'MW2', 'module_write drops the replaced file\'s lines', 'module_write: an overwrite records the file it replaced', SC,
    '          before_lines:   beforeLines,', '          before_lines:   null,' ),
  m( W, 'MW2', 'module_write says the ledger did not record it', 'module_write: a create records no before', SC,
    '          ledger_recorded: !!(bodyLedger && bodyLedger.ok),', '          ledger_recorded: false,' ),
  m( W, 'MW2', 'reference_write takes no before hash', 'reference_write: the work-order chain is filed', SC,
    '  const before = isNew ? { sha256: null, bytes: null } : fileDigest(fullPath);', '  const before = { sha256: null, bytes: null };' ),
];

const only = process.argv[ 2 ] || null;
process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: B, scratchPrefix: 'wo-2026-12-15-01-render-', only } ) );
