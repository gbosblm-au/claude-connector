// src/tests/wo-2026-12-14-03.test.js  (claude-connector v13.64.0; CHANGED 13.65.0)
// CHANGED 13.65.0 (WORK-ORDER-2026-12-14-04 R1): computeScopeCheck answers
// with an invalidation (triggered_by), never module text. Same tests, same
// names; the assertions read triggered_by where they read new_modules, and
// the two that read delta_content and modules_loaded no longer do.
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-14-03, ruling of 2026-12-14 15:39: the repair of the
// scope check's manifest structure and list position. POST
// /ti-skill-check-scope now selects through computeScopeCheck
// (src/tools/skill-modular.js), which reads the manifest the compile reads:
// getModularPaths() ava/ directory, merged with MANIFEST_APPEND.json and the
// fragments, `modules` as a list, each module by its id, both trigger shapes,
// and the module file the compile would assemble. The matcher (score, 0.3,
// at most three, the six always-loaded ids) is deliberately unchanged: it is
// replaced by rev 3's trigger, which this release does not build.
//
// These tests drive the real function against a temporary skill volume.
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

/**
 * A skill volume laid out as production lays it out: SKILL_FILE_PATH at
 * <root>/skill/SKILL.md, the compile's files under <root>/skill/ava/. Each
 * module is written at its registered path unless `noFile` is set. A decoy
 * MANIFEST.json sits where the route used to read (<root>/skill/), so a
 * regression to that read is visible.
 */
function volume( { modules, append = null, decoy = true } ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-121403-' ) );
  roots.push( root );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  const register = ( list ) => list.map( ( e ) => {
    const { noFile, ...entry } = e;
    const path = entry.path || `modules/x/${ entry.id }.md`;
    if ( ! noFile ) write( path, `---\nid: ${ entry.id }\n---\n# ${ entry.id } body\n` );
    return { path, ...entry };
  } );
  write( 'CORE.md', '# Core\n' );
  write( 'MANIFEST.json', JSON.stringify( { budget: {}, modules: register( modules ) } ) );
  if ( append ) write( 'MANIFEST_APPEND.json', JSON.stringify( { modules: register( append ) } ) );
  if ( decoy ) {
    // A well-formed list with a module whose file exists, so reading it would
    // offer 'decoy'.
    write( 'modules/x/decoy.md', '# decoy\n' );
    writeFileSync( join( root, 'skill', 'MANIFEST.json' ),
      JSON.stringify( { modules: [ { id: 'decoy', path: 'modules/x/decoy.md', triggers: [ 'feel', 'think', 'aml' ] } ] } ) );
  }
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
  return root;
}

const FEEL = { id: 'pipeline-real-mode', triggers: { keywords: [ 'feel', 'think', 'honest' ], phrases: [ 'how do you feel', 'what do you think' ], task_class: 'real_mode_reflection' } };
const AML = { id: 'aml-ctf-legislation-au', triggers: [ 'AML', 'AUSTRAC', 'Tranche 2' ] };
const TASK_ONLY = { id: 'task-class-only', triggers: { task_class: 'feel_think' } };
const check = ( text, loaded = [] ) => SM.computeScopeCheck( { conversationText: text, loadedModules: loaded, sessionId: 's-1' } );

describe( 'the scope check reads the manifest the compile reads', () => {
  test( 'an object-shaped trigger entry is offered by its id, with its registered file', () => {
    // Eleven filler entries put the module at list position 11, the position
    // the route used to name it by.
    const filler = Array.from( { length: 11 }, ( _, i ) => ( { id: `filler-${ i }`, triggers: { keywords: [ `zzfiller${ i }` ] } } ) );
    volume( { modules: [ ...filler, FEEL ] } );
    const r = check( 'honestly, how do you feel about it and what do you think' );
    assert.deepEqual( r.triggered_by, [ 'pipeline-real-mode' ] );
    assert.ok( ! r.triggered_by.some( ( id ) => /^\d+$/.test( id ) ), 'no module is named by its list position' );
    // CHANGED 13.65.0 (WORK-ORDER-2026-12-14-04 R1): the answer names the
    // module and carries no module text (the delta assertions are removed).
    assert.equal( r.invalidate, true );
    assert.equal( r.trigger_matches[ 'pipeline-real-mode' ].score, 1 );
  } );

  test( 'a list-shaped trigger entry is still offered', () => {
    volume( { modules: [ AML ] } );
    const r = check( 'We need an AML program for AUSTRAC reporting' );
    assert.deepEqual( r.triggered_by, [ 'aml-ctf-legislation-au' ] );
    assert.deepEqual( r.trigger_matches[ 'aml-ctf-legislation-au' ].triggers, [ 'AML', 'AUSTRAC', 'Tranche 2' ] );
  } );

  test( 'a module registered only in MANIFEST_APPEND.json is offered', () => {
    volume( { modules: [ AML ], append: [ { id: 'appended-feelings', triggers: { keywords: [ 'feel', 'think' ] } } ] } );
    const r = check( 'what do you feel and think' );
    assert.deepEqual( r.triggered_by, [ 'appended-feelings' ] );
  } );

  test( 'the decoy MANIFEST.json beside SKILL.md is not read', () => {
    volume( { modules: [ AML ] } );
    const r = check( 'how do you feel, what do you think' );
    assert.deepEqual( r.triggered_by, [], 'the route used to read dirname(SKILL_FILE_PATH)/MANIFEST.json' );
  } );

  test( 'no manifest in the ava directory means nothing is checked', () => {
    const root = volume( { modules: [ FEEL ] } );
    rmSync( join( root, 'skill', 'ava', 'MANIFEST.json' ) );
    const r = check( 'how do you feel, what do you think', [ 'a' ] );
    assert.deepEqual( r, { invalidate: false, triggered_by: [], checked_at: r.checked_at } );
  } );
} );

describe( 'the loaded list and the limits', () => {
  test( 'a loaded module, named by id, is not offered again', () => {
    volume( { modules: [ FEEL, AML ] } );
    const r = check( 'how do you feel, what do you think, AML for AUSTRAC', [ 'pipeline-real-mode' ] );
    assert.deepEqual( r.triggered_by, [ 'aml-ctf-legislation-au' ] );
  } );

  test( 'a selected module with no file is reported and not added', () => {
    volume( { modules: [ { ...FEEL, noFile: true }, AML ] } );
    const r = check( 'how do you feel, what do you think, AML for AUSTRAC' );
    assert.deepEqual( r.triggered_by, [ 'aml-ctf-legislation-au' ], 'a module no compile could load is not a reason' );
  } );

  test( 'the six always-loaded ids are never offered', () => {
    volume( { modules: SM.SCOPE_CHECK_ALWAYS_LOADED.map( ( id ) => ( { id, triggers: { keywords: [ 'feel' ] } } ) ) } );
    assert.deepEqual( check( 'feel' ).triggered_by, [] );
  } );

  test( 'at most three modules per check, highest score first', () => {
    const many = [ 'aa', 'bb', 'cc', 'dd' ].map( ( k, i ) => ( { id: `m-${ k }`, triggers: { keywords: i === 3 ? [ 'feel' ] : [ 'feel', `qq${ k }` ] } } ) );
    volume( { modules: many } );
    const r = check( 'feel' );
    assert.equal( SM.SCOPE_CHECK_MAX_NEW, 3 );
    assert.deepEqual( r.triggered_by, [ 'm-dd', 'm-aa', 'm-bb' ] );
  } );

  test( 'an entry with no keyword, phrase or subject list has no terms', () => {
    volume( { modules: [ TASK_ONLY ] } );
    assert.deepEqual( check( 'feel_think' ).triggered_by, [] );
  } );
} );

describe( 'scopeTriggerTerms', () => {
  test( 'reads both registered shapes and nothing else', () => {
    assert.deepEqual( SM.scopeTriggerTerms( AML ), [ 'AML', 'AUSTRAC', 'Tranche 2' ] );
    assert.deepEqual( SM.scopeTriggerTerms( { triggers: { keywords: [ 'k' ], phrases: [ 'p q' ], subjects: [ 's' ], task_class: 't' } } ), [ 'k', 'p q', 's' ] );
    assert.deepEqual( SM.scopeTriggerTerms( { triggers: [ 'a', 7, null, ' ', 'b' ] } ), [ 'a', 'b' ] );
    assert.deepEqual( SM.scopeTriggerTerms( { dispatch_triggers: [ 'd' ], triggers: [ 'a' ] } ), [ 'd' ] );
    assert.deepEqual( SM.scopeTriggerTerms( { dispatch_triggers: [], triggers: [ 'a' ] } ), [ 'a' ] );
    assert.deepEqual( SM.scopeTriggerTerms( { id: 'none' } ), [] );
    assert.deepEqual( SM.scopeTriggerTerms( null ), [] );
  } );
} );

describe( 'the route', () => {
  // Comment lines stripped: the route's own comments quote the old read.
  const codeOf = ( s ) => s.split( /\r?\n/ ).filter( ( l ) => ! /^\s*\/\//.test( l ) ).join( '\n' );
  const srv = codeOf( readFileSync( join( ROOT, 'src', 'server-http.js' ), 'utf8' ) );
  const start = srv.indexOf( 'app.post("/ti-skill-check-scope"' );
  const route = srv.slice( start, srv.indexOf( '\n});', start ) );

  test( 'POST /ti-skill-check-scope selects through computeScopeCheck and reads no manifest itself', () => {
    assert.ok( start > -1 );
    assert.match( route, /return res\.json\(computeScopeCheck\(\{\s*conversationText: conversation_text,\s*loadedModules:\s+loaded_modules,/ );
    assert.doesNotMatch( route, /MANIFEST\.json|Object\.entries\(|readFileSync\(/ );
  } );
} );
