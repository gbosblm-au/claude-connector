/**
 * src/tests/wo-2026-12-15-01-render-gateway.test.js   (claude-connector 13.70.0)
 *
 * WORK-ORDER-2026-12-15-01 Amendments 1 and 2, Part B, with Brian's rulings
 * "Code grant to renderers" and "Fill from session"; and Part E MW2, "Restore
 * four, post-hoc record", for the write record reference_write returns.
 *
 * What the order found at source: the renderer asked for GATEWAY_URL and
 * GATEWAY_ADMIN_KEY, the connector's gateway client reads the same two names,
 * and buildScriptEnv (TNX-C-004) handed neither to the renderer process. These
 * tests drive the real render path against a stub renderer that reports what
 * it saw, the way doc_common.register_document reports it.
 */

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  resolveGatewayConfig, rendererGatewayEnv, diagnoseSidebarRegistration, resetGatewayConfigLog,
  GATEWAY_URL_KEY, GATEWAY_URL_ALIAS, GATEWAY_ADMIN_KEY_KEY,
} from '../utils/gatewayConfig.js';
import { handleDocumentRender, dispatchRenderTool, fillSpecIdentity } from '../tools/render-tools.js';
// v13.72.0 (WORK-ORDER-2026-12-18-02 R1): a registration counts only once it is read back, so the tests that
// expect one registered run against a local stand-in for the gateway's read-back route.
import { startReadBackGateway } from './helpers/readback-gateway.js';

const HERE = dirname( fileURLToPath( import.meta.url ) );
const SRC = join( HERE, '..' );
const codeOf = ( s ) => s.split( /\r?\n/ ).filter( ( l ) => ! /^\s*(\/\/|\*|\/\*\*)/.test( l ) ).join( '\n' );

const ENV_KEYS = [
  'RENDER_TOOLS_ENABLED', 'SCRIPTS_DIR', 'DOWNLOADS_DIR', 'USER_DATA_UPLOAD_DIR', 'RENDER_STAGING_DIR', 'CONNECTOR_URL',
  'ENABLE_SIGNED_LINKS', 'DOCUMENT_DOWNLOAD_TOKEN', 'SCRIPT_GRANTABLE_ENV', 'SCRIPT_ENV_MANIFEST', 'TEST_DOWNLOADS_DIR',
  'RENDER_SCRIPT_DOCX', 'GATEWAY_URL', 'TS_TENANT_GATEWAY_URL', 'GATEWAY_ADMIN_KEY', 'TS_CLIENT_API_KEY', 'SECRET_CANARY', 'TS_TENANT_ID',
];

/**
 * A renderer stub that registers the way doc_common does: no user_id, then no
 * gateway configuration, are each reported with the renderer's own sentence.
 * It also reports what reached it, by name and length only.
 */
const SIDEBAR_STUB = `#!/usr/bin/env python3
import argparse, json, os, re
parser = argparse.ArgumentParser()
parser.add_argument("--input", default=None)
parser.add_argument("--dry-run", action="store_true")
parser.add_argument("--output", nargs="?", default=None)
args = parser.parse_args()
with open(args.input, "r", encoding="utf-8") as fh:
    spec = json.load(fh)
downloads = os.environ["TEST_DOWNLOADS_DIR"]
slug = re.sub(r"[^A-Za-z0-9._-]+", "_", spec.get("title", "untitled")).strip("_") or "untitled"
name = slug + ".docx"
with open(os.path.join(downloads, name), "wb") as fh:
    fh.write(b"STUB")
if spec.get("user_id") in (None, ""):
    reg = {"registered": False, "reason": "No user_id in spec (nothing to bind to a sidebar)"}
elif not os.environ.get("GATEWAY_URL") or not os.environ.get("GATEWAY_ADMIN_KEY"):
    reg = {"registered": False, "reason": "GATEWAY_URL and/or GATEWAY_ADMIN_KEY environment variables are not set"}
else:
    reg = {"registered": True, "id": "596", "user_id": spec.get("user_id"), "tenant_id": spec.get("tenant_id")}
seen = {"gateway_url": os.environ.get("GATEWAY_URL"), "admin_key_len": len(os.environ.get("GATEWAY_ADMIN_KEY", "")),
        "canary": "SECRET_CANARY" in os.environ, "client_key": "TS_CLIENT_API_KEY" in os.environ}
print(json.dumps({"success": True, "file": name, "filename": name, "download_files": [name],
                  "sidebar_registration": reg, "seen": seen}))
`;

let saved;
let root;
let scriptsDir;
let downloadsDir;

before( () => {
  saved = {};
  for ( const k of ENV_KEYS ) saved[ k ] = process.env[ k ];
  root = mkdtempSync( join( tmpdir(), 'wo-1215-render-' ) );
  scriptsDir = join( root, 'scripts' );
  downloadsDir = join( root, 'downloads' );
  for ( const d of [ scriptsDir, downloadsDir, join( root, 'uploads' ), join( root, 'staging' ) ] ) mkdirSync( d, { recursive: true } );
  const p = join( scriptsDir, 'document_render.py' );
  writeFileSync( p, SIDEBAR_STUB, 'utf8' );
  chmodSync( p, 0o755 );
} );

after( () => {
  for ( const k of ENV_KEYS ) {
    if ( saved[ k ] === undefined ) delete process.env[ k ];
    else process.env[ k ] = saved[ k ];
  }
  try { rmSync( root, { recursive: true, force: true } ); } catch { /* best effort */ }
} );

beforeEach( () => {
  for ( const k of ENV_KEYS ) delete process.env[ k ];
  process.env.RENDER_TOOLS_ENABLED = 'true';
  process.env.SCRIPTS_DIR = scriptsDir;
  process.env.DOWNLOADS_DIR = downloadsDir;
  process.env.USER_DATA_UPLOAD_DIR = join( root, 'uploads' );
  process.env.RENDER_STAGING_DIR = join( root, 'staging' );
  process.env.CONNECTOR_URL = 'https://connector.example.test';
  process.env.ENABLE_SIGNED_LINKS = 'false';
  process.env.DOCUMENT_DOWNLOAD_TOKEN = 'test-download-token';
  process.env.SCRIPT_GRANTABLE_ENV = 'TEST_DOWNLOADS_DIR';
  process.env.TEST_DOWNLOADS_DIR = downloadsDir;
  process.env.SCRIPT_ENV_MANIFEST = JSON.stringify( { 'document_render.py': [ 'TEST_DOWNLOADS_DIR' ] } );
  for ( const f of readdirSync( downloadsDir ) ) rmSync( join( downloadsDir, f ), { force: true } );
  resetGatewayConfigLog();
} );

const spec = ( title, extra = {} ) => ( { title, sections: [ { type: 'paragraph', text: 'Body text for the stub.' } ], ...extra } );
const payload = ( r ) => JSON.parse( r.content[ 0 ].text );

describe( 'the one resolver (R-B2, R-B3)', () => {
  test( 'the canonical names, the trailing slash and the trimmed key: exactly the rules ti-tools-client.js applied', () => {
    const c = resolveGatewayConfig( { GATEWAY_URL: 'https://gw.example/', GATEWAY_ADMIN_KEY: '  k-123  ' }, { quiet: true } );
    assert.deepEqual( c, { url: 'https://gw.example', url_key: GATEWAY_URL_KEY, alias_used: false, admin_key: 'k-123',
      admin_key_key: GATEWAY_ADMIN_KEY_KEY, configured: true, missing: [], similar_present: [] } );
  } );

  test( 'the URL alias is accepted on this route and named; the canonical name wins when both are set', () => {
    const a = resolveGatewayConfig( { TS_TENANT_GATEWAY_URL: 'https://tenant.example', GATEWAY_ADMIN_KEY: 'k' }, { quiet: true } );
    assert.equal( a.url, 'https://tenant.example' );
    assert.equal( a.url_key, GATEWAY_URL_ALIAS );
    assert.equal( a.alias_used, true );
    const b = resolveGatewayConfig( { GATEWAY_URL: 'https://canon.example', TS_TENANT_GATEWAY_URL: 'https://tenant.example', GATEWAY_ADMIN_KEY: 'k' }, { quiet: true } );
    assert.equal( b.url, 'https://canon.example' );
    assert.equal( b.alias_used, false );
  } );

  test( 'TS_CLIENT_API_KEY is a different credential: never read as the admin key, never offered as resembling it', () => {
    const c = resolveGatewayConfig( { GATEWAY_URL: 'https://gw.example', TS_CLIENT_API_KEY: 'tenant-key' }, { quiet: true } );
    assert.equal( c.configured, false );
    assert.equal( c.admin_key, '' );
    assert.deepEqual( c.missing, [ GATEWAY_ADMIN_KEY_KEY ] );
    assert.deepEqual( c.similar_present, [] );
  } );

  test( 'R-B1: a missing name is reported with the names present that resemble it, and no value', () => {
    const c = resolveGatewayConfig( { GATEWAY_URL: 'https://gw.example', GATEWAY_ADMIN_TOKEN: 'secret-value', ADMIN_KEY: 'other-secret' }, { quiet: true } );
    assert.deepEqual( c.missing, [ GATEWAY_ADMIN_KEY_KEY ] );
    assert.deepEqual( c.similar_present, [ 'ADMIN_KEY' ] );
    assert.equal( JSON.stringify( c ).includes( 'secret-value' ), false );
    assert.equal( JSON.stringify( c ).includes( 'other-secret' ), false );
    const u = resolveGatewayConfig( { GATEWAY_BASE_URL: 'https://x.example', GATEWAY_ADMIN_KEY: 'k' }, { quiet: true } );
    assert.deepEqual( u.missing, [ GATEWAY_URL_KEY ] );
    assert.deepEqual( u.similar_present, [ 'GATEWAY_BASE_URL' ] );
  } );

  test( 'the renderer grant is both canonical names, or nothing', () => {
    assert.deepEqual( rendererGatewayEnv( { TS_TENANT_GATEWAY_URL: 'https://t.example/', GATEWAY_ADMIN_KEY: 'k ' } ),
      { GATEWAY_URL: 'https://t.example', GATEWAY_ADMIN_KEY: 'k' } );
    assert.deepEqual( rendererGatewayEnv( { GATEWAY_URL: 'https://g.example' } ), {} );
    assert.deepEqual( rendererGatewayEnv( {} ), {} );
  } );

  test( 'the gateway client reads its configuration through the resolver', () => {
    const client = codeOf( readFileSync( join( SRC, 'tools', 'ti-tools-client.js' ), 'utf8' ) );
    assert.match( client, /const GATEWAY_CONFIG = resolveGatewayConfig\(\);/ );
    assert.match( client, /const GATEWAY_URL = GATEWAY_CONFIG\.url;/ );
    assert.match( client, /const ADMIN_KEY {3}= GATEWAY_CONFIG\.admin_key;/ );
    assert.equal( /process\.env\.GATEWAY_ADMIN_KEY/.test( client ), false, 'a second reading of the admin key' );
  } );
} );

describe( 'the diagnosis (R-B1, R-B4)', () => {
  const configured = resolveGatewayConfig( { GATEWAY_URL: 'https://gw.example', GATEWAY_ADMIN_KEY: 'k' }, { quiet: true } );
  const notSet = { registered: false, reason: 'GATEWAY_URL and/or GATEWAY_ADMIN_KEY environment variables are not set' };

  test( 'registered, not reported and no_user_id', () => {
    assert.equal( diagnoseSidebarRegistration( { registered: true }, { config: configured } ).state, 'registered' );
    assert.equal( diagnoseSidebarRegistration( undefined, { config: configured } ).state, 'not_reported' );
    const n = diagnoseSidebarRegistration( { registered: false, reason: 'No user_id in spec (nothing to bind to a sidebar)' }, { config: configured } );
    assert.equal( n.state, 'no_user_id' );
    assert.equal( n.field, 'user_id' );
    assert.match( n.statement, /not a gateway configuration fault/ );
  } );

  test( 'the not-set sentence becomes one of three states, never an environment gap when the connector holds both', () => {
    assert.equal( diagnoseSidebarRegistration( notSet, { config: configured } ).state, 'granted_but_unseen' );
    const none = diagnoseSidebarRegistration( notSet, { config: resolveGatewayConfig( {}, { quiet: true } ) } );
    assert.equal( none.state, 'not_configured' );
    assert.deepEqual( none.missing, [ GATEWAY_URL_KEY, GATEWAY_ADMIN_KEY_KEY ] );
    const other = diagnoseSidebarRegistration( notSet, { config: resolveGatewayConfig( { GATEWAY_URL: 'https://g', ADMIN_KEY: 'v' }, { quiet: true } ) } );
    assert.equal( other.state, 'configured_under_another_name' );
    assert.deepEqual( other.similar_present, [ 'ADMIN_KEY' ] );
  } );

  test( 'any other failure is refused, quoted', () => {
    const r = diagnoseSidebarRegistration( { registered: false, reason: 'HTTP 403 from /admin/documents' }, { config: configured } );
    assert.equal( r.state, 'refused' );
    assert.match( r.statement, /HTTP 403 from \/admin\/documents/ );
  } );
} );

describe( 'the render path, driven', () => {
  test( '"Code grant to renderers": the renderer sees both names and registers; no other secret reaches it', async () => {
    const gw = await startReadBackGateway( { adminKey: 'admin-key-0123' } );
    try {
      process.env.GATEWAY_URL = `${ gw.url }/`;
      process.env.GATEWAY_ADMIN_KEY = 'admin-key-0123';
      process.env.TS_CLIENT_API_KEY = 'tenant-key';
      process.env.SECRET_CANARY = 'must-not-reach-the-child';
      const body = payload( await handleDocumentRender( { spec: spec( 'Granted', { user_id: 38, tenant_id: 'truesource' } ) } ) );
      assert.equal( body.ok, true );
      assert.equal( body.sidebar_registration.registered, true );
      assert.equal( body.sidebar_registration.read_back.read, true, 'registered only after a read-back (v13.72.0)' );
      assert.equal( body.renderer_contract.seen.gateway_url, gw.url );
      assert.equal( body.renderer_contract.seen.admin_key_len, 'admin-key-0123'.length );
      assert.equal( body.renderer_contract.seen.canary, false );
      assert.equal( body.renderer_contract.seen.client_key, false );
      assert.equal( body.sidebar_registration_diagnosis.state, 'registered' );
      assert.equal( body.sidebar_registration_diagnosis.read_back, true );
    } finally { await gw.close(); }
  } );

  test( 'not configured on the connector: nothing is passed, and the diagnosis says not_configured, naming both keys', async () => {
    const body = payload( await handleDocumentRender( { spec: spec( 'Unset', { user_id: 38 } ) } ) );
    assert.equal( body.renderer_contract.seen.gateway_url, null );
    assert.equal( body.sidebar_registration.registered, false );
    assert.equal( body.sidebar_registration_diagnosis.state, 'not_configured' );
    assert.deepEqual( body.sidebar_registration_diagnosis.keys_looked_for, [ GATEWAY_URL_KEY, GATEWAY_ADMIN_KEY_KEY ] );
  } );

  test( '"Fill from session": a spec without user_id is bound to the call\'s identity, with its tenant', async () => {
    const gw = await startReadBackGateway( { adminKey: 'k' } );
    try {
      process.env.GATEWAY_URL = gw.url;
      process.env.GATEWAY_ADMIN_KEY = 'k';
      const body = payload( await dispatchRenderTool( 'document_render', { spec: spec( 'Session' ) }, { tenant_id: 'truesource', user_id: '42' } ) );
      assert.equal( body.sidebar_registration.registered, true );
      assert.equal( body.sidebar_registration.user_id, '42' );
      assert.equal( body.sidebar_registration.tenant_id, 'truesource' );
      assert.equal( body.user_id_from_session, true );
      assert.deepEqual( [ gw.state.requests[ 0 ].body.user_id, gw.state.requests[ 0 ].body.tenant_id ], [ 42, 'truesource' ],
        'read back in the session\'s sidebar' );
    } finally { await gw.close(); }
  } );

  test( 'a spec that names its user_id is left as it is, whatever the session says', async () => {
    const gw = await startReadBackGateway( { adminKey: 'k' } );
    try {
      process.env.GATEWAY_URL = gw.url;
      process.env.GATEWAY_ADMIN_KEY = 'k';
      const body = payload( await dispatchRenderTool( 'document_render', { spec: spec( 'Named', { user_id: 7 } ) }, { tenant_id: 't', user_id: '42' } ) );
      assert.equal( body.sidebar_registration.user_id, 7 );
      assert.equal( 'user_id_from_session' in body, false );
    } finally { await gw.close(); }
  } );

  test( 'no identity anywhere: no_user_id, named as not a gateway fault', async () => {
    process.env.GATEWAY_URL = 'https://gw.example';
    process.env.GATEWAY_ADMIN_KEY = 'k';
    const body = payload( await handleDocumentRender( { spec: spec( 'Nobody' ) } ) );
    assert.equal( body.sidebar_registration.registered, false );
    assert.equal( body.sidebar_registration_diagnosis.state, 'no_user_id' );
  } );
} );

describe( 'fillSpecIdentity', () => {
  test( 'returns the caller\'s spec untouched when it names a user, and never mutates it', () => {
    const s = { title: 'x', user_id: 5 };
    const r = fillSpecIdentity( s, { user_id: '9' } );
    assert.equal( r.spec, s );
    assert.equal( r.source, 'spec' );
    const t = { title: 'y' };
    const f = fillSpecIdentity( t, { user_id: '9', tenant_id: 'ten' } );
    assert.deepEqual( f.spec, { title: 'y', user_id: '9', tenant_id: 'ten' } );
    assert.equal( 'user_id' in t, false );
    assert.equal( f.source, 'session' );
    assert.deepEqual( fillSpecIdentity( { title: 'z', tenant_id: 'own' }, { user_id: '9', tenant_id: 'ten' } ).spec, { title: 'z', tenant_id: 'own', user_id: '9' } );
    assert.deepEqual( fillSpecIdentity( 'not an object', { user_id: '9' } ), { spec: 'not an object', source: null } );
  } );
} );

describe( 'wiring', () => {
  test( 'runRenderer passes the grant; the server passes the call context to the render dispatcher', () => {
    const rt = codeOf( readFileSync( join( SRC, 'tools', 'render-tools.js' ), 'utf8' ) );
    assert.match( rt, /const env = buildScriptEnv\( \{ outputDir, scriptKey: scriptFile, extra: rendererGatewayEnv\(\) \} \);/ );
    assert.match( rt, /const docxResult = await handleDocumentRender\( \{ spec: args\.spec \}, context \);/ );
    const sh = codeOf( readFileSync( join( SRC, 'server-http.js' ), 'utf8' ) );
    assert.match( sh, /const _renderResult = await dispatchRenderTool\(name, args, context\);/ );
  } );
} );
