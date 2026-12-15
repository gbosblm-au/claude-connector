// src/tests/wo-2026-12-15-01-search.test.js  (claude-connector v13.69.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-15-01 R2, C1 and C5: the derived search for every
// mention of PERSONALITY.md (scripts/wo-2026-12-15-01-personality-reader-search.mjs).
//
//   on this tree   every hit is classified, no reading is stale, and C5
//                  holds: nothing reads the file for a prompt or writes it;
//   on fixtures    a reader in a named function, a boot-time anonymous
//                  function, a route, a comment, a test, the history and a
//                  volume's CORE.md are each found and classed; an
//                  unclassified code hit and a stale reading are problems;
//                  a prompt reader or a writer fails C5.
// ---------------------------------------------------------------------------

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const S = await import( '../../scripts/wo-2026-12-15-01-personality-reader-search.mjs' );
const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );

const roots = [];
after( () => { for ( const r of roots ) rmSync( r, { recursive: true, force: true } ); } );
function tree( files ) {
  const root = mkdtempSync( join( tmpdir(), 'wo121501s-' ) );
  roots.push( root );
  for ( const [ rel, text ] of Object.entries( files ) ) {
    mkdirSync( dirname( join( root, rel ) ), { recursive: true } );
    writeFileSync( join( root, rel ), text );
  }
  return root;
}

describe( 'the search on this tree', () => {
  const r = S.searchPersonalityReaders( ROOT );
  test( 'every hit is classified, no reading is stale, and C5 holds', () => {
    assert.deepEqual( r.problems, [] );
    assert.equal( r.summary.c5_holds, true );
    assert.equal( r.hits.filter( ( h ) => h.class === 'reads_for_prompt' || h.class === 'writes' ).length, 0 );
    assert.equal( r.readings, '13.69.0' );
  } );
  test( 'the compile, the startup sync and personality_write no longer touch the file', () => {
    // Comments are prose (the removal is explained where it happened).
    const at = ( ctx ) => r.hits.filter( ( h ) => h.file === 'src/tools/skill-modular.js' && h.context === ctx && h.class !== 'comment' );
    assert.equal( at( 'compileSkill' ).length, 0 );
    assert.equal( r.hits.filter( ( h ) => /^\(anonymous function/.test( h.context ) && h.file === 'src/tools/skill-modular.js' ).length, 0 );
    assert.ok( at( 'handlePersonalityWrite' ).every( ( h ) => h.class === 'describes' ) );
  } );
  test( 'the 13.68.0 readings name the four writers and the prompt reader this order removed', () => {
    const t = S.READINGS_13_68_0;
    assert.equal( t[ 'src/tools/skill-modular.js::compileSkill' ].cls, 'reads_for_prompt' );
    assert.equal( t[ 'src/tools/skill-modular.js::handlePersonalityWrite' ].cls, 'writes' );
    assert.equal( t[ 'src/server-http.js::POST /restore-personality' ].cls, 'writes' );
    assert.equal( t[ 'src/tools/skill-modular.js::(anonymous function at line 155)' ].cls, 'reads_for_export' );
  } );
} );

describe( 'the search on fixtures', () => {
  const files = {
    'src/a.js': [
      '// PERSONALITY.md in a comment',
      'export function reader() { return readFileSync( dir + "PERSONALITY.md" ); }',
      '( async () => { const t = readFileSync( "PERSONALITY.md" ); } )();',
      'app.post("/push", (req, res) => { writeFileSync( "PERSONALITY.md", req.body ); });',
      'export const NAMES = [ "PERSONALITY.md" ];',
    ].join( '\n' ) + '\n',
    'src/tests/a.test.js': 'const f = "PERSONALITY.md";\n',
    'CHANGELOG-v1.0.0.md': 'PERSONALITY.md was retired.\n',
    'src/tool.py': '# PERSONALITY.md here is prose\nNAMES = {"PERSONALITY.md"}\n',
  };
  const volume = { 'CORE.md': 'Read PERSONALITY.md first.\n', 'modules/x/y.md': 'see personality.md\n', 'MANIFEST.json': '{"note":"PERSONALITY.md"}' };
  const r = S.searchPersonalityReaders( tree( files ), { volume: tree( volume ) } );
  const hit = ( file, line ) => r.hits.find( ( h ) => h.file === file && h.line === line );

  test( 'contexts: a named function, a boot-time anonymous function, a route, the top level', () => {
    assert.equal( hit( 'src/a.js', 2 ).context, 'reader' );
    assert.equal( hit( 'src/a.js', 3 ).context, '(anonymous function at line 3)' );
    assert.equal( hit( 'src/a.js', 4 ).context, 'POST /push' );
    assert.equal( hit( 'src/a.js', 5 ).context, '(top level)' );
  } );

  test( 'classes: comment, test, history, Python comment, volume prompt text and volume text', () => {
    assert.equal( hit( 'src/a.js', 1 ).class, 'comment' );
    assert.equal( hit( 'src/tests/a.test.js', 1 ).class, 'test' );
    assert.equal( hit( 'CHANGELOG-v1.0.0.md', 1 ).class, 'history' );
    assert.equal( hit( 'src/tool.py', 1 ).class, 'comment' );
    assert.equal( hit( 'src/tool.py', 2 ).class, null );
    assert.equal( hit( 'volume:CORE.md', 1 ).class, 'prompt_text' );
    assert.equal( hit( 'volume:modules/x/y.md', 1 ).class, 'prompt_text' );
    assert.equal( hit( 'volume:MANIFEST.json', 1 ).class, 'volume_text' );
  } );

  test( 'an unclassified code hit and a stale reading are problems', () => {
    assert.ok( r.problems.some( ( p ) => /code hits with no classification: .*src\/a\.js:2 \(reader\)/.test( p ) ), r.problems.join( '\n' ) );
    assert.ok( r.problems.some( ( p ) => /classifications no hit uses: .*src\/tools\/skill-modular\.js::getModularPaths/.test( p ) ) );
  } );

  test( 'a prompt reader or a writer fails C5', () => {
    assert.equal( S.classifyHit( { rel: 'src/x.js', onVolume: false, inComment: false, context: 'compileSkill' }, { 'src/x.js::compileSkill': { cls: 'reads_for_prompt', basis: 'b' } } ).cls, 'reads_for_prompt' );
    const root = tree( { 'src/tools/skill-modular.js': 'function compileSkill() { return readFileSync( paths.personalityFile ); }\n' } );
    const bad = S.searchPersonalityReaders( root, { readings: '13.68.0' } );
    assert.equal( bad.summary.c5_holds, false );
    assert.ok( bad.problems.some( ( p ) => /C5: still read for a prompt at src\/tools\/skill-modular\.js:1/.test( p ) ) );
  } );

  test( 'an unknown readings label is an error', () => {
    assert.throws( () => S.searchPersonalityReaders( ROOT, { readings: '1.0.0' } ), /no readings for 1\.0\.0/ );
  } );
} );
