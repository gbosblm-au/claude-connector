#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-14-02-mutations.mjs   (claude-connector v13.62.0; CHANGED 13.63.0, C-R4)
 *
 * Part A: a memory call names its caller and resolves the gateway's (tenant,
 * user) before anything else, a refusal is itself and says it never left the
 * process, the boot and /health probe reachability only and say what they
 * did not verify, and no live file names the removed variable. Part B: R12
 * substitutes in place with the corrected sentence, refuses on any failed
 * pre-write check or without Brian's ruling, and reads the paragraph back;
 * the residue search classifies each hit, marks compile inputs and what the
 * order named, and B-R8 judges compile inputs. Part C and D-R3: the census
 * reads the admitted set and the minimum honestly, and the summary carries
 * the timing. No constant moves (P4).
 *
 * Each mutation breaks the shipped code on a scratch copy; its probe must go
 * red there and be green on the unmutated tree (scripts/mutation-verifier.mjs).
 * The removed variable's name is assembled at run time (A-R1).
 *
 *   node scripts/verify-wo-2026-12-14-02-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-14-02.test.js';
const T2 = 'src/tests/wo-2026-12-14-02-pass2.test.js';
const TM = 'src/tests/wo-2026-12-13-03-memory.test.js';
const WPM = 'src/tools-memory/wp-memory.js';
const IDX = 'src/tools-memory/index.js';
const CTX = 'src/utils/callContext.js';
const SRV = 'src/server-http.js';
const SM = 'src/tools/skill-modular.js';
const CS = 'scripts/wo-2026-12-14-01-ceiling-search.mjs';
const RS = 'scripts/wo-2026-12-14-02-residue-search.mjs';
const SC = 'scripts/wo-2026-12-14-02-selection-census.mjs';
const REMOVED = [ 'TS', 'CLIENT', 'USER', 'ID' ].join( '_' );

const m = ( claim, name, pattern, file, find, replace, test = T ) => ( { claim, name, test, pattern, edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  // Part A.
  m( 'A-R1', 'a live file names the removed variable again', 'no live source file in the connector names', 'src/config.js',
    '  // Memory account:          (v13.62.0) none is configured.', `  // Memory account:          set ${ REMOVED } to name it.` ),
  m( 'A-R2', 'a call site does not name its caller', 'every memory call site in the transport names its caller', WPM,
    "  const result = await wpFetch(`/read?${params.toString()}`, {}, 'memory_read');", '  const result = await wpFetch(`/read?${params.toString()}`, {});' ),
  m( 'A-R2', 'the configuration is read before the identity', 'every memory call site in the transport names its caller', WPM,
    '    const who = resolveMemoryUserId(caller);\n    if (!who.ok) {\n      throw new ToolError(who.code, who.reason, 400);\n    }\n    const { gatewayUrl, apiKey } = getGatewayConfig();',
    '    const { gatewayUrl, apiKey } = getGatewayConfig();\n    const who = resolveMemoryUserId(caller);\n    if (!who.ok) {\n      throw new ToolError(who.code, who.reason, 400);\n    }' ),
  m( 'A-R4', 'an identity refusal in memory_write is reported as an unreadable store', 'memory_write without an identity is refused as itself', WPM,
    "    if (err && typeof err.code === 'string' && err.code.startsWith('MEMORY_IDENTITY_')) throw err;\n", '' ),
  m( 'A-R4', 'the refusal does not name its caller', 'memory_write without an identity is refused as itself', CTX,
    '      reason: `${ who }: no identity was available (${ what }).', '      reason: `no identity was available (${ what }).' ),
  m( 'A-R5', 'the probe calls a memory route', 'the probe asks /health/live only', WPM,
    '  const url = `${gatewayUrl}/health/live`;', '  const url = `${gatewayUrl}/memory/stats`;' ),
  m( 'A-R5', 'the probe claims to check an account', 'the probe asks /health/live only', WPM,
    '    health_check_of_an_account: false,\n    store:', '    health_check_of_an_account: true,\n    store:' ),
  m( 'A-R5', '/health reads an async snapshot again', '/health names the gateway check memory_gateway_reachability', SRV,
    '    getMemoryHealthSnapshot = () => memMod.getMemoryHealthSnapshot();', '    getMemoryHealthSnapshot = async () => memMod.getMemoryHealthSnapshot();' ),
  m( 'A-R5', 'the snapshot is a Promise again', 'the boot init probes reachability only', IDX,
    'export function getMemoryHealthSnapshot() {', 'export async function getMemoryHealthSnapshot() {', TM ),
  m( 'A-R5', 'the boot names an account it does not have', 'the boot lines name the store, its selector, whose account it uses', IDX,
    "    + 'account: the tenant and user the gateway sends with each call. None is configured in this process; a call without one is refused before anything is sent (MEMORY_IDENTITY_UNAVAILABLE)');",
    "    + 'account user 38');", TM ),

  // Part B.1: R12.
  m( 'B-R1', 'the replacement is inserted beside the sentence, not substituted for it', 'B-R1, B-R2, B-R3', CS,
    '  const next = text.slice( 0, m.index ) + R12_REPLACEMENT + text.slice( m.index + m[ 0 ].length );',
    "  const next = text.slice( 0, m.index ) + R12_REPLACEMENT + ' ' + text.slice( m.index );" ),
  m( 'B-R2', 'the 13.60.0 replacement opening returns', 'B-R1, B-R2, B-R3', CS,
    "export const R12_REPLACEMENT = 'The aggregate the loaded set costs is now reported beside those: it is a measurement, not a score against a ceiling. '",
    "export const R12_REPLACEMENT = 'Measurement is wanted: selection counts, last-selected dates, always_load status and tokens per module. '" ),
  m( 'B-R3', 'the ends are not checked', 'fault two, reproduced', CS,
    '  return { pass: first.ok && last.ok, first, last };', '  return { pass: true, first, last };' ),
  m( 'B-R3', 'the paragraph is not read back', 'applied under the ruling, the paragraph is read back', CS,
    '  report.r12.read_back_paragraph = readBack;', '  report.r12.read_back_paragraph = null;' ),
  m( 'B-R4', 'apply proceeds after a failed pre-write check', 'B-R4, P8', CS,
    '  if ( ! plan.safe ) {\n    report.r12.why = `--apply-r12 refused, nothing written:', '  if ( false ) {\n    report.r12.why = `--apply-r12 refused, nothing written:' ),
  m( 'P3', 'apply proceeds without a ruling naming the module', 'P3, B-R7', CS,
    '  if ( ! rulingText || ! rulingText.includes( R12_RULING_MUST_NAME ) ) {', '  if ( false ) {' ),

  // Part B.2: the residue search.
  m( 'B-R6', 'history is never recognised', 'classifyAssertion states its rule', RS,
    'const HISTORY_RE = /\\b(removed|retired|no longer|formerly|previously|superseded|deleted|used to|was|were)\\b|2026-12-14/i;', 'const HISTORY_RE = /(?!)/;' ),
  m( 'B-R8', 'an unclassified figure in a compile input stops blocking', 'B-R8: fails while', RS,
    "  const blocking = fig.filter( ( h ) => h.compile_input && h.assertion !== 'history' );", "  const blocking = fig.filter( ( h ) => h.compile_input && h.assertion === 'constraint' );" ),
  m( 'B-R5', 'a mandatory module is not a compile input', 'B-R5, B-R6, P7', RS,
    '  const compileInput = inputs.has( rel ) || cat === \'fragment\' || Boolean( mod && ( mod.always_load || mod.mandatory ) );',
    '  const compileInput = inputs.has( rel ) || cat === \'fragment\' || Boolean( mod && mod.always_load );' ),
  m( 'P7', 'nothing is marked as named by the order', 'B-R5, B-R6, P7', RS,
    '  const named = ( mod && NAMED_BY_ORDER.modules.includes( mod.id ) ) || NAMED_BY_ORDER.files.includes( rel );', '  const named = false;' ),
  m( 'A-R1', 'a live mention is filed as history', 'A-R1 on the volume and --also roots', RS,
    "  return /(^|\\/)(CHANGELOG-|DELIVERY-|HOTFIX-|DEPLOYMENT[-_])/.test( rel.replace( /\\\\/g, '/' ) ) ? 'history' : 'live';", "  return 'history';" ),

  // Part C census and D-R3.
  m( 'D-R3', 'the summary line loses the timing', 'D-R3: the summary line carries', SM,
    '    timing: result.timing || null,\n', '' ),
  m( 'C-R6', 'dropped arrivals counted in the admitted set', 'C-R6: the earned-score distribution', SC,
    '  const admitted = modules.filter( ( m ) => ! m.dropped_as );', '  const admitted = modules;' ),
  m( 'C-R6', 'fewer than five compiles reported as enough', 'C-R6: the earned-score distribution', SC,
    '    meets_minimum: per.length >= MIN_COMPILES,', '    meets_minimum: true,' ),
  m( 'C-R8', 'task_class reported as scored', 'C-R8, C-R9', SC,
    '    task_class: { modules: taskClass.length, scored: /task_class/.test( scorer ) },', '    task_class: { modules: taskClass.length, scored: true },' ),
  m( 'P4', 'a threshold moves', 'C-R7, P4', SM, '  lexical_admit: 2,', '  lexical_admit: 3,' ),

  // 13.63.0: C-R4, C-R5.
  m( 'C-R4', 'a phrase is a substring again', 'C-R5: "art" as keyword, phrase and subject', SM,
    '      if (keywordAtTokenBoundary(queryLower, phrase.toLowerCase())) {', '      if (queryLower.includes(phrase.toLowerCase())) {', T2 ),
  m( 'C-R4', 'a subject is a substring again', 'C-R5: "read" as keyword, phrase and subject', SM,
    '      if (keywordAtTokenBoundary(queryLower, subject.toLowerCase())) score += 1;', '      if (queryLower.includes(subject.toLowerCase())) score += 1;', T2 ),
  m( 'C-R4', 'a phrase matches inside a longer word', 'a phrase no longer matches inside a longer word', SM,
    '      if (keywordAtTokenBoundary(queryLower, phrase.toLowerCase())) {', '      if (queryLower.includes(phrase.toLowerCase())) {', T2 ),
  m( 'C-R4', 'the non-string guard on phrases is gone', 'a phrase or subject that is not a string', SM,
    "    for (const phrase of (triggers.phrases || [])) {\n      if (typeof phrase !== 'string') continue;\n", '    for (const phrase of (triggers.phrases || [])) {\n', T2 ),
  m( 'C-R4', 'the non-string guard on subjects is gone', 'a phrase or subject that is not a string', SM,
    "    for (const subject of (triggers.subjects || [])) {\n      if (typeof subject !== 'string') continue;\n", '    for (const subject of (triggers.subjects || [])) {\n', T2 ),
];

const only = process.argv[ 2 ] || null;
process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-14-02-', only } ) );
