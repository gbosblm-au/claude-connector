#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-21-01-mutations.mjs   (claude-connector v13.74.0)
 *
 * The named mutations of WORK-ORDER-2026-12-21-01, connector half: the compile
 * orders what it selected by a stable key, every-compile modules first, and
 * says so in module_order, which /ti-skill-compile passes on (Part E item 5).
 * Run through scripts/mutation-verifier.mjs: each claim's probe passes on this
 * tree, the mutation is applied to a scratch copy, and the same probe must then
 * fail.
 *
 *   node scripts/verify-wo-2026-12-21-01-mutations.mjs [CLAIM]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-21-01.test.js';
const OLD = 'src/tests/wo-2026-12-02-04.test.js';
const SKILL = 'src/tools/skill-modular.js';
const HTTP = 'src/server-http.js';
const m = ( claim, name, pattern, file, find, replace, test = T ) => ( { claim, name, test, pattern, edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  m( 'E5', 'every-compile modules are not put first', 'cacheOrder: every-compile first', SKILL, 'return [...unique.filter((id) => everyCompile.has(id)).sort(byId), ...unique.filter((id) => !everyCompile.has(id)).sort(byId)];', 'return [...unique].sort(byId);' ),
  m( 'E5', 'the order is by locale, not by code unit', 'cacheOrder: every-compile first', SKILL, "const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);", "const byId = (a, b) => a.localeCompare(b);" ),
  m( 'E5', 'a duplicate is kept twice', 'cacheOrder: every-compile first', SKILL, 'const unique = [...new Set(ids)];', 'const unique = [...ids];' ),
  m( 'E5', 'the compile keeps candidate order', 'E5: the compile loads every-compile modules first', SKILL, 'const orderedIds = cacheOrder(survivingIds.filter(id => id !== SELF_CHECK_ID), everyCompileIds);', 'const orderedIds = survivingIds.filter(id => id !== SELF_CHECK_ID);' ),
  m( 'E5', 'mandatory modules are not counted as every-compile', 'E5: the compile loads every-compile modules first', SKILL, '.filter((m) => m && (m.always_load || m.mandatory === true))', '.filter((m) => m && m.always_load)' ),
  m( 'E5', 'module_order names no every-compile group', 'E5: the compile loads every-compile modules first', SKILL, 'every_compile: loadedIds.filter((id) => everyCompileIds.has(id)),', 'every_compile: [],' ),
  m( 'E5', 'module_order names no selected group', 'E5: the compile loads every-compile modules first', SKILL, 'selected:      loadedIds.filter((id) => !everyCompileIds.has(id)),', 'selected:      [],' ),
  m( 'F3', 'the frozen group depends on the question', 'F3: two compiles of different questions', SKILL, 'const orderedIds = cacheOrder(survivingIds.filter(id => id !== SELF_CHECK_ID), everyCompileIds);', 'const orderedIds = cacheOrder(survivingIds.filter(id => id !== SELF_CHECK_ID), new Set());' ),
  m( 'E5', 'the endpoint drops module_order', 'the endpoint passes module_order on', HTTP, 'module_order:        parsed.module_order     || null,', 'module_order:        null,' ),
  m( 'E5', 'selection changes with the order (the 13.50.0 pins)', 'criterion 3', SKILL, 'const orderedIds = cacheOrder(survivingIds.filter(id => id !== SELF_CHECK_ID), everyCompileIds);', 'const orderedIds = cacheOrder(survivingIds.filter(id => id !== SELF_CHECK_ID && id !== \'soil\'), everyCompileIds);', OLD ),
];

const only = process.argv[ 2 ] || null;
const code = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-21-01-', only } );
console.log( `${ MUTATIONS.length } named mutations (WORK-ORDER-2026-12-21-01, connector v13.74.0).` );
process.exit( code );
