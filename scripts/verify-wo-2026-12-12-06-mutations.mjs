#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-12-06-mutations.mjs   (claude-connector v13.56.0; WORK-ORDER-2026-12-12-06 R3, R4, R6, R7, R11, R12, R15)
 *
 * Brian's ruling A1 ("Honour it."): layer0Mandatory reads mandatory: true; the
 * protected set is never demoted or truncated and is reported, measured, when
 * it passes a ceiling; the census and C-E count it; the gate labels the budget
 * its verdict was computed on and judges protection removed by the change.
 * Each mutation breaks the shipped code on a scratch copy; its probe must go
 * red there and be green on the unmutated tree (scripts/mutation-verifier.mjs).
 *
 *   node scripts/verify-wo-2026-12-12-06-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const KEY = 'src/tests/mandatory-key.test.js';
const GATE_TEST = 'src/tests/mandatory-load-gate.test.js';
const LC_TEST = 'src/tests/wo-2026-12-12-06-live-check.test.js';
const SM = 'src/tools/skill-modular.js';
const GATE = 'scripts/mandatory-load-gate.mjs';
const LC = 'scripts/wo-2026-12-12-06-live-check.mjs';
const MC = 'src/tools/module-consistency.js';
const AL = 'src/tools/always-load-census.js';

const m = ( claim, name, test, pattern, file, find, replace ) => ( { claim, name, test, pattern, edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  m( 'C8', 'layer0 ignores mandatory: true', KEY, 'C8, R6', SM,
    '    if (module.always_load || module.mandatory === true) mandatorySet.add(module.id);', '    if (module.always_load) mandatorySet.add(module.id);' ),
  m( 'C8', 'layer0 reads any truthy mandatory', KEY, 'C8, R6', SM,
    '    if (module.always_load || module.mandatory === true) mandatorySet.add(module.id);', '    if (module.always_load || module.mandatory) mandatorySet.add(module.id);' ),
  m( 'R6', 'layer0 ignores mandatory: true (a compile on a query its triggers miss)', KEY, 'R6: a mandatory module loads on a query', SM,
    '    if (module.always_load || module.mandatory === true) mandatorySet.add(module.id);', '    if (module.always_load) mandatorySet.add(module.id);' ),
  // CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R11): one ceiling, tokens. C9's
  // mutations edit the token budget's protection and the token overage; the line
  // overage they also pinned is gone with the line ceiling.
  m( 'C9', 'the budget demotes a mandatory-only module', KEY, 'C9, R7', SM,
    "    else if (mandatorySet.has(id)) protectedRule[id] = 'mandatory';",
    "    else if (mandatorySet.has(id) && moduleMap[id]?.always_load) protectedRule[id] = 'mandatory';" ),
  m( 'C9', 'protected bytes derived from line_count_estimate', KEY, 'C9, R7', SM,
    "      assembledBytes[id] = Buffer.byteLength(content, 'utf8');", '      assembledBytes[id] = (module.line_count_estimate || 0) * 40;' ),
  m( 'C9', 'the token overage is not reported', KEY, 'C9, R7', SM, '    over_allowance: overAllowance,', '    over_allowance: false,' ),
  m( 'C9', 'the overage is computed against the whole ceiling, not the allowance', KEY, 'C9, R7', SM,
    '  const allowance = Math.max(0, tokenCap.cap - fixedTokens);\n  const overAllowance', '  const allowance = tokenCap.cap;\n  const overAllowance' ),
  m( 'R12', 'C-E ignores mandatory: true', KEY, 'R6, R12: C-E and the always-load census', MC,
    '    if (!r.always_load && !r.mandatory) continue;', '    if (!r.always_load) continue;' ),
  m( 'R6', 'the census ignores mandatory: true', KEY, 'R6, R12: C-E and the always-load census', AL,
    '  const registered = sorted( ( merged.modules || [] ).filter( ( m ) => m && ( m.always_load || m.mandatory === true ) ).map( ( m ) => String( m.id ) ) );',
    '  const registered = sorted( ( merged.modules || [] ).filter( ( m ) => m && m.always_load ).map( ( m ) => String( m.id ) ) );' ),
  m( 'C4', 'a default-budget run claims to describe production', GATE_TEST, 'R3, C4', GATE, '    describes_production: production,', '    describes_production: true,' ),
  m( 'C5', 'a manifest run does not record the budget values it read', GATE_TEST, 'taking the protection away goes red', GATE,
    "  const values = budgetObj && typeof budgetObj === 'object' ? { ...budgetObj } : {};", '  const values = {};' ),
  m( 'C13', 'the gate judges only what is protected after the change', GATE_TEST, 'taking the protection away goes red', GATE,
    '  const protectedList = [ ...new Set( [ ...pb.keys(), ...pa.keys() ] ) ]', '  const protectedList = [ ...pa.keys() ]' ),
  m( 'C2', 'a key named only in a comment counts as read', LC_TEST, 'R1, C2', LC,
    '    const code = hits.filter( ( h ) => ! h.comment_only );', '    const code = hits;' ),
  // CHANGED (13.59.0): the ceiling is max_compiled_tokens; an absent one is still named.
  m( 'C3', 'an absent budget input is filled silently', LC_TEST, 'R2, C3', LC,
    "    absent_inputs: inFile ? [] : [ 'max_compiled_tokens' ],\n    depends_on_defaults: inFile ? [] : [ 'max_compiled_tokens' ],",
    '    absent_inputs: [],\n    depends_on_defaults: [],' ),
  m( 'C16', 'fragments are not counted', LC_TEST, 'R15, C16', LC,
    '  for ( const f of fragments ) out[ `references/manifest/${ f.file }` ] = count( f.modules );\n', '' ),
  m( 'C12', 'the after rule ignores mandatory: true', LC_TEST, 'R12, C12', LC,
    "    if ( ! ( m.always_load || ( rule === 'always_load_or_mandatory' && m.mandatory === true ) ) ) continue;", '    if ( ! m.always_load ) continue;' ),
];

process.exitCode = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: KEY, scratchPrefix: 'wo-2026-12-12-06-conn-', only: process.argv[ 2 ] || null } );
