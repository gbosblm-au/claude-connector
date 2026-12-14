#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-14-04-mutations.mjs   (claude-connector v13.65.0)
 *
 * WORK-ORDER-2026-12-14-04 R1 and C1: a scope-check hit is an invalidation
 * naming the modules that prompted it, with no module text, no loaded list,
 * and no module text in the route's error answer either.
 *
 * Each mutation breaks the shipped code on a scratch copy; its probe must go
 * red there and be green on the unmutated tree (scripts/mutation-verifier.mjs).
 *
 *   node scripts/verify-wo-2026-12-14-04-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-14-04.test.js';
const SM = 'src/tools/skill-modular.js';
const SRV = 'src/server-http.js';

const m = ( claim, name, pattern, file, find, replace ) => ( { claim, name, test: T, pattern, edits: [ { file, find, replace } ] } );
const HIT = '  return { invalidate: true, triggered_by: triggeredBy, trigger_matches: triggerMatches, checked_at: checkedAt };';

const MUTATIONS = [
  m( 'C1', 'a module\'s text rides in trigger_matches', 'no field of the answer holds any module file', SM,
    '    triggerMatches[id] = { score: Math.round(score * 100) / 100, triggers: terms.slice(0, 5) };',
    '    triggerMatches[id] = { score: Math.round(score * 100) / 100, triggers: terms.slice(0, 5), text: cachedReadFile(file) };' ),
  m( 'C1', 'the answer carries delta_content again', 'exactly invalidate, triggered_by, trigger_matches and checked_at', SM, HIT,
    '  return { invalidate: true, triggered_by: triggeredBy, trigger_matches: triggerMatches, checked_at: checkedAt, delta_content: triggeredBy.map((id) => cachedReadFile(resolveModulePath(id, { paths, manifest }).resolved_path_absolute)).join(\'\\n\') };' ),
  m( 'C1', 'the answer carries a loaded list again', 'exactly invalidate, triggered_by, trigger_matches and checked_at', SM, HIT,
    '  return { invalidate: true, triggered_by: triggeredBy, trigger_matches: triggerMatches, checked_at: checkedAt, modules_loaded: [...loaded, ...triggeredBy] };' ),
  m( 'R1', 'no hit still asks for an invalidation', 'no hit is invalidate false', SM,
    '  const none = { invalidate: false, triggered_by: [], checked_at: checkedAt };',
    '  const none = { invalidate: true, triggered_by: [], checked_at: checkedAt };' ),
  m( 'C1', 'the error answer carries delta_content again', 'neither the answer nor the error answer', SRV,
    '      error: err.message, invalidate: false, triggered_by: [], checked_at: new Date().toISOString(),',
    '      error: err.message, invalidate: false, triggered_by: [], delta_content: null, checked_at: new Date().toISOString(),' ),
];

const only = process.argv[ 2 ] || null;
process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-14-04-', only } ) );
