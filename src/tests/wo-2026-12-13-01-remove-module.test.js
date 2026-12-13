// src/tests/wo-2026-12-13-01-remove-module.test.js  (claude-connector v13.57.0, WORK-ORDER-2026-12-13-01 Part A)
// ---------------------------------------------------------------------------
// R1 steps (a) and (b) through scripts/wo-2026-12-13-01-remove-module.mjs,
// run as the operator would run it, on throwaway volumes shaped like the live
// one; then step (c) through the real module_delete handler. The falsifier
// (Part H) is driven both ways: a third reference stops the run, and an
// unreadable MANIFEST_APPEND.json stops R1(a).
// ---------------------------------------------------------------------------

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const HERE = dirname( fileURLToPath( import.meta.url ) );
const SCRIPT = join( HERE, '..', '..', 'scripts', 'wo-2026-12-13-01-remove-module.mjs' );
const sha = ( b ) => createHash( 'sha256' ).update( b ).digest( 'hex' );
const ID = 'meta-gemini-counterpull';
const QUOTE = 'remove the meta-gemini-counterpul - gemini will not be needed';

const volumes = [];
afterEach( () => { while ( volumes.length ) volumes.pop()(); } );

const GEMINI_BODY = '---\nid: meta-gemini-counterpull\nversion: 1.1.0\n---\n# Gemini counterpull\n' + Array.from( { length: 40 }, ( _, i ) => `Line ${ i } of the counterpull.` ).join( '\n' ) + '\n';

function append15() {
  return {
    manifest_append_version: '1.5',
    notes: 'v1.3: Registered meta-gemini-counterpull v1.1.0 as mandatory (was on disk but not in manifest).',
    modules: [
      { id: 'meta-tenax-tool-priority', path: 'modules/meta/meta-tenax-tool-priority.md', mandatory: true,
        triggers: { keywords: [ 'tool' ], phrases: [ 'tool routing' ] }, adjacency: { co_load: [ 'meta-deepseek-counterpull', ID ] }, line_count_estimate: 60 },
      { id: 'meta-deepseek-counterpull', path: 'modules/meta/meta-deepseek-counterpull.md', mandatory: true, triggers: { keywords: [ 'deepseek' ] }, line_count_estimate: 70 },
      { id: ID, path: `modules/meta/${ ID }.md`, mandatory: true, summary: 'Gemini-specific voice counterpull.',
        triggers: { keywords: [ 'gemini', 'provider' ], phrases: [ 'gemini provider', 'gemini voice' ] }, tags: [ 'meta', 'gemini' ],
        adjacency: { co_load: [ 'meta-tenax-tool-priority', 'meta-llm-environment' ] }, line_count_estimate: 80 },
      { id: 'rapport-integration-dispatch', path: 'modules/rapport/rapport-integration-dispatch.md', always_load: true, adjacency: { co_load: [] }, version: '1.1.0', line_count_estimate: 56 },
    ],
    learned_linkages: [],
  };
}

/** A volume shaped like the live one. `patch` edits the files before they are written. */
function volume( patch = {} ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-1213-rm-' ) );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  const manifest = patch.manifest || { budget: { max_compiled_lines: 9200, core_reserve_lines: 250 }, modules: [
    { id: 'meta-llm-environment', path: 'modules/meta/meta-llm-environment.md', always_load: true, triggers: { keywords: [ 'provider' ], phrases: [ 'TENAX-PROVIDER: gemini' ] } },
    { id: 'meta-self-check', path: 'modules/meta/meta-self-check.md' },
    { id: 'garden', path: 'modules/garden/garden.md', triggers: { keywords: [ 'morning' ] } },
  ] };
  write( 'SKILL.md', '# S' );
  write( 'CORE.md', patch.core || '# Core\nCareful.\n' );
  write( 'DISPATCH_RULES.json', JSON.stringify( patch.dispatch || { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } }, null, 2 ) );
  write( 'MANIFEST.json', JSON.stringify( manifest, null, 2 ) );
  if ( patch.appendRaw !== undefined ) write( 'MANIFEST_APPEND.json', patch.appendRaw );
  else write( 'MANIFEST_APPEND.json', JSON.stringify( patch.append || append15(), null, 2 ) + '\n' );
  for ( const [ name, mods ] of Object.entries( patch.fragments || {} ) ) write( `references/manifest/${ name }`, JSON.stringify( { modules: mods }, null, 2 ) );
  write( `modules/meta/${ ID }.md`, GEMINI_BODY );
  for ( const p of [ 'modules/meta/meta-tenax-tool-priority.md', 'modules/meta/meta-deepseek-counterpull.md', 'modules/rapport/rapport-integration-dispatch.md',
    'modules/meta/meta-llm-environment.md', 'modules/meta/meta-self-check.md', 'modules/garden/garden.md' ] ) write( p, `# ${ p }\nbody\n` );
  volumes.push( () => rmSync( root, { recursive: true, force: true } ) );
  return { root, ava };
}

function run( vol, ...extra ) {
  const out = join( vol.root, 'report.json' );
  const r = spawnSync( process.execPath, [ SCRIPT, '--volume', vol.ava, '--json', out, ...extra ], {
    encoding: 'utf8', env: { ...process.env, SELF_MODEL_ENABLED: 'false', WP_SKILL_URL: '' }, timeout: 120000,
  } );
  const report = existsSync( out ) ? JSON.parse( readFileSync( out, 'utf8' ) ) : null;
  return { code: r.status, report, stderr: r.stderr };
}

test( 'R2, H: the dry run derives the reference set, finds exactly the two expected references, and writes nothing', () => {
  const vol = volume();
  const before = readFileSync( join( vol.ava, 'MANIFEST_APPEND.json' ) );
  const { code, report, stderr } = run( vol );
  assert.equal( code, 0, stderr || JSON.stringify( report && report.verdict ) );
  const r2 = report.r2_reference_set;
  assert.equal( r2.registration_in_append, 1 );
  assert.equal( r2.holder_co_load_in_append, 1 );
  assert.deepEqual( r2.third_references, [] );
  assert.deepEqual( r2.id_hits.filter( ( h ) => h.class === 'holder_co_load' ).map( ( h ) => h.pointer ), [ '/modules/0/adjacency/co_load/1' ] );
  assert.deepEqual( r2.id_hits.filter( ( h ) => h.class === 'history_note' ).map( ( h ) => h.pointer ), [ '/notes' ] );
  assert.deepEqual( r2.searched.map( ( s ) => s.file ), [ 'MANIFEST.json', 'MANIFEST_APPEND.json', 'DISPATCH_RULES.json', 'CORE.md' ] );
  // R3: the provider detection outside the removed entry is found and kept.
  const kept = r2.keyword_triggers.filter( ( h ) => ! h.removed_with_entry );
  assert.deepEqual( kept.map( ( h ) => [ h.file, h.entry_id, h.value ] ), [ [ 'MANIFEST.json', 'meta-llm-environment', 'TENAX-PROVIDER: gemini' ] ] );
  assert.equal( report.plan.version_from, '1.5' );
  assert.equal( report.plan.version_to, '1.6' );
  assert.deepEqual( report.plan.co_load_after, [ 'meta-deepseek-counterpull' ] );
  assert.match( report.plan.note_appended, new RegExp( `"${ QUOTE }"` ) );
  assert.equal( report.plan.layout.formatting_preserved_for_untouched_entries, true );
  assert.equal( report.d4_compile.ran, true );
  assert.equal( report.d4_compile.pass, true, JSON.stringify( report.d4_compile.failures ) );
  assert.ok( report.d4_compile.before.every( ( q ) => q.loaded.includes( ID ) ), 'mandatory before' );
  assert.ok( report.d4_compile.after.every( ( q ) => ! q.loaded.includes( ID ) ), 'gone after' );
  assert.ok( report.d4_compile.after.every( ( q ) => q.loaded.includes( 'meta-llm-environment' ) ), 'R3: detection still loads' );
  // R4: given back is the file, measured.
  assert.equal( report.r4_guaranteed_set.given_back.bytes, Buffer.byteLength( GEMINI_BODY ) );
  assert.equal( report.r4_guaranteed_set.given_back.lines, GEMINI_BODY.split( '\n' ).length );
  assert.match( report.r4_guaranteed_set.after.summary, /mandatory: true only/ );
  assert.equal( report.next_step_c.dry_run.args.expected_sha256, sha( GEMINI_BODY ) );
  assert.equal( report.next_step_c.hash_matches_order, false, 'the fixture is not the live file, and the report says so' );
  assert.ok( readFileSync( join( vol.ava, 'MANIFEST_APPEND.json' ) ).equals( before ), 'a dry run writes nothing' );
} );

test( 'R1 (a), (b), (c): applied, verified, backed up; then module_delete quarantines the file and the compile no longer names it', async () => {
  const vol = volume();
  const original = readFileSync( join( vol.ava, 'MANIFEST_APPEND.json' ), 'utf8' );
  const { code, report, stderr } = run( vol, '--apply' );
  assert.equal( code, 0, stderr || JSON.stringify( report && report.verdict ) );
  assert.equal( report.applied.verified, true );
  assert.equal( readFileSync( report.applied.backup, 'utf8' ), original, 'the original is kept beside it' );
  const after = JSON.parse( readFileSync( join( vol.ava, 'MANIFEST_APPEND.json' ), 'utf8' ) );
  assert.equal( after.manifest_append_version, '1.6' );
  assert.equal( after.modules.some( ( m ) => m.id === ID ), false );
  assert.deepEqual( after.modules[ 0 ].adjacency.co_load, [ 'meta-deepseek-counterpull' ] );
  const want = append15();
  want.modules.splice( 2, 1 );
  want.modules[ 0 ].adjacency.co_load = [ 'meta-deepseek-counterpull' ];
  assert.deepEqual( { ...after, notes: null, manifest_append_version: null }, { ...want, notes: null, manifest_append_version: null }, 'no other entry changed' );
  assert.ok( after.notes.startsWith( append15().notes + ' ' ), 'the notes are extended, not replaced' );
  // Step (c), through the real tool.
  process.env.SELF_MODEL_ENABLED = 'false';
  const saved = process.env.SKILL_FILE_PATH;
  process.env.SKILL_FILE_PATH = join( vol.ava, '..', 'SKILL.md' );
  try {
    const TOOLS = await import( '../tools/module-file-tools.js' );
    const call = async ( args ) => JSON.parse( ( await TOOLS.handleModuleDelete( args ) ).content[ 0 ].text );
    const c = report.next_step_c;
    const dry = await call( c.dry_run.args );
    assert.deepEqual( dry.refusals || [], [], JSON.stringify( dry.refusals ) );
    const done = await call( c.confirmed.args );
    assert.equal( done.done, true, JSON.stringify( done.refusals ) );
    assert.equal( existsSync( join( vol.ava, `modules/meta/${ ID }.md` ) ), false );
    assert.ok( existsSync( join( vol.ava, 'quarantine', `modules/meta/${ ID }.md` ) ) );
    const ev = JSON.parse( ( TOOLS.handleModuleFileEvents( { id: ID } ) ).content[ 0 ].text ).events.pop();
    assert.equal( ev.sha256, sha( GEMINI_BODY ) );
    assert.equal( ev.unregistered_last_file, true );
    assert.match( ev.reason, new RegExp( QUOTE ) );
    const SM = await import( '../tools/skill-modular.js' );
    const body = JSON.parse( ( await SM.handleSkillCompile( { query: 'good morning', module_access_level: 'full' } ) ).content[ 0 ].text );
    assert.equal( body.modules_loaded.includes( ID ), false );
    assert.ok( body.modules_loaded.includes( 'meta-tenax-tool-priority' ) && body.modules_loaded.includes( 'meta-deepseek-counterpull' ) );
  } finally {
    if ( saved === undefined ) delete process.env.SKILL_FILE_PATH; else process.env.SKILL_FILE_PATH = saved;
  }
  // A second run finds nothing to do.
  const again = run( vol );
  assert.equal( again.code, 0 );
  assert.match( again.report.verdict, /already in place/ );
} );

test( 'H, falsifier: a third reference (a DISPATCH_RULES rule naming the id) stops the run and nothing is written', () => {
  const vol = volume( { dispatch: { layer0_mandatory: { rules: [ { id: 'r1', condition: 'provider_gemini', load: [ ID ] } ] }, learned_linkages: { rules: [] } } } );
  const before = readFileSync( join( vol.ava, 'MANIFEST_APPEND.json' ) );
  const { code, report } = run( vol, '--apply' );
  assert.equal( code, 4 );
  assert.deepEqual( report.r2_reference_set.third_references.map( ( t ) => t.where ), [ 'DISPATCH_RULES.json/layer0_mandatory/rules/0/load/0' ] );
  assert.ok( readFileSync( join( vol.ava, 'MANIFEST_APPEND.json' ) ).equals( before ) );
  assert.equal( readdirSync( vol.ava ).some( ( n ) => n.includes( '.bak-' ) ), false, 'no backup, because nothing was attempted' );
} );

test( 'H, falsifier: a registration in a fragment or CORE.md naming the id is a third reference', () => {
  const vol = volume( { fragments: { '20-meta.json': [ { id: ID, path: `modules/meta/${ ID }.md` } ] }, core: `# Core\nSee ${ ID } for Gemini.\n` } );
  const { code, report } = run( vol, '--skip-compile' );
  assert.equal( code, 4 );
  const where = report.r2_reference_set.third_references.map( ( t ) => t.where );
  assert.ok( where.includes( 'references/manifest/20-meta.json#/modules/0' ), JSON.stringify( where ) );
  assert.ok( where.includes( 'CORE.md:2' ), JSON.stringify( where ) );
} );

test( 'H: an unreadable live MANIFEST_APPEND.json stops R1(a); nothing is written', () => {
  const vol = volume( { appendRaw: '{ "manifest_append_version": "1.5", "modules": [ ' } );
  const { code, report } = run( vol, '--apply' );
  assert.equal( code, 3 );
  assert.match( report.verdict, /R1\(a\) does not proceed/ );
  assert.equal( readFileSync( join( vol.ava, 'MANIFEST_APPEND.json' ), 'utf8' ), '{ "manifest_append_version": "1.5", "modules": [ ' );
} );

test( 'a version that is not major.minor is not guessed at', () => {
  const a = append15();
  a.manifest_append_version = '1.5-live';
  const vol = volume( { append: a } );
  const { code, report } = run( vol, '--skip-compile', '--apply' );
  assert.equal( code, 3 );
  assert.match( report.verdict, /not major\.minor/ );
} );

test( 'whole-token matching: an id that only shares a prefix is not a reference', async () => {
  const { tokenMatcher } = await import( '../../scripts/wo-2026-12-13-01-remove-module.mjs' );
  const t = tokenMatcher( ID );
  assert.equal( t.test( `${ ID }-v2` ), false );
  assert.equal( t.test( `x${ ID }` ), false );
  assert.equal( t.test( `modules/meta/${ ID }.md` ), true );
  assert.equal( t.test( ID ), true );
} );

test( 'D4 judge: a module lost after the change fails; the removed id gone and modules gained pass', async () => {
  const { judgeCompiles } = await import( '../../scripts/wo-2026-12-13-01-remove-module.mjs' );
  const before = [ { query: 'q', loaded: [ 'a', 'b', ID ] } ];
  assert.equal( judgeCompiles( before, [ { query: 'q', loaded: [ 'a', 'b', 'c' ] } ], ID ).pass, true );
  assert.deepEqual( judgeCompiles( before, [ { query: 'q', loaded: [ 'a', 'b', 'c' ] } ], ID ).added, [ { query: 'q', gained: [ 'c' ] } ] );
  assert.deepEqual( judgeCompiles( before, [ { query: 'q', loaded: [ 'a' ] } ], ID ).failures, [ { query: 'q', lost: [ 'b' ] } ] );
  assert.deepEqual( judgeCompiles( before, [ { query: 'q', loaded: [ 'a', 'b', ID ] } ], ID ).failures, [ { query: 'q', still_loaded: ID } ] );
} );
