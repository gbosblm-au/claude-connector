// src/tests/wo-2026-12-12-06-live-check.test.js  (claude-connector v13.56.0, WORK-ORDER-2026-12-12-06 R1, R2, R12, R15)
// ---------------------------------------------------------------------------
// The live check's reads, on throwaway files. The live volume is not here; what
// is tested is that each read reports what is in front of it: a key read only
// in a comment is not "read by code", an absent budget input is named as
// absent rather than filled silently, mandatory: true is counted per source,
// and the guaranteed set is measured from file bytes under both rules.
// ---------------------------------------------------------------------------

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SELF_MODEL_ENABLED = 'false';
const LC = await import( '../../scripts/wo-2026-12-12-06-live-check.mjs' );
const SM = await import( '../tools/skill-modular.js' );
const OCC = await import( '../tools/skill-occupancy.js' );
const MF = await import( '../tools/manifest-fragments.js' );
const FILES = await import( '../tools/module-files.js' );

const dirs = [];
afterEach( () => { while ( dirs.length ) rmSync( dirs.pop(), { recursive: true, force: true } ); } );
const tmp = () => { const d = mkdtempSync( join( tmpdir(), 'live-check-' ) ); dirs.push( d ); return d; };

test( 'R1, C2: a key named only in a comment is not read by code; a real read is named by file and line', () => {
  const d = tmp();
  const a = join( d, 'a.js' );
  const b = join( d, 'b.js' );
  writeFileSync( a, '// demotion_order is not read\n * specialist_budget_lines in prose\nconst x = 1;\n' );
  writeFileSync( b, 'const m = budget.max_compiled_lines || 750;\n' );
  const r = LC.whereKeysAreRead( [ 'demotion_order', 'specialist_budget_lines', 'max_compiled_lines' ], [ a, b ] );
  assert.equal( r.demotion_order.read_by_code, false );
  assert.equal( r.demotion_order.comment_hits, 1 );
  assert.equal( r.specialist_budget_lines.read_by_code, false );
  assert.equal( r.max_compiled_lines.read_by_code, true );
  assert.deepEqual( r.max_compiled_lines.code_hits.map( ( h ) => h.line ), [ 1 ] );
} );

test( 'R2, C3: the ceiling is computed with each input named; an absent input is said to be absent, not filled silently', () => {
  // CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R11): the token ceiling is the only ceiling; the line keys of
  // the 9,200-line budget the order quoted are named as present and not read.
  const full = LC.specialistPool( { max_compiled_lines: 9200, core_reserve_lines: 250, specialist_budget_lines: 650, max_compiled_tokens: 700000 }, OCC.compileTokenCap );
  assert.equal( full.ceiling_tokens, 700000 );
  assert.match( full.arithmetic, /^700000 \(max_compiled_tokens, MANIFEST\.json budget\.max_compiled_tokens\) less CORE, PERSONALITY and the self-check/ );
  assert.deepEqual( full.depends_on_defaults, [] );
  assert.deepEqual( full.line_keys_not_read, [ 'max_compiled_lines', 'core_reserve_lines', 'specialist_budget_lines' ] );
  const none = LC.specialistPool( {}, OCC.compileTokenCap );
  assert.equal( none.ceiling_tokens, 700000 );
  assert.deepEqual( none.depends_on_defaults, [ 'max_compiled_tokens' ] );
  assert.match( none.statement, /^NOT from the file: max_compiled_tokens absent, so the code default applied\.$/ );
} );

function volume() {
  const ava = join( tmp(), 'skill', 'ava' );
  const write = ( rel, text ) => { const f = join( ava, rel ); mkdirSync( join( f, '..' ), { recursive: true } ); writeFileSync( f, text ); };
  write( 'CORE.md', 'core\n' );
  write( 'modules/a.md', 'A'.repeat( 100 ) );
  write( 'modules/b.md', 'B'.repeat( 40 ) );
  write( 'modules/c.md', 'C'.repeat( 8 ) );
  write( 'MANIFEST.json', JSON.stringify( { budget: {}, modules: [ { id: 'a', path: 'modules/a.md', always_load: true, line_count_estimate: 999 } ] } ) );
  write( 'MANIFEST_APPEND.json', JSON.stringify( { modules: [ { id: 'b', path: 'modules/b.md', mandatory: true, line_count_estimate: 999 } ] } ) );
  write( 'references/manifest/10-x.json', JSON.stringify( { modules: [ { id: 'c', path: 'modules/c.md', mandatory: true, always_load: true } ] } ) );
  return ava;
}

test( 'R15, C16: mandatory: true is counted per source, fragments included', () => {
  const ava = volume();
  const r = LC.mandatoryBySource( ava, MF.loadManifestFragments );
  assert.equal( r.by_source[ 'MANIFEST.json' ].mandatory_true, 0 );
  assert.deepEqual( r.by_source[ 'MANIFEST_APPEND.json' ].ids, [ 'b' ] );
  assert.deepEqual( r.by_source[ 'references/manifest/10-x.json' ].also_always_load, [ 'c' ] );
} );

test( 'R12, C12: the guaranteed set is measured from file bytes under both rules, never from line_count_estimate', () => {
  const ava = volume();
  const paths = LC.pathsFor( SM.getModularPaths(), ava );
  const merged = MF.loadMergedManifest( paths, ( p, fb ) => { try { return JSON.parse( readFileSync( p, 'utf8' ) ); } catch { return fb; } }, { quiet: true } ).manifest;
  const before = LC.measureGuaranteed( ava, merged, FILES.resolveModulePath, paths, 'always_load' );
  const after = LC.measureGuaranteed( ava, merged, FILES.resolveModulePath, paths, 'always_load_or_mandatory' );
  assert.deepEqual( [ before.modules, before.module_bytes, before.core_bytes ], [ 2, 108, 5 ] );
  assert.deepEqual( [ after.modules, after.module_bytes ], [ 3, 148 ] );
  assert.equal( after.estimated_tokens, Math.ceil( ( 148 + 5 ) / 4 ) );
  // CHANGED 13.60.0 (WORK-ORDER-2026-12-14-01 R10): on 13.59.0 this asserted
  // token_ceiling 40000. measureGuaranteed reports no ceiling and no overage.
  assert.ok( ! ( 'token_ceiling' in after ) && ! ( 'overage_estimated_tokens' in after ) );
} );
