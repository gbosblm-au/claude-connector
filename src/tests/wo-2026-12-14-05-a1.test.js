// src/tests/wo-2026-12-14-05-a1.test.js  (claude-connector v13.67.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-14-05 Amendment 1, with Brian's rulings "Stop listing
// phantoms anywhere" and "Keep it and add selfgov".
//
//   A1-R2  the filter decides on the path the loader resolves: the compile
//          passes resolveModulePath's answer, so a path-less fragment entry
//          whose file exists (its path inferred when the manifest is merged)
//          is classified by that path and loads at every level it may;
//   ruling the loaded lists (modules_loaded, selection, specialist_count) name
//          only modules whose file was assembled, at every level; the rest
//          are reported in selected_without_file with the reason;
//   A2     'modules/frontier/' is corrected to 'modules/frontiers-emotional/'
//          and 'modules/selfgov/' is added beside 'modules/self-governance/';
//          the prefix walk reports matches, misspellings and absent
//          categories, and the restricted counts before and after.
//
// Drives the real compile and the real walk on temporary volumes.
// ---------------------------------------------------------------------------

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

process.env.TS_CLIENT_MODE = 'owner';
process.env.SELF_MODEL_ENABLED = 'false';
process.env.WP_SKILL_URL = '';
process.env.LOG_LEVEL = 'error';
process.env.AVA_PERSON_PRIOR_ENABLED = 'false';

const SM = await import( '../tools/skill-modular.js' );
const { resolveModulePath, buildModuleSnapshot } = await import( '../tools/module-files.js' );
const { loadMergedManifest } = await import( '../tools/manifest-fragments.js' );
const { prefixWalk, resolveReport } = await import( '../../scripts/wo-2026-12-14-05-a2-prefix-walk.mjs' );

const roots = [];
after( () => { for ( const r of roots ) rmSync( r, { recursive: true, force: true } ); } );

/** A volume; `files` maps avaDir-relative paths to text; returns the paths. */
function volume( { manifest, append = null, fragment = null, files } ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-121405-a1-' ) );
  roots.push( root );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  write( 'CORE.md', '# Core\n' );
  write( 'MANIFEST.json', JSON.stringify( { budget: {}, modules: manifest } ) );
  if ( append ) write( 'MANIFEST_APPEND.json', JSON.stringify( { modules: append } ) );
  if ( fragment ) write( 'references/manifest/90-probe.json', JSON.stringify( { modules: fragment } ) );
  for ( const [ rel, text ] of Object.entries( files ) ) write( rel, text );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
  return SM.getModularPaths();
}
const body = ( id ) => `# ${ id }\nBODY-${ id }\n`;
const compile = async ( level ) => JSON.parse( ( await SM.handleSkillCompile( { query: 'hello there friend', module_access_level: level, session_id: 'x' } ) ).content[ 0 ].text );

describe( 'A1: the filter and the loader answer the same question', () => {
  let paths = null;
  before( () => {
    paths = volume( {
      manifest: [
        { id: 'man-pathed', path: 'modules/meta/man-pathed.md', category: 'meta', always_load: true },
        { id: 'phil-anchor', path: 'modules/philosophy/phil-anchor.md', category: 'philosophy', always_load: true,
          adjacency: { co_load: [ 'ghost-unregistered' ] } },
        { id: 'dup-module', path: 'modules/code-syntax/dup-module.md', category: 'code-syntax', always_load: true },
        // The last entry for an id wins, in the compile and in its filter.
        // (MANIFEST_APPEND.json adds new ids only, so the duplicate is here.)
        { id: 'dup-module', path: 'modules/philosophy/dup-module.md', category: 'philosophy', always_load: true },
        { id: 'meta-self-check', path: 'modules/meta/meta-self-check.md', category: 'meta' },
        // A registered path with no file behind it (not selected by any query here).
        { id: 'pathed-nofile', path: 'modules/meta/pathed-nofile.md', category: 'meta' },
      ],
      append: [
        { id: 'append-pathless', category: 'meta', always_load: true },
      ],
      fragment: [ { id: 'frag-pathless', category: 'meta', always_load: true } ],
      files: {
        'modules/meta/man-pathed.md': body( 'man-pathed' ),
        'modules/philosophy/phil-anchor.md': body( 'phil-anchor' ),
        'modules/code-syntax/dup-module.md': body( 'dup-module-first' ),
        'modules/philosophy/dup-module.md': body( 'dup-module' ),
        'modules/meta/meta-self-check.md': body( 'meta-self-check' ),
        'modules/meta/append-pathless.md': body( 'append-pathless' ),
        'modules/meta/frag-pathless.md': body( 'frag-pathless' ),
      },
    } );
  } );

  test( 'resolveModulePath gives each id the path of the compile\'s own entry (the last), inferred or registered', () => {
    const manifest = loadMergedManifest( paths, ( p, f ) => { try { return JSON.parse( readFileSync( p, 'utf8' ) ); } catch { return f; } }, { quiet: true } ).manifest;
    const last = {};
    for ( const m of manifest.modules ) last[ m.id ] = m;
    for ( const id of [ 'man-pathed', 'append-pathless', 'frag-pathless', 'dup-module', 'ghost-unregistered' ] ) {
      assert.equal( resolveModulePath( id, { paths, manifest } ).resolved_path, last[ id ] && last[ id ].path ? last[ id ].path : null, id );
    }
    assert.equal( last[ 'frag-pathless' ].path, 'modules/meta/frag-pathless.md', 'the fragment path is inferred at merge' );
  } );

  test( 'a path-less fragment entry whose file exists loads at every level', async () => {
    for ( const level of [ 'full', 'standard', 'restricted' ] ) {
      const r = await compile( level );
      assert.ok( r.modules_loaded.includes( 'frag-pathless' ), level );
      assert.match( r.content, /BODY-frag-pathless/, level );
    }
  } );

  test( 'a duplicate id is decided on the entry the compile loads', async () => {
    const r = await compile( 'restricted' );
    assert.ok( r.modules_loaded.includes( 'dup-module' ), 'its last entry is under philosophy' );
    assert.match( r.content, /BODY-dup-module\n/ );
    assert.doesNotMatch( r.content, /BODY-dup-module-first/ );
  } );

  test( 'A1-R1: --resolve answers from resolution and the existence check, not from the registration', () => {
    const snap = buildModuleSnapshot( paths );
    assert.deepEqual( { ...resolveReport( snap, 'frag-pathless' ), resolved_path_absolute: null },
      { id: 'frag-pathless', resolved_path: 'modules/meta/frag-pathless.md', resolved_path_absolute: null, resolved_by: 'manifest_fragment', file_exists: true } );
    assert.deepEqual( resolveReport( snap, 'append-pathless' ),
      { id: 'append-pathless', resolved_path: null, resolved_path_absolute: null, resolved_by: 'manifest', file_exists: false } );
    assert.equal( resolveReport( snap, 'ghost-unregistered' ).resolved_by, 'unregistered' );
    const nofile = resolveReport( snap, 'pathed-nofile' );
    assert.equal( nofile.resolved_path, 'modules/meta/pathed-nofile.md' );
    assert.equal( nofile.file_exists, false, 'a resolved path is not a file until it is checked' );
  } );

  test( 'the compile passes the filter resolveModulePath\'s answer', () => {
    const code = readFileSync( new URL( '../tools/skill-modular.js', import.meta.url ), 'utf8' ).replace( /\r\n/g, '\n' );
    assert.match( code, /const accessFilter = filterModuleAccess\(survivingIds, \(id\) => resolveModulePath\(id, \{ paths, manifest \}\)\.resolved_path, moduleAccessLevel\);/ );
  } );

  test( 'selection, which the response does not carry, is built from the same loaded list', () => {
    const code = readFileSync( new URL( '../tools/skill-modular.js', import.meta.url ), 'utf8' ).replace( /\r\n/g, '\n' );
    assert.match( code, /modules_loaded:\s+loadedList,/ );
    assert.match( code, /selection:\s+loadedList\.map\(id => \(\{ id, tier: tierOf\(id\) \}\)\),/ );
    assert.match( code, /specialist_count:\s+loadedIds\.length,/ );
  } );

  test( 'ruling: the loaded lists name only what was assembled, at every level', async () => {
    for ( const level of [ 'full', 'standard', 'restricted' ] ) {
      const r = await compile( level );
      assert.ok( ! r.modules_loaded.includes( 'append-pathless' ), `${ level }: no resolvable path` );
      assert.ok( ! r.modules_loaded.includes( 'ghost-unregistered' ), `${ level }: unregistered` );
      for ( const id of r.modules_loaded ) assert.match( r.content, new RegExp( `BODY-${ id }\\n` ), `${ level }: ${ id } is listed and its text is in the skill` );
      assert.equal( r.specialist_count, r.modules_loaded.filter( ( id ) => id !== 'meta-self-check' ).length );
    }
  } );

  test( 'what was selected and not assembled is reported, with the reason', async () => {
    const r = await compile( 'full' );
    assert.ok( r.selected_without_file.some( ( x ) => x.id === 'append-pathless' && x.reason === 'no_path' ) );
    assert.ok( r.selected_without_file.every( ( x ) => ! r.modules_loaded.includes( x.id ) ) );
    assert.deepEqual( r.summary.selected_without_file, r.selected_without_file );
  } );
} );

describe( 'the ruling: a missing self-check is not listed', () => {
  test( 'no self-check file means no self-check id, and it is reported', async () => {
    volume( {
      manifest: [
        { id: 'man-pathed', path: 'modules/meta/man-pathed.md', category: 'meta', always_load: true },
        { id: 'meta-self-check', path: 'modules/meta/meta-self-check.md', category: 'meta' },
      ],
      files: { 'modules/meta/man-pathed.md': body( 'man-pathed' ) },
    } );
    const r = await compile( 'full' );
    assert.deepEqual( r.modules_loaded, [ 'man-pathed' ] );
    assert.ok( r.selected_without_file.some( ( x ) => x.id === 'meta-self-check' && x.reason === 'file_missing' ) );
  } );
} );

describe( 'A2: the restricted allowlist', () => {
  test( 'frontiers-emotional and selfgov are visible at restricted; self-governance still is; frontier is gone', () => {
    assert.ok( SM.RESTRICTED_ALLOWED_PREFIXES.includes( 'modules/frontiers-emotional/' ) );
    assert.ok( SM.RESTRICTED_ALLOWED_PREFIXES.includes( 'modules/selfgov/' ) );
    assert.ok( SM.RESTRICTED_ALLOWED_PREFIXES.includes( 'modules/self-governance/' ) );
    assert.ok( ! SM.RESTRICTED_ALLOWED_PREFIXES.includes( 'modules/frontier/' ) );
    for ( const p of [ 'modules/frontiers-emotional/a.md', 'modules/selfgov/b.md', 'modules/self-governance/c.md' ] ) {
      assert.equal( SM.moduleAccessDecision( 'x', p, 'restricted' ).visible, true, p );
    }
    assert.deepEqual( SM.STANDARD_BLOCKED_PREFIXES, [ 'modules/code-integrity/', 'modules/code-syntax/', 'modules/skill-creator/', 'modules/appforge/' ] );
  } );

  test( 'the walk reports matches, a misspelling and absent categories, and the restricted counts', () => {
    const paths = volume( {
      manifest: [
        { id: 'fe-1', path: 'modules/frontiers-emotional/fe-1.md' },
        { id: 'sg-1', path: 'modules/selfgov/sg-1.md' },
        { id: 'sgv-1', path: 'modules/self-governance/sgv-1.md' },
        { id: 'ph-1', path: 'modules/philosophy/ph-1.md' },
        { id: 'cs-1', path: 'modules/code-syntax/cs-1.md' },
      ],
      files: { 'modules/frontiers-emotional/fe-1.md': 'x', 'modules/selfgov/sg-1.md': 'x', 'modules/self-governance/sgv-1.md': 'x',
        'modules/philosophy/ph-1.md': 'x', 'modules/code-syntax/cs-1.md': 'x', 'modules/unregistered-dir/u.md': 'x' },
    } );
    const r = prefixWalk( buildModuleSnapshot( paths ) );
    const verdict = ( list, prefix ) => r.prefixes.find( ( p ) => p.list === list && p.prefix === prefix );
    assert.equal( verdict( 'restricted_allowed', 'modules/selfgov/' ).verdict, 'matches' );
    assert.equal( verdict( 'restricted_allowed', 'modules/frontiers-emotional/' ).verdict, 'matches' );
    assert.equal( verdict( 'restricted_allowed', 'modules/voice/' ).verdict, 'no_match_absent_category' );
    assert.equal( verdict( 'standard_blocked', 'modules/appforge/' ).verdict, 'no_match_absent_category' );
    const frontier = verdict( 'restricted_allowed_13_66_0_replaced', 'modules/frontier/' );
    assert.equal( frontier.verdict, 'no_match_misspelling_candidate' );
    assert.deepEqual( frontier.near_directories, [ 'frontiers-emotional' ] );
    assert.ok( r.directories.some( ( d ) => d.directory === 'modules/unregistered-dir/' && d.module_files_on_disk === 1 && d.modules_registered === 0 ),
      'a directory on disk that nothing registers is found by the walk' );
    assert.equal( r.restricted_visible.before_13_66_0.total, 2 );
    assert.equal( r.restricted_visible.after_13_67_0.total, 4 );
    assert.deepEqual( r.restricted_visible.newly_visible.map( ( n ) => n.id ).sort(), [ 'fe-1', 'sg-1' ] );
    assert.deepEqual( r.restricted_visible.no_longer_visible, [] );
    assert.deepEqual( r.restricted_visible.newly_visible_blocked_at_standard, [] );
  } );
} );
