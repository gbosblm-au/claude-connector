#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-02-04-mutations.mjs   (claude-connector v13.51.0, WORK-ORDER-2026-12-02-04)
 *
 * Every pin in src/tests/wo-2026-12-02-04.test.js shown able to fail, through
 * the shared verifier (scripts/mutation-verifier.mjs): the control must pass,
 * each mutation (text found exactly once, on a scratch copy) must turn its
 * probe red. Each mutation restores one defect, or changes what a full
 * compile produces, at the granularity of the thing protected.
 *
 *   node scripts/verify-wo-2026-12-02-04-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const TEST = 'src/tests/wo-2026-12-02-04.test.js';
const SM = 'src/tools/skill-modular.js';

// CHANGED (13.59.0, WORK-ORDER-2026-12-13-03): the declaration now sits before the
// budget, which charges from it, so the unhoist moves it from there to below the
// access filter (the comment that marked the old spot went with the move).
const HOIST = '  // v13.51.0 (WORK-ORDER-2026-12-02-04 D1): declared before the access filter\n'
  + '  // reads it. v13.59.0: also before the budget, which charges from it.\n'
  + '  const moduleMap = {};\n'
  + '  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;\n';
const LATER = '  // Separate meta-self-check (always last)\n';
const UNHOIST = [
  { file: SM, find: HOIST, replace: '' },
  { file: SM, find: LATER, replace: '  const moduleMap = {};\n  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;\n  // Separate meta-self-check (always last)\n' },
];

const MUTATIONS = [
  { claim: 'D1', name: 'the declaration goes back below the filter (restricted)', pattern: 'criterion 1', edits: UNHOIST },
  { claim: 'D1', name: 'the declaration goes back below the filter (standard)', pattern: 'criterion 2', edits: UNHOIST },
  // CHANGED (13.69.0, WORK-ORDER-2026-12-15-01 R3, P7): the personality join
  // this mutated is gone (the compile no longer reads PERSONALITY.md), so it
  // had nothing left to change. Re-targeted to the module join, which every
  // criterion-3 query's text carries.
  { claim: 'D1', name: 'a full compile\'s text changes', pattern: 'criterion 3',
    edits: [ { file: SM, find: "      parts.push('\\n\\n' + content);", replace: "      parts.push('\\n' + content);" } ] },
  // CHANGED (13.60.0, WORK-ORDER-2026-12-14-01 R1): until 13.59.0 this mutation
  // deleted the tag-web merge, which changed the selection. 13.60.0 removes that
  // merge by design (tag web never creates a candidate), so the mutation that
  // now changes a full compile's selection is the reverse: tag-web arrivals are
  // merged back in at the gate.
  { claim: 'D1', name: 'a full compile\'s selection changes', pattern: 'criterion 3',
    edits: [ { file: SM, find: '  for (const id of gate.raised) candidateMap[id] = gate.scores[id];',
      replace: '  for (const [id, s] of Object.entries(layer2)) candidateMap[id] = Math.max(candidateMap[id] || 0, s);' } ] },
  { claim: 'D2', name: 'demotion_order is assigned again', pattern: 'criterion 4',
    edits: [ { file: SM, find: "  const tier1 = candidates.filter((id) => protectedRule[id] && protectedRule[id] !== 'person_prior');",
      replace: "  const demotionOrder = (moduleMap.budget || {}).demotion_order || [];\n  const tier1 = candidates.filter((id) => protectedRule[id] && protectedRule[id] !== 'person_prior');" } ] },
  { claim: 'D2', name: 'the comment describing a sort comes back', pattern: 'criterion 5',
    edits: [ { file: SM, find: '  const keep = new Set();\n  const demoted = [];', replace: '  // Sort demotion candidates: put lower-scored ones first\n  const keep = new Set();\n  const demoted = [];' } ] },
  { claim: 'F1', name: 'the delta reads MANIFEST.json alone again', pattern: 'criterion 8',
    edits: [ { file: SM, find: '  const manifest  = loadMergedManifest(paths, readJsonFile).manifest;', replace: '  const manifest  = readJsonFile(paths.manifestFile, { modules: [] });' } ] },
  // CHANGED 13.67.0 (WO-2026-12-14-05 Amendment 1): an id the compile could not load is no longer in
  // modules_loaded, so it never reaches the delta loop's warning; the recompile names it from
  // selected_without_file instead. "Silent again" removes both warnings.
  { claim: 'F1', name: 'the skip is silent again', pattern: 'criterion 9',
    edits: [ { file: SM, find: "      log('warn', `skill_recompile: selected module ${id} has no registered module file in the merged manifest; not loaded`);\n", replace: '' },
      { file: SM, find: "    log('warn', `skill_recompile: selected module ${missing.id} has no registered module file in the merged manifest; not loaded (${missing.reason})`);", replace: '    void missing;' } ] },
  { claim: 'F2', name: 'the destructuring of { score } from a number comes back', pattern: 'criterion 10',
    edits: [ { file: SM, find: '  for (const [modId, score] of Object.entries(candidates)) {\n    const module = moduleMap[modId];\n    if (!module) continue;\n\n    // Find tags', replace: '  for (const [modId, { score }] of Object.entries(candidates)) {\n    const module = moduleMap[modId];\n    if (!module) continue;\n\n    // Find tags' } ] },
];

process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: TEST, scratchPrefix: 'cn-120204-mut-', only: process.argv[ 2 ] || null } ) );
