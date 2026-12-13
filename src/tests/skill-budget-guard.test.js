// src/tests/skill-budget-guard.test.js
//
// Fix 2 — Compile Budget Code Guard.
//
// ── What the guard is defending ───────────────────────────────────────────
//
// CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R2, R11): the budget is a token
// ceiling and charges moduleTokenCharge(), which is ceil((chars_measured + 2) x
// 0.3) for a module whose file hydrateLineCounts measured, and 0 for one it could
// not measure, because the compile cannot assemble a file it cannot read (such a
// module is named in budget_fallbacks). No line figure is charged. The tests
// below drive that exported function rather than a local copy of its arithmetic,
// so they test what the budget charges.
//
// v13.57.0 (WORK-ORDER-2026-12-13-01 R5): the budget charged budgetLines(),
// line_count_measured || line_count || line_count_estimate || 20.
//
// Before v13.57.0 the module-selection budget read `line_count_estimate || line_count || 20`.
// That default is fine for one unmeasured module and catastrophic when every
// module falls through: the budget believes a 4,000-line skill is 20 lines per
// entry and admits far more than it can carry.
//
// The failure is silent. Nothing in the compile looks wrong -- the skill is
// simply too big, and the cause is a manifest field nobody noticed had gone.
//
// So the assertions here are about the DIFFERENCE the guard makes to the number
// the budget would use, not merely that a field got populated. A guard that
// writes `line_count` somewhere the budget does not read is no guard at all.

import test   from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hydrateLineCounts, moduleTokenCharge } from '../tools/skill-modular.js';

/**
 * A temporary ava volume with module files on disk.
 *
 * @param {object} files Relative path to contents.
 * @returns {{ paths: object, dir: string }}
 */
function volume( files ) {
  const dir = mkdtempSync( join( tmpdir(), 'ava-vol-' ) );

  for ( const [ rel, content ] of Object.entries( files ) ) {
    const full = join( dir, rel );
    mkdirSync( join( full, '..' ), { recursive: true } );
    writeFileSync( full, content );
  }

  // getModularPaths builds paths by string concatenation, so avaDir carries a
  // trailing separator. Matched here rather than assumed.
  return { dir, paths: { avaDir: `${ dir }/` } };
}

/** The budget's own charge (the exported function, not a copy of it). */
function budgetFor( module ) {
  return moduleTokenCharge( module );
}

const BIG = Array.from( { length: 400 }, ( _, i ) => `line ${ i }` ).join( '\n' );
/** What a file of `text` costs: its characters and the two-character separator, at 0.3 tokens each. */
const cost = ( text ) => Math.ceil( ( text.length + 2 ) * 0.3 );

// ===========================================================================
// The acceptance criteria
// ===========================================================================

test( 'a manifest with no line-count data is sized from the real files', () => {
  // AC 1. This is the regression: every module falls through to 20, and the
  // budget admits a skill several times larger than it thinks.
  const { paths } = volume( {
    'modules/a.md': BIG,
    'modules/b.md': 'one\ntwo\nthree',
  } );

  const manifest = { modules: [
    { id: 'a', path: 'modules/a.md' },
    { id: 'b', path: 'modules/b.md' },
  ] };

  // Before: nothing measured, nothing charged.
  assert.equal( budgetFor( manifest.modules[ 0 ] ), 0 );

  const result = hydrateLineCounts( manifest, paths );

  assert.equal( result.measured, 2 );
  assert.equal( manifest.modules[ 0 ].line_count_measured, 400 );
  assert.equal( budgetFor( manifest.modules[ 0 ] ), cost( BIG ),
    'the 400-line module is charged its characters at 0.3 tokens each' );
  assert.equal( budgetFor( manifest.modules[ 1 ] ), cost( 'one\ntwo\nthree' ) );
} );

test( 'R5 (v13.57.0): a stated figure is kept, the file is measured, and the measurement is what the budget charges', () => {
  // AC 2 as amended by WORK-ORDER-2026-12-13-01 R5. Until v13.56.0 an entry
  // that stated a figure was never measured and the estimate was charged; the
  // estimates drift from the files (C-I: 216 of 229), so that short-circuit is
  // gone. A stated figure stays as written and is the fallback only where no
  // file can be measured.
  const { paths } = volume( { 'modules/a.md': BIG } );

  const manifest = { modules: [
    { id: 'a', path: 'modules/a.md', line_count_estimate: 120 },
    { id: 'b', path: 'modules/b.md', line_count: 45 },
  ] };

  const result = hydrateLineCounts( manifest, paths );

  assert.equal( result.measured, 1, 'the file that exists was measured' );
  assert.equal( manifest.modules[ 0 ].line_count_estimate, 120,
    'a declared estimate is not overwritten by a measurement' );
  assert.equal( manifest.modules[ 0 ].line_count_measured, 400 );
  assert.equal( budgetFor( manifest.modules[ 0 ] ), cost( BIG ),
    'the budget charges the measured file, not the 120 estimated lines' );

  // b.md does not exist: it is reported, and nothing is charged (it cannot load).
  assert.equal( manifest.modules[ 1 ].line_count, 45 );
  assert.equal( manifest.modules[ 1 ].line_count_measured, undefined );
  assert.equal( budgetFor( manifest.modules[ 1 ] ), 0, 'a stated line figure is not a charge' );
  assert.equal( result.unmeasured.length, 1 );
  assert.match( result.unmeasured[ 0 ], /^b \(file missing\)$/ );
} );

test( 'a module whose file is missing compiles and is reported', () => {
  // AC 3. CHANGED (13.59.0): the module is charged nothing, because the compile
  // cannot assemble a file that is not there; budget_fallbacks names it.
  const { paths } = volume( {} );

  const manifest = { modules: [ { id: 'gone', path: 'modules/gone.md' } ] };
  const result = hydrateLineCounts( manifest, paths );

  assert.equal( result.measured, 0 );
  assert.equal( result.unmeasured.length, 1 );
  assert.match( result.unmeasured[ 0 ], /gone/ );
  assert.match( result.unmeasured[ 0 ], /file missing/ );

  assert.equal( manifest.modules[ 0 ].line_count_measured, undefined,
    'the module is left untouched, not zeroed' );
  assert.equal( manifest.modules[ 0 ].chars_measured, undefined );
  assert.equal( budgetFor( manifest.modules[ 0 ] ), 0, 'nothing that cannot load is charged' );
} );

test( 'a module measured as zero is NOT written as zero', () => {
  // The subtle one. Writing 0 would make the module free, and a free module is
  // always selectable -- the budget would admit it ahead of modules that
  // honestly declared their size.
  //
  // countLines returns 0 only for empty content, so an empty file falls through
  // to the default rather than becoming a zero-cost entry.
  const { paths } = volume( { 'modules/empty.md': '' } );

  const manifest = { modules: [ { id: 'empty', path: 'modules/empty.md' } ] };
  hydrateLineCounts( manifest, paths );

  assert.notEqual( manifest.modules[ 0 ].line_count_measured, 0,
    'an empty module is not recorded as measured' );
  assert.equal( manifest.modules[ 0 ].chars_measured, undefined );
  // CHANGED (13.59.0): it is charged nothing, and it concatenates nothing.
  assert.equal( budgetFor( manifest.modules[ 0 ] ), 0 );
} );

// ===========================================================================
// The mutation the acceptance criteria call for
// ===========================================================================

test( 'AC 4: dropping the fields from one entry sizes it from its file', () => {
  // The criterion states this as a mutation test, so it is written as one: the
  // same manifest, one entry stripped, and the budget for that entry must come
  // from the file rather than the default.
  const { paths } = volume( {
    'modules/measured.md': BIG,
    'modules/stripped.md': BIG,
  } );

  const manifest = { modules: [
    { id: 'measured', path: 'modules/measured.md', line_count_estimate: 400 },
    { id: 'stripped', path: 'modules/stripped.md' },   // both fields removed
  ] };

  hydrateLineCounts( manifest, paths );

  assert.equal( budgetFor( manifest.modules[ 1 ] ), cost( BIG ),
    'the stripped entry is sized from its file' );
  assert.equal( budgetFor( manifest.modules[ 0 ] ),
                budgetFor( manifest.modules[ 1 ] ),
    'and agrees with the entry that declared the same size' );
} );

// ===========================================================================
// The guard must never be the reason a compile fails
// ===========================================================================

test( 'malformed manifest entries are skipped, not thrown on', () => {
  // A compile that dies here costs the session its entire skill, which is a far
  // worse outcome than a mis-sized budget.
  const { paths } = volume( { 'modules/ok.md': 'a\nb' } );

  const manifest = { modules: [
    null,
    undefined,
    {},                                   // no path
    { id: 'no-path' },
    { id: 'ok', path: 'modules/ok.md' },
  ] };

  assert.doesNotThrow( () => hydrateLineCounts( manifest, paths ) );
  assert.equal( manifest.modules[ 4 ].line_count_measured, 2, 'the valid entry is still measured' );
} );

test( 'a manifest with no modules array is handled', () => {
  const { paths } = volume( {} );
  for ( const manifest of [ {}, { modules: null }, null, undefined ] ) {
    assert.doesNotThrow( () => hydrateLineCounts( manifest, paths ) );
  }
} );

test( 'an unreadable file is reported, not thrown on', { skip: 0 === process.getuid?.()
  ? 'running as root, permissions are not enforced' : false }, () => {
  const { paths, dir } = volume( { 'modules/locked.md': BIG } );
  chmodSync( join( dir, 'modules/locked.md' ), 0o000 );

  try {
    const manifest = { modules: [ { id: 'locked', path: 'modules/locked.md' } ] };
    const result = hydrateLineCounts( manifest, paths );

    assert.equal( result.unmeasured.length, 1 );
    assert.match( result.unmeasured[ 0 ], /unreadable/ );
    assert.equal( budgetFor( manifest.modules[ 0 ] ), 0, 'nothing that cannot be read is charged' );
  } finally {
    chmodSync( join( dir, 'modules/locked.md' ), 0o644 );
    rmSync( dir, { recursive: true, force: true } );
  }
} );

// ===========================================================================
// The guard is actually called
// ===========================================================================

test( 'compileSkill runs the guard immediately after loading the manifest', async () => {
  // A guard nothing calls is not a guard. Asserted against the source because
  // compileSkill is internal and needs a full volume to invoke.
  const { readFileSync } = await import( 'node:fs' );
  const { dirname, join: j } = await import( 'node:path' );
  const { fileURLToPath } = await import( 'node:url' );

  const here = dirname( fileURLToPath( import.meta.url ) );
  const src = readFileSync( j( here, '..', 'tools', 'skill-modular.js' ), 'utf8' );

  const at = src.indexOf( 'const merged = loadMergedManifest(paths, readJsonFile);' );
  assert.notEqual( at, -1 );

  const after = src.slice( at, at + 400 );
  assert.match( after, /hydrateLineCounts\(manifest, paths\)/,
    'the guard runs before any budget arithmetic' );
} );
