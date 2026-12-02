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

const HOIST = '  const budgetSurvivors = [...survivingIds];\n\n'
  + '  // v13.51.0 (WORK-ORDER-2026-12-02-04 D1): declared here, before the access\n'
  + '  // filter below reads it. It was declared after the filter, so every standard\n'
  + '  // and restricted compile threw "Cannot access \'moduleMap\' before\n'
  + '  // initialization"; full compiles skip the filter and never read it there.\n'
  + '  // Same declaration and loop, moved; no selection logic changed.\n'
  + '  const moduleMap = {};\n'
  + '  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;\n';
const LATER = '  // Concatenate modules in order (moduleMap is declared above the access filter, v13.51.0 D1)\n';
const UNHOIST = [
  { file: SM, find: HOIST, replace: '  const budgetSurvivors = [...survivingIds];\n' },
  { file: SM, find: LATER, replace: '  const moduleMap = {};\n  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;\n' },
];

const MUTATIONS = [
  { claim: 'D1', name: 'the declaration goes back below the filter (restricted)', pattern: 'criterion 1', edits: UNHOIST },
  { claim: 'D1', name: 'the declaration goes back below the filter (standard)', pattern: 'criterion 2', edits: UNHOIST },
  { claim: 'D1', name: 'a full compile\'s text changes', pattern: 'criterion 3',
    edits: [ { file: SM, find: "    ? [core, '\\n\\n' + personalityContent]", replace: "    ? [core, '\\n' + personalityContent]" } ] },
  { claim: 'D1', name: 'a full compile\'s selection changes', pattern: 'criterion 3',
    edits: [ { file: SM, find: '  const layer2 = layer2TagWeb(manifest, candidateMap);\n  for (const [id, score] of Object.entries(layer2)) {\n    candidateMap[id] = Math.max(candidateMap[id] || 0, score);\n  }',
      replace: '  const layer2 = layer2TagWeb(manifest, candidateMap);\n  void layer2;' } ] },
  { claim: 'D2', name: 'demotion_order is assigned again', pattern: 'criterion 4',
    edits: [ { file: SM, find: '  const tier1     = candidates.filter(', replace: '  const demotionOrder = budget.demotion_order || [];\n  const tier1     = candidates.filter(' } ] },
  { claim: 'D2', name: 'the comment describing a sort comes back', pattern: 'criterion 5',
    edits: [ { file: SM, find: '  let currentTotal = 0;\n  for (const id of surviving) {', replace: '  // Sort demotion candidates: put lower-scored ones first\n  let currentTotal = 0;\n  for (const id of surviving) {' } ] },
  { claim: 'F1', name: 'the delta reads MANIFEST.json alone again', pattern: 'criterion 8',
    edits: [ { file: SM, find: '  const manifest  = loadMergedManifest(paths, readJsonFile).manifest;', replace: '  const manifest  = readJsonFile(paths.manifestFile, { modules: [] });' } ] },
  { claim: 'F1', name: 'the skip is silent again', pattern: 'criterion 9',
    edits: [ { file: SM, find: "      log('warn', `skill_recompile: selected module ${id} has no registered module file in the merged manifest; not loaded`);\n", replace: '' } ] },
  { claim: 'F2', name: 'the destructuring of { score } from a number comes back', pattern: 'criterion 10',
    edits: [ { file: SM, find: '  for (const [modId, score] of Object.entries(candidates)) {\n    const module = moduleMap[modId];\n    if (!module) continue;\n\n    // Find tags', replace: '  for (const [modId, { score }] of Object.entries(candidates)) {\n    const module = moduleMap[modId];\n    if (!module) continue;\n\n    // Find tags' } ] },
];

process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: TEST, scratchPrefix: 'cn-120204-mut-', only: process.argv[ 2 ] || null } ) );
