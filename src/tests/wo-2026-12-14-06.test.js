// src/tests/wo-2026-12-14-06.test.js  (claude-connector v13.68.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-14-06 R1 and C1: the derived search over the tool
// registry (scripts/wo-2026-12-14-06-tool-surface-search.mjs).
//
//   on this tree   every registered tool is classified, every candidate the
//                  derivation finds has a reading on record and no reading is
//                  stale; the ten mutation tools, the content readers and the
//                  enumerators are the classes the delivery reports;
//   on fixtures    the search finds a tool through a member access, a spread,
//                  an arrow function and a fall-through case; it does not
//                  count the '/data/skill/SKILL.md' environment default as the
//                  tree; it survives a regex literal holding a brace; it
//                  reports an unclassified candidate and a stale reading; it
//                  reads a gateway's whitelist and refusal set.
//
// The connector's src/ is unchanged by this order (P5, C6): these tests
// drive the search, which is read only.
// ---------------------------------------------------------------------------

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const S = await import( '../../scripts/wo-2026-12-14-06-tool-surface-search.mjs' );
const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );

const roots = [];
after( () => { for ( const r of roots ) rmSync( r, { recursive: true, force: true } ); } );

/** A temporary tree with the given files (path -> text). */
function tree( files ) {
  const root = mkdtempSync( join( tmpdir(), 'wo1406-' ) );
  roots.push( root );
  for ( const [ rel, text ] of Object.entries( files ) ) {
    const full = join( root, rel );
    mkdirSync( dirname( full ), { recursive: true } );
    writeFileSync( full, text );
  }
  return root;
}

const MEMORY = 'export const MEMORY_TOOL_NAMES = new Set([\n  \'memory_write\',\n]);\nexport async function dispatchMemoryTool(name, args) { return { name, args }; }\n';

/** A fixture connector: `cases` is the switch body. */
function connector( cases, extra = {} ) {
  return tree( {
    'src/server-http.js': `import { getContentPaths, helpers, viaSpread, arrowReach, regexy, envOnly } from './tools/t.js';\n`
      + `async function dispatchToolCallCore(name, args, context = null) {\n  switch (name) {\n${ cases }\n    default:\n      throw new Error('Unknown tool');\n  }\n}\n`,
    'src/tools-memory/index.js': MEMORY,
    'src/tools/t.js': [
      'export function getContentPaths() { return { modulesDir: "/x/modules/" }; }',
      'export function reach() { return getContentPaths(); }',
      'export const helpers = { reach };',
      'export function viaSpread() { return { ...reach() }; }',
      'export const arrowReach = (a) => { return reach(a); };',
      'export function regexy(s) { const re = /[{]+/g; return s.replace(re, "") + reach(); }',
      'export function envOnly() { const p = process.env.SKILL_FILE_PATH || "/data/skill/SKILL.md"; return p.replace(/SKILL\\.md$/, "x"); }',
      'export function harmless() { return 1; }',
    ].join( '\n' ) + '\n',
    ...extra,
  } );
}

describe( 'the search on this tree', () => {
  const r = S.searchToolSurface( ROOT );

  test( 'every tool is classified and the readings match the derivation', () => {
    assert.deepEqual( r.problems, [] );
    assert.equal( r.summary.unclassified, 0 );
    assert.equal( r.summary.classified, r.summary.registry );
    assert.equal( r.summary.registry, r.summary.dispatch_cases + r.summary.memory_tools );
    assert.equal( r.summary.unbalanced_files, 0 );
    const candidates = r.tools.filter( ( t ) => t.candidate ).map( ( t ) => t.tool ).sort();
    assert.deepEqual( candidates, Object.keys( S.CLASSIFICATION ).sort() );
  } );

  test( 'the memory tools are in the registry', () => {
    assert.ok( r.summary.memory_tools >= 6 );
    assert.ok( r.tools.some( ( t ) => t.tool === 'memory_write' && t.registered_by === 'MEMORY_TOOL_NAMES' ) );
  } );

  // v13.69.0 (WORK-ORDER-2026-12-15-01): personality_write is retired and
  // writes nothing, so the derivation classifies it none; nine remain.
  test( 'the ten mutation tools', () => {
    const got = r.tools.filter( ( t ) => t.classification === 'mutates_modules' ).map( ( t ) => t.tool ).sort();
    assert.deepEqual( got, [ 'dispatch_rule_add', 'module_delete', 'module_restore', 'module_write', 'reference_write',
      'skill_merge_additions', 'skill_rollback', 'skill_write', 'skill_write_addition' ] );
    assert.equal( r.tools.find( ( t ) => t.tool === 'personality_write' ).classification, 'none' );
  } );

  test( 'the content readers, with the three already filtered marked', () => {
    const got = r.tools.filter( ( t ) => t.classification === 'reads_module_content' );
    assert.deepEqual( got.map( ( t ) => t.tool ).sort(), [ 'module_file_events', 'module_ledger', 'module_read', 'skill_compile',
      'skill_consistency_audit', 'skill_load_specialist', 'skill_read', 'skill_recompile' ] );
    assert.deepEqual( got.filter( ( t ) => t.level_applied ).map( ( t ) => t.tool ).sort(), [ 'skill_compile', 'skill_load_specialist', 'skill_recompile' ] );
  } );

  test( 'the enumerators', () => {
    const got = r.tools.filter( ( t ) => t.classification === 'leaks_module_enumeration' ).map( ( t ) => t.tool ).sort();
    assert.deepEqual( got, [ 'module_resolve', 'reference_list', 'reference_read', 'skill_audit', 'skill_selection_report', 'store_discipline' ] );
  } );

  test( 'the arbitrary-code tools are registered and counted apart', () => {
    assert.equal( r.summary.arbitrary_code_unclassifiable_by_search, Object.keys( S.ARBITRARY_CODE ).length );
    assert.ok( r.tools.find( ( t ) => t.tool === 'script_execute' ).arbitrary_code );
  } );
} );

describe( 'the search on fixtures', () => {
  test( 'a member access, a spread, an arrow and a fall-through case each reach the tree', () => {
    const root = connector( [
      '    case "module_read": return helpers.reach();',
      '    case "module_resolve": return viaSpread();',
      '    case "skill_audit": return arrowReach(args);',
      '    case "reference_list":',
      '    case "reference_read": return regexy("a");',
    ].join( '\n' ) );
    const r = S.searchToolSurface( root );
    for ( const name of [ 'module_read', 'module_resolve', 'skill_audit', 'reference_list', 'reference_read' ] ) {
      const t = r.tools.find( ( x ) => x.tool === name );
      assert.equal( t.candidate, true, `${ name } did not reach the tree` );
      assert.ok( t.touches.includes( 'root:getContentPaths' ), `${ name } touches ${ t.touches }` );
    }
  } );

  test( 'the SKILL.md environment default is not the tree', () => {
    const r = S.searchToolSurface( connector( '    case "web_search": return envOnly();' ) );
    const t = r.tools.find( ( x ) => x.tool === 'web_search' );
    assert.equal( t.candidate, false );
    assert.equal( t.classification, 'none' );
  } );

  test( 'a regex literal holding a brace does not break the index', () => {
    const r = S.searchToolSurface( connector( '    case "reference_read": return regexy("a");' ) );
    assert.equal( r.summary.unbalanced_files, 0 );
    assert.equal( r.tools.find( ( x ) => x.tool === 'reference_read' ).candidate, true );
  } );

  test( 'a candidate with no reading is a problem, and so is a stale reading', () => {
    const r = S.searchToolSurface( connector( '    case "brand_new_tool": return helpers.reach();\n    case "module_read": return harmless();' ) );
    const t = r.tools.find( ( x ) => x.tool === 'brand_new_tool' );
    assert.equal( t.candidate, true );
    assert.equal( t.classification, null );
    assert.ok( r.problems.some( ( p ) => /candidates with no classification: brand_new_tool/.test( p ) ), r.problems.join( '\n' ) );
    assert.ok( r.problems.some( ( p ) => /classified but not a candidate: .*\bmodule_read\b/.test( p ) ), r.problems.join( '\n' ) );
  } );

  test( 'a tool that reaches nothing is none by derivation, and the memory tools are registered', () => {
    const r = S.searchToolSurface( connector( '    case "web_search": return harmless();' ) );
    assert.equal( r.tools.find( ( x ) => x.tool === 'web_search' ).basis, 'not reached: no function reachable from its case touches the module tree' );
    assert.equal( r.summary.memory_tools, 1 );
    assert.equal( r.summary.registry, 2 );
  } );

  test( 'a gateway\'s whitelist and refusal set are read from its source', () => {
    const gw = tree( {
      'routes/ti-chat.js': "// 'module_write' in a comment is not listed\nconst CONNECTOR_TOOL_CHAT_WHITELIST = new Set( [\n  // 'skill_write'\n  'module_read', 'web_search',\n] );\n",
      'lib/module-mutation-tools.js': "export const MODULE_MUTATION_TOOLS = Object.freeze( [\n  'module_write',\n] );\n",
    } );
    const r = S.searchToolSurface( connector( '    case "module_read": return helpers.reach();\n    case "module_write": return helpers.reach();' ), { gateway: gw } );
    const read = r.tools.find( ( x ) => x.tool === 'module_read' );
    const write = r.tools.find( ( x ) => x.tool === 'module_write' );
    assert.equal( read.on_chat_whitelist, true );
    assert.equal( write.on_chat_whitelist, false );
    assert.equal( write.refused_on_model_path, true );
    assert.deepEqual( r.summary.mutates_modules_on_chat_whitelist, [] );
    assert.deepEqual( r.summary.whitelisted_names_not_in_registry, [ 'web_search' ] );
  } );

  test( 'blankRegexLiterals keeps offsets and strings', () => {
    const src = 'const a = /x{2}/g; const b = "a/b{"; const c = x / 2;';
    const out = S.blankRegexLiterals( src );
    assert.equal( out.length, src.length );
    assert.ok( ! out.includes( 'x{2}' ) );
    assert.ok( out.includes( '"a/b{"' ) );
    assert.ok( out.includes( 'x / 2' ) );
  } );
} );
