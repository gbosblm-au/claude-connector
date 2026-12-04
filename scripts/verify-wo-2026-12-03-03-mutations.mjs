#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-03-03-mutations.mjs   (claude-connector v13.53.0; WORK-ORDER-2026-12-03-03 E1.3 to E1.5)
 *
 * The connector half of the search report: each mutation breaks the
 * forwarding in src/tools-memory/wp-memory.js on a scratch copy; its probe in
 * src/tests/memory-search-report-forwarding.test.js must go red there and be
 * green on the unmutated tree (scripts/mutation-verifier.mjs).
 *
 *   node scripts/verify-wo-2026-12-03-03-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const TEST = 'src/tests/memory-search-report-forwarding.test.js';
const WP = 'src/tools-memory/wp-memory.js';

const MUTATIONS = [
  { claim: 'E1.3', name: 'the headline is not forwarded', pattern: 'E1.3, E1.4, E1.5',
    edits: [ { file: WP, find: '  if (result.headline !== undefined) out.headline = result.headline;\n', replace: '' } ] },
  { claim: 'E1.5', name: 'the population is not forwarded', pattern: 'E1.3, E1.4, E1.5',
    edits: [ { file: WP, find: "for (const field of ['total', 'population', 'population_exact',", replace: "for (const field of ['total'," } ] },
  { claim: 'E1.4', name: 'the excluded terms are not forwarded', pattern: 'E1.3, E1.4, E1.5',
    edits: [ { file: WP, find: "'tokens_missed', 'excluded_terms', 'scanned']", replace: "'tokens_missed', 'scanned']" } ] },
  { claim: 'E1.3', name: 'an absent field is invented as null', pattern: 'never invented',
    edits: [ { file: WP, find: '    if (result[field] !== undefined) out[field] = result[field];', replace: '    out[field] = result[field] ?? null;' } ] },
];

process.exitCode = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: TEST, scratchPrefix: 'wo-2026-12-03-03-conn-', only: process.argv[ 2 ] || null } );
