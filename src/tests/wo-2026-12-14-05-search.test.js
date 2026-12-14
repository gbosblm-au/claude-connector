// src/tests/wo-2026-12-14-05-search.test.js  (claude-connector v13.66.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-14-05 R11 and C7: the derived compile-caller search
// (scripts/wo-2026-12-14-05-compile-caller-search.mjs) finds callers from the
// code, and on this tree every compileSkill call passes an access level and
// both explicit-load handlers are called with the tool-call context.
// ---------------------------------------------------------------------------

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { searchCompileCallers, callArguments } from '../../scripts/wo-2026-12-14-05-compile-caller-search.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const tmp = mkdtempSync( join( tmpdir(), 'wo-121405-search-' ) );
after( () => rmSync( tmp, { recursive: true, force: true } ) );
mkdirSync( join( tmp, 'src', 'tools' ), { recursive: true } );
writeFileSync( join( tmp, 'src', 'tools', 'fixture.js' ), [
  'function compileSkill(q, h, p, prior = null, level = "full") { return q; }',
  '// compileSkill(a, b, c, d, e) in a comment is not a call',
  'export async function withLevel(args, context = null) { return compileSkill(args.q, "", paths, null, args.level); }',
  'export async function withoutLevel(args) { return compileSkill(args.q, "", paths, prior); }',
  'export async function handleSkillLoadSpecialist(args, context = null) { return 1; }',
  'async function dispatch(name, args, context) { return handleSkillLoadSpecialist(args); }',
].join( '\n' ) );

describe( 'the search reads the code', () => {
  const r = searchCompileCallers( tmp );

  test( 'calls are found with whether they pass the level; comments and the definition are not calls', () => {
    assert.deepEqual( r.compile_calls.map( ( c ) => [ c.in_function, c.passes_access_level ] ), [ [ 'withLevel', true ], [ 'withoutLevel', false ] ] );
    assert.equal( r.summary.compile_calls_without_access_level, 1 );
  } );

  test( 'an explicit loader called without the context is counted', () => {
    const e = r.entry_points.find( ( x ) => x.function === 'handleSkillLoadSpecialist' );
    assert.deepEqual( e.callers.map( ( c ) => [ c.in_function, c.passes_context ] ), [ [ 'dispatch', false ] ] );
    assert.equal( r.summary.explicit_loader_callers_without_context, 1 );
  } );

  test( 'callArguments splits at top-level commas only', () => {
    assert.deepEqual( callArguments( 'a, f(b, c), { d: 1, e: 2 }, "x,y")', 0 ), [ 'a', 'f(b, c)', '{ d: 1, e: 2 }', '"x,y"' ] );
  } );
} );

describe( 'C7 on this tree', () => {
  const r = searchCompileCallers( ROOT );

  test( 'every compileSkill call passes an access level', () => {
    assert.ok( r.compile_calls.length >= 2 );
    assert.deepEqual( r.compile_calls.filter( ( c ) => ! c.passes_access_level ), [] );
  } );

  test( 'both explicit-load handlers are called with the tool-call context', () => {
    for ( const name of [ 'handleSkillLoadSpecialist', 'handleSkillRecompile' ] ) {
      const e = r.entry_points.find( ( x ) => x.function === name );
      assert.ok( e && e.callers.length >= 1, name );
      assert.deepEqual( e.callers.filter( ( c ) => ! c.passes_context ), [], name );
    }
  } );
} );
