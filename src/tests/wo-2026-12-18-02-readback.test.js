/**
 * src/tests/wo-2026-12-18-02-readback.test.js   (claude-connector 13.72.0)
 *
 * WORK-ORDER-2026-12-18-02 R1, connector half: a registration the script
 * reports as true is read back by its id from the gateway, and reads true only
 * when the sidebar's own list holds the row. Driven against a local stand-in
 * for the gateway's read-back route (helpers/readback-gateway.js), over a real
 * HTTP port.
 *
 *   C-RB-TRUE       found and listed: registered true, with the read-back
 *   C-RB-FALSE      F1: not found, not in the sidebar, no route, refused or no
 *                   answer: registered false with the reason (C3)
 *   C-RB-SCOPE      the read-back asks the sidebar the document is meant for,
 *                   before the tenant the script says it wrote to
 *   C-RB-LINKS      the signed links go to the gateway with the read-back
 *   C-RB-NO-RETRY   P1: a failed read-back is one request, never retried
 *   C-RB-UNCLAIMED  P2: a registration never claimed is returned unchanged
 *   C-RB-DIAGNOSIS  the diagnosis names what was read and what was not
 *   C-RB-DRIVEN     F1 through the real render path: the reply's
 *                   sidebar_registration and renderer_contract both read false
 *   C-RB-SITES      the editor and homework paths read back too (source)
 */

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifySidebarRegistration, reportedId } from '../utils/sidebarReadBack.js';
import { diagnoseSidebarRegistration, resolveGatewayConfig, resetGatewayConfigLog } from '../utils/gatewayConfig.js';
import { handleDocumentRender, dispatchRenderTool } from '../tools/render-tools.js';
import { startReadBackGateway } from './helpers/readback-gateway.js';

const HERE = dirname( fileURLToPath( import.meta.url ) );
const SRC = join( HERE, '..' );
const codeOf = ( s ) => s.split( /\r?\n/ ).filter( ( l ) => ! /^\s*(\/\/|\*|\/\*\*)/.test( l ) ).join( '\n' );
const cfgFor = ( gw ) => resolveGatewayConfig( { GATEWAY_URL: gw.url, GATEWAY_ADMIN_KEY: gw.adminKey }, { quiet: true } );
const claimed = ( extra = {} ) => ( { registered: true, id: '596', user_id: 38, tenant_id: 'truesource', ...extra } );

describe( 'verifySidebarRegistration', () => {
  test( 'C-RB-TRUE: found and listed reads true, with the read-back and the store', async () => {
    const gw = await startReadBackGateway();
    try {
      const r = await verifySidebarRegistration( claimed(), { config: cfgFor( gw ), userId: 38, tenantId: 'truesource' } );
      assert.equal( r.registered, true );
      assert.equal( r.id, '596' );
      assert.equal( r.read_back.read, true );
      assert.equal( r.read_back.sidebar.listed, true );
      assert.equal( r.read_back.store.table, 'ti_documents' );
      assert.equal( r.read_back.superseded, false );
      assert.equal( gw.state.requests[ 0 ].path, '/admin/import/documents/596/read-back' );
      assert.equal( gw.state.requests[ 0 ].admin_key, gw.adminKey );
    } finally { await gw.close(); }
  } );

  test( 'C-RB-FALSE (F1): no row with the id reads false, naming the store', async () => {
    const gw = await startReadBackGateway( { mode: 'not_found' } );
    try {
      const r = await verifySidebarRegistration( claimed(), { config: cfgFor( gw ) } );
      assert.equal( r.registered, false );
      assert.deepEqual( r.script_reported, { registered: true, id: '596' } );
      assert.match( r.reason, /no row with that id was read back from ti_documents \(database railway\)/ );
      assert.equal( r.read_back.found, false );
    } finally { await gw.close(); }
  } );

  test( 'C-RB-FALSE: a row in another tenant reads false, and the reason names the tenant it was written to', async () => {
    const gw = await startReadBackGateway( { mode: 'other_tenant' } );
    try {
      const r = await verifySidebarRegistration( claimed(), { config: cfgFor( gw ), userId: 38, tenantId: 'truesource' } );
      assert.equal( r.registered, false );
      assert.match( r.reason, /does not hold it: the row belongs to tenant ava, and the read was for tenant truesource/ );
    } finally { await gw.close(); }
  } );

  test( 'C-RB-FALSE: a gateway with no read-back route reads false, said as such', async () => {
    const gw = await startReadBackGateway( { mode: 'no_route' } );
    try {
      const r = await verifySidebarRegistration( claimed(), { config: cfgFor( gw ) } );
      assert.equal( r.registered, false );
      assert.equal( r.read_back.cause, 'no_read_back_route' );
      assert.match( r.reason, /the gateway has no read-back route \(POST \/admin\/import\/documents\/:id\/read-back, Gateway 2\.445\.0 and later\)/ );
    } finally { await gw.close(); }
  } );

  test( 'C-RB-FALSE: a refusal and a closed port each read false with their cause', async () => {
    const gw = await startReadBackGateway( { mode: 'error' } );
    let url;
    try {
      const r = await verifySidebarRegistration( claimed(), { config: cfgFor( gw ) } );
      assert.equal( r.registered, false );
      assert.equal( r.read_back.cause, 'refused' );
      assert.equal( r.read_back.http_status, 500 );
      const bad = await verifySidebarRegistration( claimed(), { config: { ...cfgFor( gw ), admin_key: 'wrong' } } );
      assert.equal( bad.read_back.http_status, 401 );
      url = gw.url;
    } finally { await gw.close(); }
    const closed = await verifySidebarRegistration( claimed(), { config: resolveGatewayConfig( { GATEWAY_URL: url, GATEWAY_ADMIN_KEY: 'k' }, { quiet: true } ), timeoutMs: 3000 } );
    assert.equal( closed.registered, false );
    assert.equal( closed.read_back.cause, 'request_failed' );
  } );

  test( 'C-RB-FALSE: no id, no gateway configuration and no scope each read false before any request', async () => {
    const gw = await startReadBackGateway();
    try {
      const noId = await verifySidebarRegistration( { registered: true }, { config: cfgFor( gw ) } );
      assert.equal( noId.registered, false );
      assert.equal( noId.read_back.cause, 'no_id' );
      const notCfg = await verifySidebarRegistration( claimed(), { config: resolveGatewayConfig( {}, { quiet: true } ) } );
      assert.equal( notCfg.read_back.cause, 'not_configured' );
      const noScope = await verifySidebarRegistration( { registered: true, id: '9' }, { config: cfgFor( gw ) } );
      assert.equal( noScope.read_back.cause, 'no_scope' );
      assert.equal( gw.state.requests.length, 0 );
    } finally { await gw.close(); }
    assert.equal( reportedId( { registered: true, document_id: 12 } ), '12' );
  } );

  test( 'C-RB-SCOPE: the intended sidebar comes before the tenant the script says it wrote to', async () => {
    const gw = await startReadBackGateway();
    try {
      await verifySidebarRegistration( claimed( { tenant_id: 'ava' } ), { config: cfgFor( gw ), userId: 38, tenantId: 'truesource' } );
      assert.equal( gw.state.requests[ 0 ].body.tenant_id, 'truesource' );
      await verifySidebarRegistration( claimed( { tenant_id: 'ava' } ), { config: cfgFor( gw ) } );
      assert.equal( gw.state.requests[ 1 ].body.tenant_id, 'ava', 'the script\'s tenant only when no sidebar is named' );
    } finally { await gw.close(); }
  } );

  test( 'C-RB-LINKS: the signed links travel with the read-back', async () => {
    const gw = await startReadBackGateway();
    try {
      const r = await verifySidebarRegistration( claimed(), { config: cfgFor( gw ), userId: 38, tenantId: 'truesource',
        downloadUrl: 'https://c.example/download/a.docx?exp=1&sig=' + 'a'.repeat( 64 ), previewUrl: 'https://c.example/preview/a.docx?exp=1&sig=' + 'a'.repeat( 64 ) } );
      assert.match( gw.state.requests[ 0 ].body.download_url, /^https:\/\/c\.example\/download\/a\.docx/ );
      assert.match( gw.state.requests[ 0 ].body.preview_url, /^https:\/\/c\.example\/preview\/a\.docx/ );
      assert.equal( r.read_back.links.download_url, 'attached' );
    } finally { await gw.close(); }
  } );

  test( 'C-RB-NO-RETRY (P1): a failed read-back is one request, and is not retried until it passes', async () => {
    const gw = await startReadBackGateway( { mode: 'not_found' } );
    try {
      const r = await verifySidebarRegistration( claimed(), { config: cfgFor( gw ) } );
      assert.equal( r.registered, false );
      assert.equal( gw.state.requests.length, 1 );
    } finally { await gw.close(); }
  } );

  test( 'C-RB-UNCLAIMED (P2): a registration that was never claimed is returned as it is, with no request', async () => {
    const gw = await startReadBackGateway();
    try {
      const reg = { registered: false, reason: 'No user_id in spec (nothing to bind to a sidebar)' };
      assert.equal( await verifySidebarRegistration( reg, { config: cfgFor( gw ) } ), reg );
      assert.equal( await verifySidebarRegistration( undefined, { config: cfgFor( gw ) } ), undefined );
      assert.equal( gw.state.requests.length, 0 );
    } finally { await gw.close(); }
  } );
} );

describe( 'C-RB-DIAGNOSIS', () => {
  const configured = resolveGatewayConfig( { GATEWAY_URL: 'https://gw.example', GATEWAY_ADMIN_KEY: 'k' }, { quiet: true } );
  test( 'each read-back outcome has its own state, and a registration read back says where', () => {
    const ok = diagnoseSidebarRegistration( { registered: true, id: '596', read_back: { read: true, found: true, sidebar: { listed: true },
      store: { table: 'ti_documents', database: 'railway' }, scope: { user_id: 38, tenant_id: 'truesource' } } }, { config: configured } );
    assert.equal( ok.state, 'registered' );
    assert.equal( ok.read_back, true );
    assert.match( ok.statement, /read back from it: row 596 in ti_documents \(database railway\), listed for user 38, tenant truesource/ );
    const base = { registered: false, script_reported: { registered: true, id: '596' }, reason: 'why' };
    assert.equal( diagnoseSidebarRegistration( { ...base, read_back: { read: false, cause: 'request_failed' } }, { config: configured } ).state, 'not_read_back' );
    assert.equal( diagnoseSidebarRegistration( { ...base, read_back: { read: true, found: false } }, { config: configured } ).state, 'not_found' );
    const nl = diagnoseSidebarRegistration( { ...base, read_back: { read: true, found: true, sidebar: { listed: false, not_listed_because: [ { code: 'deleted' } ] } } }, { config: configured } );
    assert.equal( nl.state, 'not_in_sidebar' );
    assert.deepEqual( [ nl.read, nl.found, nl.listed ], [ true, true, false ] );
    assert.match( nl.statement, /^Not counted as registered: why/ );
    const unread = diagnoseSidebarRegistration( { registered: true }, { config: configured } );
    assert.equal( unread.read_back, false );
    assert.match( unread.statement, /It has not been read back\./ );
  } );
} );

const STUB = `#!/usr/bin/env python3
import argparse, json, os, re
parser = argparse.ArgumentParser()
parser.add_argument("--input", default=None)
parser.add_argument("--dry-run", action="store_true")
parser.add_argument("--output", nargs="?", default=None)
args = parser.parse_args()
with open(args.input, "r", encoding="utf-8") as fh:
    spec = json.load(fh)
downloads = os.environ["TEST_DOWNLOADS_DIR"]
name = re.sub(r"[^A-Za-z0-9._-]+", "_", spec.get("title", "untitled")).strip("_") + ".docx"
with open(os.path.join(downloads, name), "wb") as fh:
    fh.write(b"STUB")
reg = {"registered": True, "id": "596", "user_id": spec.get("user_id"), "tenant_id": spec.get("tenant_id", "ava")}
print(json.dumps({"success": True, "file": name, "filename": name, "download_files": [name], "sidebar_registration": reg}))
`;

describe( 'C-RB-DRIVEN: the render path', () => {
  const KEYS = [ 'RENDER_TOOLS_ENABLED', 'SCRIPTS_DIR', 'DOWNLOADS_DIR', 'USER_DATA_UPLOAD_DIR', 'RENDER_STAGING_DIR', 'CONNECTOR_URL',
    'ENABLE_SIGNED_LINKS', 'DOCUMENT_DOWNLOAD_TOKEN', 'SCRIPT_GRANTABLE_ENV', 'SCRIPT_ENV_MANIFEST', 'TEST_DOWNLOADS_DIR',
    'RENDER_SCRIPT_DOCX', 'GATEWAY_URL', 'TS_TENANT_GATEWAY_URL', 'GATEWAY_ADMIN_KEY' ];
  let saved; let root; let downloads;
  before( () => {
    saved = {};
    for ( const k of KEYS ) saved[ k ] = process.env[ k ];
    root = mkdtempSync( join( tmpdir(), 'wo-1218-rb-' ) );
    downloads = join( root, 'downloads' );
    for ( const d of [ join( root, 'scripts' ), downloads, join( root, 'uploads' ), join( root, 'staging' ) ] ) mkdirSync( d, { recursive: true } );
    const p = join( root, 'scripts', 'document_render.py' );
    writeFileSync( p, STUB, 'utf8' );
    chmodSync( p, 0o755 );
  } );
  after( () => {
    for ( const k of KEYS ) { if ( undefined === saved[ k ] ) delete process.env[ k ]; else process.env[ k ] = saved[ k ]; }
    rmSync( root, { recursive: true, force: true } );
  } );
  beforeEach( () => {
    for ( const k of KEYS ) delete process.env[ k ];
    Object.assign( process.env, {
      RENDER_TOOLS_ENABLED: 'true', SCRIPTS_DIR: join( root, 'scripts' ), DOWNLOADS_DIR: downloads,
      USER_DATA_UPLOAD_DIR: join( root, 'uploads' ), RENDER_STAGING_DIR: join( root, 'staging' ),
      CONNECTOR_URL: 'https://connector.example.test', ENABLE_SIGNED_LINKS: 'false', DOCUMENT_DOWNLOAD_TOKEN: 'test-download-token',
      SCRIPT_GRANTABLE_ENV: 'TEST_DOWNLOADS_DIR', TEST_DOWNLOADS_DIR: downloads,
      SCRIPT_ENV_MANIFEST: JSON.stringify( { 'document_render.py': [ 'TEST_DOWNLOADS_DIR' ] } ),
    } );
    for ( const f of readdirSync( downloads ) ) rmSync( join( downloads, f ), { force: true } );
    resetGatewayConfigLog();
  } );
  const spec = ( title, extra = {} ) => ( { title, sections: [ { type: 'paragraph', text: 'Body.' } ], ...extra } );
  const payload = ( r ) => JSON.parse( r.content[ 0 ].text );

  test( 'F1: the renderer says registered and the read-back finds nothing: every registration field in the reply reads false', async () => {
    const gw = await startReadBackGateway( { mode: 'not_found', adminKey: 'k' } );
    try {
      process.env.GATEWAY_URL = gw.url;
      process.env.GATEWAY_ADMIN_KEY = 'k';
      const body = payload( await handleDocumentRender( { spec: spec( 'Falsifier', { user_id: 38, tenant_id: 'truesource' } ) } ) );
      assert.equal( body.ok, true, 'the render itself succeeded' );
      assert.equal( body.sidebar_registration.registered, false );
      assert.equal( body.renderer_contract.sidebar_registration.registered, false );
      assert.deepEqual( body.renderer_contract.sidebar_registration.script_reported, { registered: true, id: '596' } );
      assert.equal( body.sidebar_registration_diagnosis.state, 'not_found' );
      assert.equal( JSON.stringify( body ).includes( '"registered":true,"id":"596","user_id"' ), false, 'no unread true anywhere' );
    } finally { await gw.close(); }
  } );

  test( 'a listed row reads true, and the reply\'s own download link is the one attached to the row', async () => {
    const gw = await startReadBackGateway( { adminKey: 'k' } );
    try {
      process.env.GATEWAY_URL = gw.url;
      process.env.GATEWAY_ADMIN_KEY = 'k';
      const body = payload( await handleDocumentRender( { spec: spec( 'Listed', { user_id: 38, tenant_id: 'truesource' } ) } ) );
      assert.equal( body.sidebar_registration.registered, true );
      assert.equal( body.renderer_contract.sidebar_registration.registered, true );
      assert.equal( gw.state.requests[ 0 ].body.download_url, body.download_url );
      assert.equal( body.sidebar_registration_diagnosis.state, 'registered' );
    } finally { await gw.close(); }
  } );

  test( 'a spec that names a user and no tenant is read back in the session\'s sidebar, not the one the renderer defaulted to', async () => {
    const gw = await startReadBackGateway( { adminKey: 'k', mode: 'other_tenant' } );
    try {
      process.env.GATEWAY_URL = gw.url;
      process.env.GATEWAY_ADMIN_KEY = 'k';
      const body = payload( await dispatchRenderTool( 'document_render', { spec: spec( 'Defaulted', { user_id: 42 } ) }, { tenant_id: 'truesource', user_id: '42' } ) );
      assert.equal( gw.state.requests[ 0 ].body.tenant_id, 'truesource' );
      assert.equal( body.sidebar_registration.registered, false );
      assert.match( body.sidebar_registration.reason, /the row belongs to tenant ava/ );
      assert.equal( body.sidebar_registration_diagnosis.state, 'not_in_sidebar' );
    } finally { await gw.close(); }
  } );
} );

test( 'C-RB-SITES: the editor and homework replies are read back as the render is', () => {
  const edit = codeOf( readFileSync( join( SRC, 'tools', 'edit-tools.js' ), 'utf8' ) );
  assert.match( edit, /const registration = await verifySidebarRegistration\( envelope\?\.sidebar_registration, \{\n {4}downloadUrl: primary \? primary\.download_url : undefined/ );
  assert.match( edit, /sidebar_registration: registration,\n.*sidebar_registration_diagnosis: diagnoseSidebarRegistration\( registration,/ );
  assert.match( edit, /const registration = await verifySidebarRegistration\( envelope\?\.sidebar_registration, \{\n {6}userId: isPlainObject\( spec \) \? spec\.user_id : undefined,/ );
  assert.match( edit, /renderer_contract: envelope \? \( envelope\.sidebar_registration \? \{ \.\.\.envelope, sidebar_registration: registration \} : envelope \) : undefined,\n {6}sidebar_registration: registration,/ );
  assert.equal( ( edit.match( /sidebar_registration: envelope\?\.sidebar_registration/g ) || [] ).length, 0, 'no unread registration is passed through' );
} );
