#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-20-01-mutations.mjs   (claude-connector v13.73.0)
 *
 * The named mutations of WORK-ORDER-2026-12-20-01, connector half: the writer's
 * name (C3), the repair mode and the gateway's own words in a refusal (C5).
 * Run through scripts/mutation-verifier.mjs: each claim's probe passes on this
 * tree, the mutation is applied to a scratch copy, and the same probe must then
 * fail.
 *
 *   node scripts/verify-wo-2026-12-20-01-mutations.mjs [CLAIM]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-20-01.test.js';
const CLIENT = 'src/tools/ti-tools-client.js';
const PERSON = 'src/tools/profiles.js';
const SKILL = 'src/tools/skill-modular.js';
const m = ( claim, name, pattern, file, find, replace ) => ( { claim, name, test: T, pattern, edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  m( 'C3', 'the writer is not sent', 'each tool names itself', CLIENT, '  if (writer) body.writer = writer;\n', '' ),
  m( 'C3', 'profile_write_person does not name itself', 'each tool names itself', PERSON, "        writer: 'connector:profile_write_person',\n", '' ),
  m( 'C3', 'personality_write does not name itself', 'each tool names itself', SKILL, ", writer: 'connector:personality_write',", ',' ),
  m( 'C5', 'the mode is refused before it is sent', 'remove_duplicate needs only a reason', SKILL, "'calibration', 'remove_duplicate']);", "'calibration']);" ),
  m( 'C5', 'text is sent with a repair', 'remove_duplicate needs only a reason', SKILL, "content: mode === 'remove_duplicate' ? undefined : content,", 'content,' ),
  m( 'C5', 'what was removed is not handed back', 'remove_duplicate needs only a reason', SKILL, 'Array.isArray(res.removed_copies) && res.removed_copies.length', 'false' ),
  m( 'C5', 'nothing to remove reads as text already there', 'remove_duplicate needs only a reason', SKILL, "res.outcome === 'no_change_no_duplicate'", 'false' ),
  m( 'C5', 'personality_write drops the places', 'personality_write hands on', SKILL, "'protected_sections', 'duplicate_sections'])", "'protected_sections'])" ),
  m( 'C5', 'personality_write drops the next step', 'personality_write hands on', SKILL, ' out.next_step = body.next_step;', ' {}' ),
  m( 'C5', 'profile_write_person drops the next step', 'says why the gateway refused', PERSON, ' postgres.next_step = body.next_step;', ' {}' ),
  m( 'C5', 'a refusal is called an outage', 'says why the gateway refused', PERSON, '/^refused_/.test(String(postgres.outcome))', 'false' ),
  m( 'C5', 'an outage is called a refusal', 'an outage is still an outage', PERSON, '/^refused_/.test(String(postgres.outcome))', 'true' ),
];

const only = process.argv[ 2 ] || null;
const code = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-20-01-', only } );
console.log( `${ MUTATIONS.length } named mutations (WORK-ORDER-2026-12-20-01, connector v13.73.0).` );
process.exit( code );
