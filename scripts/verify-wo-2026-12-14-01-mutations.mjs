#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-14-01-mutations.mjs   (claude-connector v13.60.0, first pass; CHANGED 13.61.0, second pass)
 *
 * Association does not admit (R1, R2): a tag-web arrival with no admitting
 * route is dropped and recorded, seeds nothing, and raises the score of a
 * module an admitting route reached; admittingLayerOf reads ADMISSION_RULES.
 * The condition detector names the span that fired each condition (R4). The
 * protected set is reported by rule (R6). The always-load ceiling is gone
 * from the audit and the measurement stays (R10, R11); the figure changes
 * nothing that loads (C13). The volume search finds every spelling, marks
 * what the order named, and R12 writes only on --apply-r12 and only a sentence
 * found once. DISPATCH_CONSTANTS is unchanged (C8).
 *
 * 13.61.0, the second pass: a keyword scores only at token boundaries (R3,
 * C5), and book_reading needs a reading object and a reading act (R5, C7).
 *
 * Each mutation breaks the shipped code on a scratch copy; its probe must go
 * red there and be green on the unmutated tree (scripts/mutation-verifier.mjs).
 * Patterns are substrings of test names with no regular-expression characters.
 *
 *   node scripts/verify-wo-2026-12-14-01-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-14-01.test.js';
const T2 = 'src/tests/wo-2026-12-14-01-pass2.test.js';
const SM = 'src/tools/skill-modular.js';
const MC = 'src/tools/module-consistency.js';
const CS = 'scripts/wo-2026-12-14-01-ceiling-search.mjs';

const m = ( claim, name, pattern, file, find, replace ) => ( { claim, name, test: T, pattern, edits: [ { file, find, replace } ] } );
const m2 = ( claim, name, pattern, file, find, replace ) => ( { claim, name, test: T2, pattern, edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  // R1, C2, C4: association does not admit.
  m( 'R1', 'tag-web arrivals are merged back in at the gate', 'a tag-web-only arrival is not a candidate', SM,
    '  for (const id of gate.raised) candidateMap[id] = gate.scores[id];',
    '  for (const [id, s] of Object.entries(layer2)) candidateMap[id] = Math.max(candidateMap[id] || 0, s);' ),
  m( 'R1', 'tag-web arrivals seed adjacency and dependencies again', 'a dropped arrival seeds nothing', SM,
    '  const layer2 = layer2TagWeb(manifest, candidateMap, tagSources);\n',
    '  const layer2 = layer2TagWeb(manifest, candidateMap, tagSources);\n  for (const [id, s] of Object.entries(layer2)) candidateMap[id] = Math.max(candidateMap[id] || 0, s);\n' ),
  m( 'C4', 'the dropped arrivals are not recorded', 'a tag-web-only arrival is not a candidate', SM,
    '  const admitted = [...candidateRecords, ...droppedRecords];', '  const admitted = [...candidateRecords];' ),
  m( 'C4', 'what the dropped arrivals would have pulled in is not named', 'a dropped arrival seeds nothing', SM,
    '      notReachedViaDropped.push({ id, via:', '      if (false) notReachedViaDropped.push({ id, via:' ),
  m( 'C3', 'tag web no longer raises an admitted module', 'reached by tag web AND by co_load or requires', SM,
    '      if (score > scores[id]) scores[id] = score;', '      void score;' ),
  m( 'C3', 'the gate drops every tag-web arrival, admitted or not (the post-hoc filter)', 'reached by tag web AND by co_load or requires', SM,
    '    if (Object.prototype.hasOwnProperty.call(scores, id)) {\n      if (score > scores[id]) scores[id] = score;',
    '    if (false) {\n      if (score > scores[id]) scores[id] = score;' ),
  m( 'R1', 'the gate mutates the candidate map it is given', 'applyAdmissionGate raises an admitted candidate', SM,
    '  const scores = { ...candidates };', '  const scores = candidates;' ),

  // R2: ADMISSION_RULES is the rule admittingLayerOf reads.
  m( 'R2', 'admittingLayerOf ignores ADMISSION_RULES and returns layer2', 'admittingLayerOf reads ADMISSION_RULES', SM,
    '  for (const { layer } of ADMISSION_RULES.admits) {',
    "  for (const layer of ['layer0', 'layer1', 'person_prior', 'layer2', 'layer3', 'layer4', 'learned_linkage']) {" ),
  { claim: 'R2', name: 'tag web is listed as an admitting route', test: T, pattern: 'names six admitting routes', edits: [
    { file: SM, find: "    Object.freeze({ route: 'adjacency', layer: 'layer3',", replace: "    Object.freeze({ route: 'tag_web', layer: 'layer2', property: 'inference', what: 'tag web' }),\n    Object.freeze({ route: 'adjacency', layer: 'layer3'," } ] },
  m( 'C8', 'a dispatch constant moves', 'DISPATCH_CONSTANTS is unchanged', SM, '  tag_web_multiplier: 0.5,', '  tag_web_multiplier: 0.4,' ),

  // R4, C6: the evidence.
  // CHANGED 13.61.0: the book_reading line is R5's now (pinned below), so this
  // mutation drops the span from humour_production instead.
  m( 'R4', 'a condition is reported without its span', 'each condition comes with the span that fired it', SM,
    "  if (humour) fire('humour_production', [humour]);", "  if (humour) fire('humour_production', []);" ),
  m( 'C6', 'the log names the conditions without their spans', 'the compile log names the span', SM,
    "  log('info', `skill-modular: conditions detected: ${conditionEvidenceText(conditionEvidence)} (tested",
    "  log('info', `skill-modular: conditions detected: ${conditions.join(', ') || 'none'} (tested" ),
  m( 'C6', 'an empty set says none, not none fired', 'the compile log names the span', SM,
    "  if (!evidence || !evidence.length) return 'none fired';", "  if (!evidence || !evidence.length) return 'none';" ),

  // R6: the protected set by rule.
  m( 'R6', 'the protected line is not logged', 'one line gives the count by rule', SM,
    "    log('info', report.summary);\n    log('info', report.protected);\n\n    // v13.59.0 (R30)",
    "    log('info', report.summary);\n\n    // v13.59.0 (R30)" ),
  m( 'R6', 'the person-prior ids are not listed', 'protectedByRuleOf is pure', SM,
    '    person_prior: { count: pp.length, ids: pp },', '    person_prior: { count: pp.length, ids: [] },' ),

  // R10, R11, C11, C12, C13: the ceiling goes, the measurement stays.
  m( 'R10', 'C-E reports headroom against 40,000 again', 'report bytes, estimated tokens, the estimator', MC,
    '    aggregate_estimated_tokens: totalTokens,\n    token_method',
    '    aggregate_estimated_tokens: totalTokens,\n    token_ceiling: 40000,\n    headroom_estimated_tokens: 40000 - totalTokens,\n    token_method' ),
  m( 'R11', 'the every-run aggregate loses its per-module breakdown', 'report bytes, estimated tokens, the estimator', MC,
    '    modules: e.modules.map((m) => ({ id: m.id, basis: m.basis, bytes: m.bytes, estimated_tokens: m.estimated_tokens })),\n', '' ),
  m( 'R10', 'the audit reads SKILL_ALWAYS_LOAD_TOKEN_CEILING again', 'is no longer read by the audit', MC,
    '    + `(${TOKEN_ESTIMATOR.formula}).`;',
    "    + `(${TOKEN_ESTIMATOR.formula})${process.env.SKILL_ALWAYS_LOAD_TOKEN_CEILING ? ` against ${process.env.SKILL_ALWAYS_LOAD_TOKEN_CEILING}` : ''}.`;" ),
  m( 'C13', 'the compile reads the figure', 'the figure changes nothing that loads', SM,
    '  const tokenCap = compileTokenCap(manifest);',
    '  const tokenCap = process.env.SKILL_ALWAYS_LOAD_TOKEN_CEILING ? { ...compileTokenCap(manifest), cap: Number(process.env.SKILL_ALWAYS_LOAD_TOKEN_CEILING) } : compileTokenCap(manifest);' ),

  // The volume search and R12.
  m( 'R10', 'the figure is matched inside a longer number', 'every spelling of the figure is found whole', CS,
    '  Object.freeze( { name: \'figure_40000\', re: /(?<![\\d.,])40[,_ \\u202f]?000(?![\\d,])/ } ),',
    '  Object.freeze( { name: \'figure_40000\', re: /40[,_ \\u202f]?000/ } ),' ),
  m( 'R10', 'the search reports its own patterns as runtime code', 'connectorCategory: runtime, script, test', CS,
    "  if ( r === 'scripts/wo-2026-12-14-01-ceiling-search.mjs' ) return 'search_tool';", "  if ( r === 'scripts/wo-2026-12-14-01-ceiling-search.mjs' ) return 'runtime';" ),
  m( 'R10', 'every volume hit is marked named', 'the derived search reports every hit by scope and mark', CS,
    '  if ( scope === \'volume\' && moduleId === R12_MODULE_ID ) return \'named\';', '  if ( scope === \'volume\' ) return \'named\';' ),
  m( 'R12', 'the dry run writes', 'the derived search reports every hit by scope and mark', CS,
    '  if ( ! applyR12 ) {', '  if ( false ) {' ),
  m( 'R12', 'a sentence found twice is applied', 'refused when the sentence occurs twice', CS,
    '  if ( matches.length !== 1 ) return', '  if ( matches.length < 1 ) return' ),
  m( 'R12', 'the written file is not the planned text', 'replaces the one sentence, keeps the rest', CS,
    '  writeAtomic( file, plan.next );', '  writeAtomic( file, plan.next.replace( /\\n\\n## Other/, \'\\n## Other\' ) );' ),

  // 13.61.0, the second pass. R3, C5: token boundaries.
  m2( 'R3', 'the substring arm returns', 'C5 both directions', SM,
    '      if (allTokens.includes(k) || keywordAtTokenBoundary(queryLower, k)) {', '      if (allTokens.includes(k) || queryLower.includes(k)) {' ),
  m2( 'R3', 'a letter outside ASCII does not bound a word', 'multi-word and punctuated keywords', SM,
    '    re = new RegExp(`(?<![\\\\p{L}\\\\p{N}_])', '    re = new RegExp(`(?<![\\\\p{N}_])' ),
  m2( 'R3', 'regular-expression characters in a keyword are not escaped', 'multi-word and punctuated keywords', SM,
    "${kw.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}(?![\\\\p{L}", '${kw}(?![\\\\p{L}' ),
  m2( 'R3', 'a non-string keyword is scored as its string form', 'a keyword that is not a string scores nothing', SM,
    "      if (typeof kw !== 'string') continue;\n      const k = kw.toLowerCase();", '      const k = String(kw).toLowerCase();' ),
  m2( 'R3', 'an accidental substring earns protection again', 'no longer reaches protection', SM,
    '      if (allTokens.includes(k) || keywordAtTokenBoundary(queryLower, k)) {', '      if (allTokens.includes(k) || queryLower.includes(k)) {' ),

  // R5, C7: a reading object and a reading act.
  m2( 'R5', 'either list alone fires', 'neither list alone fires', SM,
    "  if (readingObject && readingAct) fire('book_reading', [readingObject, readingAct]);",
    "  if (readingObject || readingAct) fire('book_reading', [readingObject, readingAct]);" ),
  m2( 'C7', 'the act alone fires again (read the file)', 'the five witnessed strings', SM,
    '  const readingAct = readingObject ? span(BOOK_READING_ACT) : null;\n  if (readingObject && readingAct)',
    '  const readingAct = span(BOOK_READING_ACT);\n  if (readingObject || readingAct)' ),
  m2( 'C7', 'author is a reading object again', 'neither list alone fires', SM,
    "'manuscript', 'novella', 'audiobook']);", "'manuscript', 'novella', 'audiobook', 'author']);" ),
  m2( 'R5', 'the object is matched without its closing word boundary', 'neither list alone fires', SM,
    'const BOOK_READING_OBJECT = new RegExp(`\\\\b(?:${termAlternation(BOOK_READING_OBJECT_TERMS)})\\\\b`);',
    'const BOOK_READING_OBJECT = new RegExp(`\\\\b(?:${termAlternation(BOOK_READING_OBJECT_TERMS)})`);' ),
  m2( 'R5', 'the evidence is reported [ act, object ]', 'an object and an act fire it', SM,
    "fire('book_reading', [readingObject, readingAct]);", "fire('book_reading', [readingAct, readingObject]);" ),
];

const only = process.argv[ 2 ] || null;
process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-14-01-', only } ) );
