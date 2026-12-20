#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-12-05-mutations.mjs   (claude-connector v13.55.0; WORK-ORDER-2026-12-12-05 R4, R9 to R13)
 *
 * The connector half of the repair order: profile_write_person composes the
 * whole stored row with base_revision and writes nothing from a failed or
 * empty read; profile_read carries the visible count; the mandatory-load gate
 * catches an eviction. Each mutation breaks the shipped code on a scratch
 * copy; its probe must go red there and be green on the unmutated tree
 * (scripts/mutation-verifier.mjs).
 *
 *   node scripts/verify-wo-2026-12-12-05-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const TEST = 'src/tests/profiles-postgres.test.js';
const GATE_TEST = 'src/tests/mandatory-load-gate.test.js';
const PR = 'src/tools/profiles.js';
const CL = 'src/tools/ti-tools-client.js';
const GATE = 'scripts/mandatory-load-gate.mjs';

const MUTATIONS = [
  { claim: 'R9', name: 'the replace carries only the person\'s section', pattern: 'the replace carries the whole row',
    edits: [ { file: PR, find: "    out = [...before, ...block.split('\\n'), ...(after.length ? ['', ...after] : [])].join('\\n').trimEnd();", replace: '    out = block;' } ] },
  // CHANGED (13.73.0, WORK-ORDER-2026-12-20-01): the anchor follows the code; what is mutated is the same.
  { claim: 'R10', name: 'the replace is sent without base_revision', pattern: 'the replace carries the whole row',
    edits: [ { file: PR, find: "        source: 'ai_auto',\n        baseRevision,\n", replace: "        source: 'ai_auto',\n" } ] },
  { claim: 'R10', name: 'the client drops base_revision', pattern: 'first write carries base_revision 0',
    edits: [ { file: CL, find: '  if (baseRevision !== undefined && baseRevision !== null) body.base_revision = baseRevision;\n', replace: '' } ] },
  { claim: 'R11', name: 'a failed read falls through to a replace', pattern: 'a failed read produces no replace',
    edits: [ { file: PR, find: "      log('warn', `profile_write_person: profile read failed; no replace composed: ${err.message}`);\n      return mcpText({",
      replace: "      log('warn', `profile_write_person: profile read failed; no replace composed: ${err.message}`);\n      read = { existing: false };\n      if (false) return mcpText({" } ] },
  { claim: 'R11', name: 'an existing row read back empty is composed into a replace', pattern: 'an existing row read back empty produces no replace',
    edits: [ { file: PR, find: "    if (read.existing && !(typeof read.content === 'string' && read.content.trim())) {", replace: '    if (false) {' } ] },
  { claim: 'R12', name: 'the answer does not name the sections carried', pattern: 'the replace carries the whole row',
    edits: [ { file: PR, find: '      sections_carried: composed.sections_carried,\n', replace: '' } ] },
  { claim: 'R9', name: 'a payload with two level-2 headings is substituted', pattern: 'a person not yet in the row is appended',
    edits: [ { file: PR, find: '  if (blockHeads.length !== 1) {', replace: '  if (blockHeads.length < 1) {' } ] },
  { claim: 'R10', name: 'a stale-base refusal loses the current revision', pattern: 'a stale base is reported with both revisions',
    edits: [ { file: PR, find: "      for (const k of ['current_revision']) if (body && body[k] !== undefined) postgres[k] = body[k];\n", replace: '' } ] },
  { claim: 'R13', name: 'profile_read does not carry the count', pattern: 'profile_read carries the visible count',
    // CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 Part E): profile_read builds its answer from Postgres alone; the count is taken here.
    edits: [ { file: PR, find: "  const freshnessLine = typeof remote.freshness_line === 'string' && remote.freshness_line\n", replace: "  const freshnessLine = false\n" } ] },
  { claim: 'R13', name: 'the client drops the 404 body (and with it the count)', pattern: 'profile_read carries the visible count',
    edits: [ { file: CL, find: '  if (status === 404) return { ...(json || {}), existing: false };', replace: '  if (status === 404) return { existing: false };' } ] },
  // CHANGED (13.56.0, WORK-ORDER-2026-12-12-06 R4, R11): the eviction probe was rewritten around the negative control.
  { claim: 'R4', name: 'the gate does not count an eviction', test: GATE_TEST, pattern: 'taking the protection away goes red',
    edits: [ { file: GATE, find: '    for ( const r of perModule[ id ] ) if ( r.before && ! r.after ) evicted.push( { id, query: r.query } );', replace: '' } ] },
];

process.exitCode = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: TEST, scratchPrefix: 'wo-2026-12-12-05-conn-', only: process.argv[ 2 ] || null } );
