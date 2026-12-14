// src/tests/wo-2026-12-14-04.test.js  (claude-connector v13.65.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-14-04, invalidate and rebuild. R1 and C1: a scope-check
// hit is an invalidation naming the modules that prompted it; it carries no
// module text, reads no module file, and returns no loaded list for anyone to
// record. The gateway drops its cached skill and the next compile selects
// inside the access filter and layer5Budget.
//
// These tests drive the real computeScopeCheck on a temporary skill volume.
// ---------------------------------------------------------------------------

import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.TS_CLIENT_MODE = 'owner';
process.env.SELF_MODEL_ENABLED = 'false';
process.env.WP_SKILL_URL = '';
process.env.LOG_LEVEL = 'error';

const SM = await import( '../tools/skill-modular.js' );
const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );

const roots = [];
afterEach( () => { while ( roots.length ) rmSync( roots.pop(), { recursive: true, force: true } ); } );

const MARK = 'UNIQUE-MODULE-BODY-7f3a';
function volume( modules ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-121404-' ) );
  roots.push( root );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  write( 'CORE.md', '# Core\n' );
  const entries = modules.map( ( e ) => { const path = `modules/x/${ e.id }.md`; write( path, `# ${ e.id }\n${ MARK } ${ e.id }\n` ); return { path, ...e }; } );
  write( 'MANIFEST.json', JSON.stringify( { budget: {}, modules: entries } ) );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
}

const AML = { id: 'aml-ctf-legislation-au', triggers: [ 'AML', 'AUSTRAC', 'Tranche 2' ] };
const FEEL = { id: 'pipeline-real-mode', triggers: { keywords: [ 'feel', 'think' ], phrases: [ 'how do you feel' ] } };

describe( 'C1: an invalidation carries no module text', () => {
  test( 'a hit answers with exactly invalidate, triggered_by, trigger_matches and checked_at', () => {
    volume( [ AML, FEEL ] );
    const r = SM.computeScopeCheck( { conversationText: 'AML program for AUSTRAC, and how do you feel', loadedModules: [], sessionId: 's' } );
    assert.deepEqual( Object.keys( r ).sort(), [ 'checked_at', 'invalidate', 'trigger_matches', 'triggered_by' ] );
    assert.equal( r.invalidate, true );
    assert.deepEqual( r.triggered_by.sort(), [ 'aml-ctf-legislation-au', 'pipeline-real-mode' ] );
  } );

  test( 'no field of the answer holds any module file\'s text', () => {
    volume( [ AML, FEEL ] );
    const r = SM.computeScopeCheck( { conversationText: 'AML program for AUSTRAC, and how do you feel', loadedModules: [] } );
    assert.equal( r.invalidate, true );
    assert.doesNotMatch( JSON.stringify( r ), new RegExp( MARK ) );
  } );

  test( 'no hit is invalidate false with an empty triggered_by', () => {
    volume( [ AML ] );
    const r = SM.computeScopeCheck( { conversationText: 'a question about gardening', loadedModules: [] } );
    assert.deepEqual( r, { invalidate: false, triggered_by: [], checked_at: r.checked_at } );
  } );

  test( 'a hit on loaded modules only is no invalidation', () => {
    volume( [ AML ] );
    const r = SM.computeScopeCheck( { conversationText: 'AML program for AUSTRAC', loadedModules: [ 'aml-ctf-legislation-au' ] } );
    assert.equal( r.invalidate, false );
  } );
} );

describe( 'the route', () => {
  const codeOf = ( s ) => s.split( /\r?\n/ ).filter( ( l ) => ! /^\s*\/\//.test( l ) ).join( '\n' );
  const srv = codeOf( readFileSync( join( ROOT, 'src', 'server-http.js' ), 'utf8' ) );
  const start = srv.indexOf( 'app.post("/ti-skill-check-scope"' );
  const route = srv.slice( start, srv.indexOf( '\n});', start ) );

  test( 'neither the answer nor the error answer carries module text or a loaded list', () => {
    assert.ok( start > -1 );
    assert.doesNotMatch( route, /delta_content|modules_loaded|new_modules/ );
    assert.match( route, /error: err\.message, invalidate: false, triggered_by: \[\],/ );
  } );
} );
