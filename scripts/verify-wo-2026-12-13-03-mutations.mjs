#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-13-03-mutations.mjs   (claude-connector v13.59.0; WORK-ORDER-2026-12-13-03 with Amendments 1 and 2)
 *
 * The token ceiling is the only ceiling and demotes the least relevant first
 * (own score, then total); the demotions, the occupancy and the summary say
 * what happened in data; each candidate carries the Part F4 record and the
 * seed is reported as read; a learned-linkage fire is written; Layer 0 reads
 * module frequency from the gateway, names its state on one line, and no
 * code reads PROFILES.md as a source; memory goes to the gateway's Postgres
 * table and WordPress is retired; the census and the budget script read
 * before they write and write only what they say. Each mutation breaks the
 * shipped code on a scratch copy; its probe must go red there and be green on
 * the unmutated tree (scripts/mutation-verifier.mjs). Patterns are substrings
 * of test names with no regular-expression characters.
 *
 *   node scripts/verify-wo-2026-12-13-03-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-13-03.test.js';
const TM = 'src/tests/wo-2026-12-13-03-memory.test.js';
const SM = 'src/tools/skill-modular.js';
const OCC = 'src/tools/skill-occupancy.js';
const WPM = 'src/tools-memory/wp-memory.js';
const MEM = 'src/tools-memory/index.js';
const SRV = 'src/server-http.js';
const CEN = 'scripts/wordpress-memory-census.mjs';
const BUD = 'scripts/wo-2026-12-13-03-budget-update.mjs';

const m = ( claim, name, test, pattern, file, find, replace ) => ( { claim, name, test, pattern, edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  // Parts C and D: one ceiling, tokens (R2, R5, R7, R8, R9, R11)
  m( 'C2', 'a line key binds the compile again', T, 'a one-line line budget demotes nothing', SM,
    '    earned, total: candidateMap, cap: tokenCap.cap, fixed: fixedTokens,',
    '    earned, total: candidateMap, cap: (manifest.budget && manifest.budget.max_compiled_lines) ? fixedTokens : tokenCap.cap, fixed: fixedTokens,' ),
  // CHANGED (13.60.0, WORK-ORDER-2026-12-14-01 R1): the tag-web neighbour that
  // probe ranked never reaches the ceiling now, so the probe is the pure
  // rankForAdmission check in wo-2026-12-02-04 criterion 5.
  m( 'R6', 'demotion is ranked by total score first', 'src/tests/wo-2026-12-02-04.test.js', 'criterion 5', SM,
    '  return [...ids].sort((a, b) => ((earned[b] || 0) - (earned[a] || 0))\n    || ((total[b] || 0) - (total[a] || 0))',
    '  return [...ids].sort((a, b) => ((total[b] || 0) - (total[a] || 0))\n    || ((earned[b] || 0) - (earned[a] || 0))' ),
  m( 'R6', 'demotion walks candidate order again', T, 'a later, stronger lexical match survives', SM,
    '  for (const id of rankForAdmission(rest, earned, total)) {', '  for (const id of rest) {' ),
  m( 'R36', 'the per-module demotion line loses its data', T, 'each demotion is one log line with its data', SM,
    "      log('info', `skill-modular: demoted ${id} ${JSON.stringify(d)}`);", "      log('info', `skill-modular: demoted ${id} (budget enforcement)`);" ),
  m( 'R35', 'the ids go back on the aggregate line', T, 'each demotion is one log line with its data', OCC,
    '    markers.push( demotionMarker( { count: demoted.length,', '    markers.push( demoted.join( \', \' ) + demotionMarker( { count: demoted.length,' ),
  m( 'R8', 'the occupancy line drops the estimator', T, 'the occupancy line names the estimator, its ratio and both bases', OCC,
    "charged as ceil(chars × 0.3), DeepSeek's published 0.3 tokens per character; ", 'est. tokens; ' ),
  m( 'R10', 'the ceiling is charged on chars over 4', T, 'the default ceiling is 700,000 with its arithmetic', OCC,
    '  return Number.isFinite( c ) && c > 0 ? Math.ceil( c * TOKENS_PER_CHAR ) : 0;', '  return Number.isFinite( c ) && c > 0 ? Math.ceil( c / 4 ) : 0;' ),
  m( 'C5', 'the default ceiling stays 40,000', T, 'the default ceiling is 700,000 with its arithmetic', OCC,
    'export const COMPILE_TOKEN_CAP_DEFAULT = 700000;', 'export const COMPILE_TOKEN_CAP_DEFAULT = 40000;' ),
  m( 'R5', 'core_reserve_lines is read again', T, 'no admission path reads core_reserve_lines', SM,
    '  const tokenCap = compileTokenCap(manifest);\n', '  const tokenCap = compileTokenCap(manifest);\n  const coreReserve = (manifest.budget || {}).core_reserve_lines;\n' ),

  // Amendment 2 F4, R25, R31, R37, R38 (C13, C17 to C20)
  // CHANGED (13.60.0, WORK-ORDER-2026-12-14-01 R1): the only module with an
  // inherited 5 in that probe is now dropped before the ceiling, so the probe is
  // a module admitted by co_load whose total tag web raised to 5.
  m( 'C19', 'inherited score confers protection', 'src/tests/wo-2026-12-14-01.test.js', 'reached by tag web AND by co_load or requires', SM,
    "    else if (highConfidenceSet.has(id)) protectedRule[id] = 'high_confidence';",
    "    else if (highConfidenceSet.has(id) || (total[id] || 0) >= DISPATCH_CONSTANTS.high_confidence) protectedRule[id] = 'high_confidence';" ),
  m( 'C19', 'tag-web sources are not recorded', T, 'every candidate carries the seven fields', SM,
    '          if (sources) recordSource(sources, otherModule.id, modId, contribution, { tag });\n', '' ),
  m( 'C19', 'co_load reachability is not computed', T, 'every candidate carries the seven fields', SM,
    '    for (const t of [...(adj.co_load || []), ...(adj.weak_co_load || [])]) if (t !== id) reachable.add(t);',
    '    for (const t of [...(adj.weak_co_load || [])]) if (t !== id) reachable.add(t);' ),
  m( 'C20', 'the seed is reported, not read', T, 'the seed is reported as read', SM,
    '      constants_as_read:      { ...DISPATCH_CONSTANTS },', '      constants_as_read:      { ...DISPATCH_CONSTANTS, guaranteed_seed: 8 },' ),
  m( 'C13', 'the scored text leaves out the hint', T, 'the scored text is the query and the hint', SM,
    "  const text = `${query || ''} ${contextHint || ''}`;", "  const text = `${query || ''}`;" ),
  m( 'C18', 'the summary line is not logged', T, 'one admitted line and one summary line per compile', SM,
    // CHANGED (13.60.0, WORK-ORDER-2026-12-14-01 R6): the protected line now follows it.
    "    log('info', report.summary);\n    log('info', report.protected);\n\n    // v13.59.0 (R30): each learned-linkage fire is written.", "    log('info', report.protected);\n\n    // v13.59.0 (R30): each learned-linkage fire is written." ),
  m( 'R31', 'the conditions line does not say what it tested', T, 'the conditions line names what it tested', SM,
    // CHANGED (13.60.0, WORK-ORDER-2026-12-14-01 R4): the line now carries the evidence.
    "  log('info', `skill-modular: conditions detected: ${conditionEvidenceText(conditionEvidence)} (tested against the query, ${String(query || '').length} characters: `",
    "  log('info', `skill-modular: conditions detected: ${conditionEvidenceText(conditionEvidence)} (`" ),
  m( 'R38', 'unread DISPATCH_RULES keys are not named', T, 'the conditions line names what it tested', SM,
    '  const dispatchRulesUnread = Object.keys(dispatchRules).filter((k) => !DISPATCH_RULES_READ_KEYS.includes(k)).sort();',
    '  const dispatchRulesUnread = [];' ),

  // R30 (C16)
  m( 'R30', 'a fire is not counted', T, 'a fire increments fire_count', SM,
    '      r.fire_count = (Number(r.fire_count) || 0) + 1;\n', '' ),
  m( 'R30', 'a write failure is thrown', T, 'a write failure is reported, never thrown', SM,
    "    log('warn', `skill-modular: learned linkage fire(s) not recorded: ${err.message}`);\n    return { written: 0, ids: [], error: err.message };",
    '    throw err;' ),

  // Part E (C8 to C12)
  m( 'C11', 'an empty read is reported as below the minimum', T, 'an empty read is', SM,
    '  if (list.length === 0) return { ...base, state: PERSON_PRIOR_STATES.NO_ACTIVATIONS };',
    '  if (list.length === 0) return { ...base, state: PERSON_PRIOR_STATES.BELOW_MIN_SESSIONS };' ),
  m( 'C10', 'the second Layer 0 line comes back', T, 'a compile writes one Layer 0 line', SM,
    "    log('info', `skill_compile: session ${sessionId}: ${result.specialist_count} specialists, ${result.line_count} lines.`);",
    "    log('info', `skill_compile: session ${sessionId}: ${result.specialist_count} specialists, ${result.line_count} lines. Person prior: inactive (no frequency data or below min_sessions).`);" ),
  m( 'C9', 'the compile does not carry the identity to Layer 0', T, 'with tenant and user the compile reads module frequency', SM,
    "  return resolvePersonPrior({ priorEnvEnabled, priorConfig: dispatchRulesRaw.person_prior_config || {}, identity: resolveSessionIdentity(context, args) });",
    "  return resolvePersonPrior({ priorEnvEnabled, priorConfig: dispatchRulesRaw.person_prior_config || {}, identity: null });" ),
  m( 'C8', 'the compile names PROFILES.md again', T, 'a derived census of PROFILES', SM,
    '  const tokenCap = compileTokenCap(manifest);\n', "  const tokenCap = compileTokenCap(manifest);\n  const legacyProfiles = paths.avaDir + 'PROFILES.md';\n" ),

  // Amendment 1 (C-M1 to C-M5)
  m( 'C-M4', 'the WordPress URL routes memory again', TM, 'an owner connector writes through the gateway', WPM,
    "  const gatewayUrl = (env.TS_TENANT_GATEWAY_URL || '').replace(/\\/$/, '');",
    "  const gatewayUrl = (env.AVA_MEMORY_WP_URL || env.TS_TENANT_GATEWAY_URL || '').replace(/\\/$/, '');" ),
  m( 'C-M3', 'the WordPress store is not labelled deprecated', TM, 'the boot lines name the store', MEM,
    "  if (String(env.AVA_MEMORY_WP_URL || '').trim()) {", '  if (false) {' ),
  // CHANGED (13.62.0, WORK-ORDER-2026-12-14-02 A-R5): the boot no longer reads
  // rows and fold versions, because it has no account to read them under; it
  // reports a reachability probe and what that probe did not verify. The
  // mutation that dropped the fold versions has nothing left to drop, so this
  // one drops the statement of what was not verified.
  m( 'C-M3', 'the reachability line stops saying what it did not verify', TM, 'the boot lines name the store', MEM,
    "  return `${head}: ${result}. Not verified: ${probe.not_verified.join('; ')}.`;", '  return `${head}: ${result}.`;' ),
  m( 'M4', 'an ava_memory tool is advertised again', TM, 'the three ava_memory', SRV,
    '  // ---------- Ava Memory Sync (v10.1.0): retired in v13.59.0 ----------\n',
    "  // ---------- Ava Memory Sync (v10.1.0): retired in v13.59.0 ----------\n  ...([].length ? ['ava_memory_backup'] : []),\n" ),
  m( 'M2', 'a differing value counts as the same', TM, 'reconcile places every WordPress record in one group', CEN,
    '    } else if ( norm( g.value ) === norm( e.value ) ) {', '    } else if ( true ) {' ),
  m( 'M7', 'the census writes to the gateway', TM, 'the script reads both stores with GET', CEN,
    '    const page = await post( `list?category=${ encodeURIComponent( row.category ) }&include_value=true` );',
    '    const page = await post( `upsert?category=${ encodeURIComponent( row.category ) }&include_value=true` );' ),

  // R1, C1, C5, P4, Part J: the budget script
  m( 'P4', 'the plan removes a line key', T, 'the plan sets two keys and removes none', BUD,
    '  next.budget.max_compiled_tokens = figure;\n', '  next.budget.max_compiled_tokens = figure;\n  delete next.budget.max_compiled_lines;\n' ),
  m( 'Part J', 'a differing block does not stop --apply', T, 'on a volume: dry run writes nothing', BUD,
    "  if ( differences.length && ! flag( '--accept-differences' ) ) {", '  if ( false ) {' ),
  m( 'R1', 'the dry run writes', T, 'on a volume: dry run writes nothing', BUD,
    "  if ( ! flag( '--apply' ) ) {", '  if ( false ) {' ),
];

const only = process.argv[ 2 ] || null;
process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-13-03-', only } ) );
