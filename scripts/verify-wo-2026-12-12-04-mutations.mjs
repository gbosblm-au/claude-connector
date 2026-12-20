#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-12-04-mutations.mjs   (claude-connector v13.54.0; WORK-ORDER-2026-12-12-04 R10 to R12)
 *
 * The connector half of the order: profile_write_person decides its store
 * before the write and never falls back to the volume after a Postgres
 * failure (R12), says why Postgres was skipped when it was (R11), and passes
 * the gateway's outcome and refusal through as they came (R10, R14). Each
 * mutation breaks src/tools/profiles.js on a scratch copy; its probe in
 * src/tests/profiles-postgres.test.js must go red there and be green on the
 * unmutated tree (scripts/mutation-verifier.mjs).
 *
 *   node scripts/verify-wo-2026-12-12-04-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const TEST = 'src/tests/profiles-postgres.test.js';
const PR = 'src/tools/profiles.js';

/** The pre-13.54.0 behaviour: a failed Postgres write falls through to the volume write. */
const FALLBACK = { file: PR,
  find: "      log('warn', `profile_write_person: Postgres write failed (${postgres.outcome}); nothing written to PROFILES.md: ${err.message}`);\n      return mcpText({",
  replace: "      log('warn', `profile_write_person: Postgres write failed (${postgres.outcome}); nothing written to PROFILES.md: ${err.message}`);\n      if (true) {} else return mcpText({" };

const MUTATIONS = [
  { claim: 'R12', name: 'a failed Postgres write falls back to the volume (unreachable)', pattern: 'writes nothing and says so when Postgres is unreachable', edits: [ FALLBACK ] },
  { claim: 'R12', name: 'a failed Postgres write falls back to the volume (refused)', pattern: 'reports a gateway refusal as it came', edits: [ FALLBACK ] },
  // CHANGED (13.73.0, WORK-ORDER-2026-12-20-01): the anchor follows the code; what is mutated is the same.
  { claim: 'R14', name: 'the refused sections are not passed through', pattern: 'reports a gateway refusal as it came',
    edits: [ { file: PR, find: "      for (const k of ['missing_sections', 'extra_sections', 'protected_sections', 'duplicate_sections']) if (body && Array.isArray(body[k])) postgres[k] = body[k];\n", replace: '' } ] },
  { claim: 'R10', name: 'the refusal code is replaced by a generic error', pattern: 'reports a gateway refusal as it came',
    edits: [ { file: PR, find: "        outcome: (body && (body.outcome || body.error)) || (err.status ? 'error' : 'unreachable'),", replace: "        outcome: err.status ? 'error' : 'unreachable'," } ] },
  // CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 Part E): a skipped Postgres write is
  // NOT WRITTEN anywhere (nothing reads PROFILES.md). R11's claim stands on the new
  // answer: it says why Postgres was skipped, and now also that nothing was written.
  { claim: 'R11', name: 'a skipped Postgres write does not say why', pattern: 'names why Postgres was skipped',
    edits: [ { file: PR, find: "    postgres = { attempted: false, skipped_reason: !gatewayConfigured() ? 'gateway_not_configured' : `identity_unresolved: no ${missing} for this call` };", replace: '    postgres = { attempted: false };' } ] },
  { claim: 'R11', name: 'the refusal carries no note', pattern: 'names why Postgres was skipped',
    edits: [ { file: PR, find: "      note: `NOT WRITTEN. Postgres was skipped (${postgres.skipped_reason}). The profile is the gateway's Postgres row, and PROFILES.md `", replace: "      note: `Skipped. `" } ] },
  { claim: 'R11', name: 'a skipped write goes to the volume', pattern: 'names why Postgres was skipped',
    edits: [ { file: PR, find: "    log('warn', `profile_write_person: Postgres skipped (${postgres.skipped_reason}); nothing written.`);", replace: "    writeFileSync(filePath, profileContent, 'utf8');" } ] },
  { claim: 'R10', name: 'the gateway outcome is not forwarded on success', pattern: 'forwards the gateway outcome on a Postgres no-op',
    edits: [ { file: PR, find: '        outcome: res.outcome || null, discarded: Array.isArray(res.discarded) ? res.discarded : [],', replace: '        discarded: Array.isArray(res.discarded) ? res.discarded : [],' } ] },
];

process.exitCode = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: TEST, scratchPrefix: 'wo-2026-12-12-04-conn-', only: process.argv[ 2 ] || null } );
