// src/tests/wo-2026-12-13-02.test.js  (claude-connector v13.58.0, WORK-ORDER-2026-12-13-02)
// ---------------------------------------------------------------------------
// R1 to R3 and Part G through scripts/wo-2026-12-13-02-entry-update.mjs, run
// as the operator would run it, on throwaway volumes shaped like the live one.
// R4 through the real skill_compile handler: an unmeasurable file is charged
// its line_count, not its line_count_estimate, and the answer names it; the
// negative control removes line_count. R5 and R6 on the gate's header and
// output, and on the protected-set notes.
// ---------------------------------------------------------------------------

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

process.env.SELF_MODEL_ENABLED = 'false';
process.env.WP_SKILL_URL = '';
const HERE = dirname( fileURLToPath( import.meta.url ) );
const SCRIPT = join( HERE, '..', '..', 'scripts', 'wo-2026-12-13-02-entry-update.mjs' );
const GATE_FILE = join( HERE, '..', '..', 'scripts', 'mandatory-load-gate.mjs' );
const SM = await import( '../tools/skill-modular.js' );
const OCC = await import( '../tools/skill-occupancy.js' );
const G = await import( '../../scripts/mandatory-load-gate.mjs' );
const U = await import( '../../scripts/wo-2026-12-13-02-entry-update.mjs' );
const sha = ( b ) => createHash( 'sha256' ).update( b ).digest( 'hex' );

const volumes = [];
afterEach( () => { while ( volumes.length ) volumes.pop()(); } );
const NO_RULES = { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } };

// ===========================================================================
// R4: the unmeasurable-file fallback
// ===========================================================================

function compileVolume( modules, budget ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-1302-r4-' ) );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  write( 'CORE.md', '# Core\nCareful.\n' );
  const entries = [];
  for ( const [ id, { body, entry } ] of Object.entries( modules ) ) {
    if ( body !== null ) write( `modules/x/${ id }.md`, body );
    entries.push( { id, path: `modules/x/${ id }.md`, ...entry } );
  }
  write( 'MANIFEST.json', JSON.stringify( { budget, modules: entries } ) );
  write( 'DISPATCH_RULES.json', JSON.stringify( NO_RULES ) );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
  volumes.push( () => rmSync( root, { recursive: true, force: true } ) );
}
const compile = async ( query ) => JSON.parse( ( await SM.handleSkillCompile( { query, module_access_level: 'full' } ) ).content[ 0 ].text );

// CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R2 route (b), R11): no line figure
// is charged. A module whose file cannot be measured is charged nothing,
// because the compile cannot assemble it; budget_fallbacks still names it, and
// its stated line_count and line_count_estimate make no difference.
test( 'R4, re-based: a file that cannot be measured is charged nothing, is not loaded, and the answer names it', async () => {
  compileVolume( {
    garden: { body: '# Garden\nWater deeply.\n', entry: { line_count_estimate: 2, triggers: { keywords: [ 'garden' ] } } },
    ghost:  { body: null, entry: { line_count: 120, line_count_estimate: 30, triggers: { keywords: [ 'ghost' ] } } },
  }, { max_compiled_tokens: 100 } );
  const body = await compile( 'garden ghost' );
  assert.deepEqual( body.budget_fallbacks, [ { id: 'ghost', charged_tokens: 0, why: 'file missing' } ] );
  assert.deepEqual( body.occupancy.truncation.demoted, [], 'charged nothing, it is not what the ceiling demotes' );
  assert.ok( ! body.occupancy.modules.some( ( m ) => m.id === 'ghost' ), 'and nothing of it is assembled: there is no file' );
  assert.match( body.budget_fallback_note, /ghost \(file missing\)/ );
} );

test( 'R4 negative control, re-based: without line_count the outcome is the same; no stated figure is a charge', async () => {
  compileVolume( {
    garden: { body: '# Garden\nWater deeply.\n', entry: { line_count_estimate: 2, triggers: { keywords: [ 'garden' ] } } },
    ghost:  { body: null, entry: { line_count_estimate: 30, triggers: { keywords: [ 'ghost' ] } } },
  }, { max_compiled_tokens: 100 } );
  const body = await compile( 'garden ghost' );
  assert.deepEqual( body.budget_fallbacks, [ { id: 'ghost', charged_tokens: 0, why: 'file missing' } ] );
  assert.deepEqual( body.occupancy.truncation.demoted, [] );
} );

test( 'R4: a measured module is not a fallback, and no line-basis function remains', async () => {
  compileVolume( { garden: { body: '# Garden\nWater deeply.\n', entry: { line_count: 99, line_count_estimate: 2, triggers: { keywords: [ 'garden' ] } } } },
    { max_compiled_tokens: 100 } );
  const body = await compile( 'garden' );
  assert.deepEqual( body.budget_fallbacks, [] );
  assert.equal( body.budget_fallback_note, undefined );
  assert.equal( SM.budgetBasis, undefined );
} );

// ===========================================================================
// R5, R6: the gate says what a stub run cannot see, and whose figure it is
// ===========================================================================

test( 'R5: the gate header states the stub-fixture blind spot and that a passing stub run is not evidence about it', () => {
  const src = readFileSync( GATE_FILE, 'utf8' );
  const header = src.slice( 0, src.indexOf( '*/' ) );
  assert.match( header, /cannot detect\s+\*?\s*divergence between a module's\s+\*?\s*line_count_estimate and its real file/ );
  assert.match( header, /observable only in --volume mode/ );
  assert.match( header, /A passing stub run is not evidence about estimate-versus-measure\s+\*?\s*divergence and must not be reported as such/ );
} );

test( 'R5, R6: a stub run says divergence is not observable and that its figures are the stub subset; a volume run says otherwise', async () => {
  const append = { manifest_append_version: 'f', modules: [ { id: 'm', path: 'modules/x/m.md', mandatory: true, line_count_estimate: 4, triggers: {} } ] };
  const stub = await G.runMandatoryLoadGate( { compile: SM.handleSkillCompile, compileTokenCap: OCC.compileTokenCap, before: append, after: append, queries: [ 'hello' ] } );
  assert.equal( stub.estimate_divergence_observable, false );
  assert.match( stub.figures_scope, /^a stub volume: only the MANIFEST_APPEND\.json under test/ );
  assert.match( stub.figures_scope, /not the live guaranteed set/ );
  const root = mkdtempSync( join( tmpdir(), 'wo-1302-vol-' ) );
  volumes.push( () => rmSync( root, { recursive: true, force: true } ) );
  mkdirSync( join( root, 'modules', 'x' ), { recursive: true } );
  writeFileSync( join( root, 'CORE.md' ), '# Core\n' );
  writeFileSync( join( root, 'MANIFEST.json' ), JSON.stringify( { budget: {}, modules: [] } ) );
  writeFileSync( join( root, 'DISPATCH_RULES.json' ), JSON.stringify( NO_RULES ) );
  writeFileSync( join( root, 'modules', 'x', 'm.md' ), '# m\n' );
  const vol = await G.runMandatoryLoadGate( { compile: SM.handleSkillCompile, compileTokenCap: OCC.compileTokenCap, before: append, after: append, queries: [ 'hello' ], volume: root } );
  assert.equal( vol.estimate_divergence_observable, true );
  assert.match( vol.figures_scope, /^the volume at / );
} );

test( 'R6: an over-ceiling note states the whole protected set: modules, measured lines, bytes and tokens', async () => {
  // CHANGED (13.59.0, R11): one ceiling, so one note, against the token allowance.
  const heavy = '# Heavy\n' + Array.from( { length: 120 }, ( _, i ) => `Rule ${ i }.` ).join( '\n' ) + '\n';
  compileVolume( { heavy: { body: heavy, entry: { mandatory: true, line_count_estimate: 1 } } }, { max_compiled_lines: 300, core_reserve_lines: 250, max_compiled_tokens: 10 } );
  const p = ( await compile( 'hello' ) ).protected_set;
  const whole = `1 modules, ${ p.lines_measured } lines, ${ p.bytes } bytes, ${ p.tokens_charged } tokens charged (${ p.tokens_est } on ceil(chars / 4))`;
  assert.ok( p.note.includes( `the protected set (${ whole }) exceeds the ${ p.token_ceiling.specialist_allowance_tokens }-token specialist allowance` ), p.note );
  assert.ok( ! /lines as the budget charges them|-line specialist allowance/.test( p.note ), 'no line ceiling is described' );
} );

// ===========================================================================
// R1 to R3 and Part G: the entry follows the body
// ===========================================================================

const OLD_SUMMARY = 'PF28 Queue 6: Self-Calibration Module Integration. Pre-generation depth target from stakes and fatigue, post-generation audit (compliance, register drift, uncertainty authenticity), adaptive activation (always-on vs stakes-triggered). Integrates Queues 1-5.';
const BODY_57 = '---\nid: selfgov-self-calibration\nversion: 1.1.0\n---\n' + Array.from( { length: 52 }, ( _, i ) => `T line ${ i }\n` ).join( '' );

function append( over = {} ) {
  return {
    manifest_append_version: '1.5',
    notes: 'v1.3: earlier history.',
    modules: [
      { id: 'selfgov-fatigue-detection', path: 'modules/selfgov/selfgov-fatigue-detection.md', category: 'selfgov', version: '1.0.0', mandatory: true, summary: 'Fatigue.', triggers: { keywords: [ 'tired' ] }, line_count_estimate: 40 },
      { id: 'selfgov-self-calibration', path: 'modules/selfgov/selfgov-self-calibration.md', category: 'selfgov', version: '1.0.0', mandatory: true, summary: OLD_SUMMARY,
        triggers: { keywords: [ 'self-calibration' ], phrases: [ 'check yourself' ], task_class: 'self_calibration' },
        adjacency: { co_load: [ 'selfgov-fatigue-detection' ] }, tags: [ 'selfgov', 'pf28' ], line_count_estimate: 65, ...over },
      { id: 'ref-module-instructions', path: 'modules/ref/ref-module-instructions.md', category: 'ref', version: '2.0.0', summary: 'How to write a module.', line_count_estimate: 90 },
    ],
    learned_linkages: [ { trigger_description: 'Self-calibration queries', trigger_patterns: [ 'audit yourself' ], module_to_add: 'selfgov-self-calibration', confidence: 0.9 } ],
  };
}

function volume( { appendObj = append(), appendRaw = null, body = BODY_57, manifestModules = [] } = {} ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-1302-' ) );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  write( 'SKILL.md', '# S' );
  write( 'CORE.md', '# Core\n' );
  write( 'DISPATCH_RULES.json', JSON.stringify( NO_RULES, null, 2 ) );
  write( 'MANIFEST.json', JSON.stringify( { budget: {}, modules: manifestModules }, null, 2 ) );
  write( 'MANIFEST_APPEND.json', appendRaw !== null ? appendRaw : JSON.stringify( appendObj, null, 2 ) + '\n' );
  write( 'modules/selfgov/selfgov-self-calibration.md', body );
  write( 'modules/selfgov/selfgov-fatigue-detection.md', '# f\n' );
  write( 'modules/ref/ref-module-instructions.md', '# r\n' );
  volumes.push( () => rmSync( root, { recursive: true, force: true } ) );
  return { root, ava };
}

function run( vol, ...extra ) {
  const out = join( vol.root, 'report.json' );
  const r = spawnSync( process.execPath, [ SCRIPT, '--volume', vol.ava, '--json', out, ...extra ], {
    encoding: 'utf8', env: { ...process.env, SELF_MODEL_ENABLED: 'false', WP_SKILL_URL: '' }, timeout: 60000 } );
  return { code: r.status, report: existsSync( out ) ? JSON.parse( readFileSync( out, 'utf8' ) ) : null, stderr: r.stderr };
}
const appendOf = ( vol ) => readFileSync( join( vol.ava, 'MANIFEST_APPEND.json' ), 'utf8' );
const bodyHash = ( vol ) => sha( readFileSync( join( vol.ava, 'modules/selfgov/selfgov-self-calibration.md' ) ) );

test( 'G: every place besides the registration is named, and the write waits until they have been read', () => {
  const vol = volume();
  const before = appendOf( vol );
  const r = run( vol );
  assert.equal( r.code, 4, r.stderr );
  assert.deepEqual( r.report.g_reference_set.not_the_registration.map( ( h ) => [ h.file, h.pointer, h.class ] ),
    [ [ 'MANIFEST_APPEND.json', '/learned_linkages/0/module_to_add', 'other' ] ] );
  assert.deepEqual( r.report.g_reference_set.registrations_elsewhere, [] );
  assert.equal( appendOf( vol ), before, 'nothing was written' );
  const accepted = run( vol, '--accept-references' );
  assert.equal( accepted.code, 0, JSON.stringify( accepted.report && accepted.report.verdict ) );
  assert.equal( appendOf( vol ), before, 'a dry run writes nothing' );
  assert.deepEqual( accepted.report.plan.c4_diff.changed_entries, [ { index: 1, id: 'selfgov-self-calibration', keys: [ 'version', 'summary', 'line_count_estimate' ] } ] );
} );

test( 'C1 to C5: applied, the entry reads 1.1.0 and 57 with the new clause, the note quotes Brian verbatim, no other entry changed, the body is untouched', () => {
  const vol = volume();
  const original = appendOf( vol );
  const hash = bodyHash( vol );
  const r = run( vol, '--accept-references', '--apply' );
  assert.equal( r.code, 0, JSON.stringify( r.report && r.report.verdict ) );
  const after = JSON.parse( appendOf( vol ) );
  const e = after.modules[ 1 ];
  assert.deepEqual( [ e.version, e.line_count_estimate ], [ '1.1.0', 57 ] );                       // C1
  assert.ok( e.summary.includes( U.NEW_CLAUSE ) && ! e.summary.includes( U.OLD_CLAUSE ) );        // C2
  assert.equal( e.summary, OLD_SUMMARY.replace( U.OLD_CLAUSE, U.NEW_CLAUSE ), 'the rest of the summary is kept' );
  assert.ok( after.notes.includes( '"9: selfgov-self-calibration - please make the required edits"' ) ); // C3
  assert.ok( after.notes.startsWith( 'v1.3: earlier history. ' ) );
  const want = append();
  for ( const i of [ 0, 2 ] ) assert.deepEqual( after.modules[ i ], want.modules[ i ] );          // C4, entry by entry
  for ( const k of [ 'triggers', 'path', 'category', 'mandatory', 'tags', 'adjacency' ] ) assert.deepEqual( e[ k ], want.modules[ 1 ][ k ], k );
  assert.equal( 'always_load' in e, false );
  assert.deepEqual( after.learned_linkages, want.learned_linkages );
  assert.equal( after.manifest_append_version, '1.6' );
  assert.equal( bodyHash( vol ), hash );                                                            // C5
  assert.deepEqual( [ r.report.applied.c5_body.unchanged, r.report.applied.verified ], [ true, true ] );
  assert.equal( readFileSync( r.report.applied.backup, 'utf8' ), original );
  const again = run( vol, '--accept-references' );
  assert.equal( again.code, 0 );
  assert.match( again.report.verdict, /already reads version 1\.1\.0, 57 lines/ );
} );

test( 'G: a registration of the id in MANIFEST.json is refused, because the compile would read that one', () => {
  const vol = volume( { manifestModules: [ { id: 'selfgov-self-calibration', path: 'modules/selfgov/selfgov-self-calibration.md', mandatory: true } ] } );
  const before = appendOf( vol );
  const r = run( vol, '--accept-references', '--apply' );
  assert.equal( r.code, 4 );
  assert.match( r.report.verdict, /also registered outside MANIFEST_APPEND\.json/ );
  assert.equal( appendOf( vol ), before );
} );

test( 'C5, R3: a body that is not v1.1.0 at 57 lines stops the run; the entry is not written from expectation', () => {
  const short = '---\nid: selfgov-self-calibration\nversion: 1.1.0\n---\n' + Array.from( { length: 49 }, ( _, i ) => `T ${ i }\n` ).join( '' );
  const vol = volume( { body: short } );
  const before = appendOf( vol );
  const r = run( vol, '--accept-references', '--apply' );
  assert.equal( r.code, 5 );
  assert.equal( r.report.body_before.lines, 54 );
  assert.equal( appendOf( vol ), before );
} );

test( 'a third state (version moved, count not) is refused, not written over', () => {
  const vol = volume( { appendObj: append( { version: '1.1.0' } ) } );
  const before = appendOf( vol );
  const r = run( vol, '--accept-references', '--apply' );
  assert.equal( r.code, 3 );
  assert.match( r.report.verdict, /third state/ );
  assert.equal( appendOf( vol ), before );
} );

test( 'G, second falsifier: an unreadable MANIFEST_APPEND.json stops R1', () => {
  const vol = volume( { appendRaw: '{ "manifest_append_version": "1.5", "modules": [' } );
  const r = run( vol, '--accept-references', '--apply' );
  assert.equal( r.code, 3 );
  assert.match( r.report.verdict, /R1 does not proceed/ );
  assert.equal( readdirSync( vol.ava ).some( ( n ) => n.includes( '.bak-' ) ), false );
} );

test( 'C4: the entry diff fails on a fourth key or on any other entry', () => {
  const a = append();
  const b = structuredClone( a );
  b.modules[ 1 ].version = '1.1.0';
  assert.equal( U.diffEntries( a, b ).ok, true );
  b.modules[ 1 ].tags = [ 'x' ];
  assert.match( U.diffEntries( a, b ).problems.join(), /selfgov-self-calibration changed tags/ );
  const c = structuredClone( a );
  c.modules[ 2 ].summary = 'changed';
  assert.match( U.diffEntries( a, c ).problems.join(), /entry 2 \(ref-module-instructions\) changed/ );
  const d = structuredClone( a );
  d.learned_linkages = [];
  assert.match( U.diffEntries( a, d ).problems.join(), /top-level learned_linkages changed/ );
} );
