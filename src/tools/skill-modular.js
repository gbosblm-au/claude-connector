// src/tools/skill-modular.js  v12.5.1
// Modular skill system for Ava.
//
// Four tools:
//   skill_compile          - Compile a session SKILL.md from CORE + selected specialists.
//                            Returns in same format as skill_read so stub needs no changes.
//   skill_load_specialist  - Add a specialist module to the compiled skill mid-session.
//   personality_write      - v13.69.0: writes only the gateway's per-user Postgres row; no file.
//   dispatch_rule_add      - Add or update a learned routing rule in DISPATCH_RULES.json.
//
// File layout additions on Railway volume (/data/skill/ava/ by default):
//   CORE.md                      - always-loaded base
//   PERSONALITY.md               - no longer read or written (v13.69.0, WORK-ORDER-2026-12-15-01)
//   MANIFEST.json                - module registry (static: what modules exist)
//   DISPATCH_RULES.json          - learned routing intelligence (evolves with feedback)
//   modules/                     - specialist module files
//
// Dispatcher algorithm (6 layers from v11.3.0):
//   Layer 0: Person Prior - module frequency boost from the gateway's
//            /ti-tools/module-frequency (v11.3.0; v13.59.0 no PROFILES.md read)
//   Layer 1: Mandatory modules from trigger conditions
//   Layer 2: Lexical/phrasal scoring against MANIFEST triggers
//   Layer 3: Tag-web association (v13.60.0: raises an admitted candidate's
//            score; never creates a candidate, ADMISSION_RULES)
//   Layer 4: Adjacency expansion
//   Layer 5: Dependency resolution
//   Layer 6: Budget enforcement and demotion (v13.59.0: the token ceiling only)
//
// Works for any user whose module activations the gateway has recorded.
//
// Compilation is fast: the MANIFEST is small (~50KB), walked programmatically.
// All editing and file I/O happens in Node.js, no LLM calls during compilation.

import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { log } from '../utils/logger.js';
import { loadMergedManifest } from './manifest-fragments.js';
// v13.38.0 (WO-2026-11-20-03 D3): the one resolver of "which file is module
// X", shared with skill_audit, skill_consistency_audit and module_delete.
import { resolveModulePath, quarantinedPathIndex } from './module-files.js';
import {
  resolveSessionIdentity,
  gatewayConfigured,
  moduleFrequencyRemote,
  profileWriteRemote,
} from './ti-tools-client.js';

import {
  cachedReadFile,
  cachedReadJson,
  cachedLineCount,
  invalidateSkillFile,
} from './skill-file-cache.js';
// v13.39.0 (TENAX-2026-10-15-01 H-2): bulk rewrites claim the store families
// they touch; see src/utils/storeWriteDiscipline.js.
import { beginBulkRewrite, CONNECTOR_STORE_FAMILIES } from '../utils/storeWriteDiscipline.js';
// v13.39.0 (TENAX-2026-10-15-01 H-7): occupancy measured at assembly.
import { measurePart, compileTokenCap, buildOccupancy, chargeTokens, occupancyLine } from './skill-occupancy.js';
// v13.39.0 (TENAX-2026-10-15-01 H-8): selection telemetry. The WRITER only: the
// dispatch layer never imports the reader (static guard in
// src/tests/selection-telemetry.test.js).
import { recordSelection } from './selection-telemetry.js';
// v13.39.0 (TENAX-2026-10-15-01 H-3): skill-file mutations are ledgered.
import { appendLedgerEntry, fileDigest, contentDigest, actorFrom } from '../utils/moduleLedger.js';

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

/** The module appended last on every compile, charged with CORE (fixed). */
export const SELF_CHECK_ID = 'meta-self-check';

export function getModularPaths() {
  const skillFilePath = process.env.SKILL_FILE_PATH || '/data/skill/SKILL.md';
  const baseDir = skillFilePath.replace(/SKILL\.md$/, '');

  // v12.0.0: Tenant mode. Client personal files (CORE, PERSONALITY, PROFILES,
  // DISPATCH_RULES) live in /data/clients/{tenant_id}/. The shared module pool
  // always stays in ava/modules/ so base module updates apply to all clients.
  const clientMode   = (process.env.TS_CLIENT_MODE || 'owner').toLowerCase();
  const tenantId     = process.env.TS_TENANT_ID || '';
  const ownerAvaDir  = baseDir + 'ava/';

  const avaDir = (clientMode === 'tenant' && tenantId)
    ? `/data/clients/${tenantId}/`
    : ownerAvaDir;

  const sharedModulesDir = ownerAvaDir + 'modules/';

  return {
    avaDir,
    coreFile:          avaDir + 'CORE.md',
    // v13.69.0: the path is kept so audits can report a stale file; nothing
    // reads it for the prompt and nothing writes it.
    personalityFile:   avaDir + 'PERSONALITY.md',
    manifestFile:      avaDir + 'MANIFEST.json',
    manifestAppendFile: avaDir + 'MANIFEST_APPEND.json',
    dispatchRulesFile: avaDir + 'DISPATCH_RULES.json',
    modulesDir:        sharedModulesDir,
    archiveDir:        avaDir + 'archive/',
    canonicalSkill:    skillFilePath,
    isTenantMode:      clientMode === 'tenant',
    tenantId,
    ownerAvaDir,
    sharedModulesDir,
  };
}

function ensureModularDirs(paths) {
  if (!existsSync(paths.avaDir)) mkdirSync(paths.avaDir, { recursive: true });
  if (!existsSync(paths.modulesDir)) mkdirSync(paths.modulesDir, { recursive: true });
  if (!existsSync(paths.archiveDir)) mkdirSync(paths.archiveDir, { recursive: true });
}

// v13.20.0. Reads go through an mtime-validated cache. compileSkill's
// DECISIONS are untouched -- module selection is still computed from this
// query, this context hint and this person prior on every call. What is reused
// is the filesystem work that feeds it, which on a Railway bind mount is what
// made /ti-skill-compile miss the gateway's 45 s timeout.
//
// See src/tools/skill-file-cache.js for why the compiled OUTPUT is deliberately
// not cached.
function readJsonFile(path, fallback) {
  return cachedReadJson(path, fallback);
}

function countLines(content) {
  return content ? content.split('\n').length : 0;
}

// ---------------------------------------------------------------------------
// Startup personality sync: REMOVED in v13.69.0 (WORK-ORDER-2026-12-15-01 R4,
// Brian's ruling "Delete sync, refuse all writers").
//
// It read PERSONALITY.md on every module load and, when the file was present,
// POSTed it with the connector's API key and no user_id to the gateway's
// /personality/write, whose handler (Gateway routes/personality.js
// handlePersonalityWrite) writes only personality_tenant_legacy, the
// tenant-wide archive no session has read since Gateway 2.277.0. It never
// wrote a per-user profile row. It returned before any request, and logged
// nothing, when the file was absent. The profile is the gateway's per-user
// Postgres row; nothing on the connector writes or reads it from a file.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Layer 0: Person Prior (v11.3.0; v13.59.0, WORK-ORDER-2026-12-13-03 Part E)
// ---------------------------------------------------------------------------
//
// From v13.59.0 the prior is read from the gateway only: POST
// /ti-tools/module-frequency, which aggregates self_model.module_activations
// for the session's tenant and user (Gateway routes/ti-tools.js). PROFILES.md
// on the volume is not tested for, read or required by any dispatch path
// (R13, A2): the file stopped being the store when the profile moved to
// Postgres. It may still be written as an export (R21), and it is not deleted
// (P3).
//
// The person is the session's identity (tenant and user), which the gateway
// sends with every compile from Gateway 2.432.0; person_name is a label for
// the log line, not a key (R14).
//
// Until v13.59.0 two lines reported the outcome and both could read as a
// failure: "PROFILES.md not found - Layer 0 no-op" (the file check) and
// "Person prior: inactive (no frequency data or below min_sessions)" (the
// session line). They were two different states and neither said which. Now
// the outcome is one of a closed set of states, reported on ONE line per
// compile, naming the state and what selection did about it (R15, R18, R19,
// R20, C10, C11). Every state except `active` falls back to score selection,
// which is correct and is said.

/** The closed set of Layer 0 outcomes (R18). */
export const PERSON_PRIOR_STATES = Object.freeze({
  ACTIVE:              'active',
  NO_ACTIVATIONS:      'no_activations_recorded',
  BELOW_MIN_SESSIONS:  'below_min_sessions',
  NONE_OVER_THRESHOLD: 'none_over_threshold',
  DISABLED_BY_ENV:     'disabled_by_env',
  DISABLED_BY_CONFIG:  'disabled_by_config',
  NO_IDENTITY:         'no_identity',
  GATEWAY_UNCONFIGURED: 'gateway_unconfigured',
  READ_FAILED:         'read_failed',
});

/**
 * The prior a set of module-frequency rows qualifies, with the state that
 * names why when it qualifies nothing. Pure.
 *
 * @param {Array<{module_id: string, frequency: number, sessions_total?: number}>} rows
 * @param {object} [priorConfig] DISPATCH_RULES.json person_prior_config.
 * @returns {{ state: string, boostSet: Set<string>, priorModules: string[], active: boolean, rows: number, sessions_total: number, threshold: number, min_sessions: number, max_modules: number }}
 */
export function priorFromRows(rows, priorConfig = {}) {
  const threshold   = (typeof priorConfig?.frequency_threshold      === 'number') ? priorConfig.frequency_threshold      : 0.6;
  const maxModules  = (typeof priorConfig?.max_prior_modules         === 'number') ? priorConfig.max_prior_modules         : 12;
  const minSessions = (typeof priorConfig?.min_sessions_before_prior === 'number') ? priorConfig.min_sessions_before_prior : 3;
  const list = Array.isArray(rows) ? rows.filter((r) => r && typeof r.module_id === 'string' && Number.isFinite(Number(r.frequency))) : [];
  const sessionsTotal = list.reduce((n, r) => Math.max(n, Number(r.sessions_total) || 0), 0);
  const base = { boostSet: new Set(), priorModules: [], active: false, rows: list.length, sessions_total: sessionsTotal, threshold, min_sessions: minSessions, max_modules: maxModules };
  if (list.length === 0) return { ...base, state: PERSON_PRIOR_STATES.NO_ACTIVATIONS };
  if (sessionsTotal < minSessions) return { ...base, state: PERSON_PRIOR_STATES.BELOW_MIN_SESSIONS };
  const qualified = list.filter((r) => Number(r.frequency) >= threshold)
    .sort((a, b) => Number(b.frequency) - Number(a.frequency) || a.module_id.localeCompare(b.module_id)).slice(0, maxModules);
  if (qualified.length === 0) return { ...base, state: PERSON_PRIOR_STATES.NONE_OVER_THRESHOLD };
  const priorModules = qualified.map((r) => r.module_id);
  return { ...base, state: PERSON_PRIOR_STATES.ACTIVE, boostSet: new Set(priorModules), priorModules, active: true };
}

/**
 * Resolve Layer 0 for one compile. Never throws: every failure is a state.
 *
 * @param {object} o
 * @param {boolean} o.priorEnvEnabled   AVA_PERSON_PRIOR_ENABLED is not 'false'.
 * @param {object} [o.priorConfig]      DISPATCH_RULES.json person_prior_config.
 * @param {{tenantId: string|null, userId: string|null}} [o.identity]
 * @param {Function} [o.readFrequency]  moduleFrequencyRemote, or a test double.
 * @param {boolean} [o.configured]      gatewayConfigured().
 * @returns {Promise<object>} priorFromRows' shape plus state, identity and error.
 */
export async function resolvePersonPrior({ priorEnvEnabled, priorConfig = {}, identity = null, readFrequency = moduleFrequencyRemote, configured = gatewayConfigured() }) {
  const idOut = { tenantId: identity?.tenantId || null, userId: identity?.userId || null };
  const empty = { ...priorFromRows([], priorConfig), identity: idOut, error: null };
  if (!priorEnvEnabled) return { ...empty, state: PERSON_PRIOR_STATES.DISABLED_BY_ENV, rows: null };
  if (priorConfig && priorConfig.enabled === false) return { ...empty, state: PERSON_PRIOR_STATES.DISABLED_BY_CONFIG, rows: null };
  if (!configured) return { ...empty, state: PERSON_PRIOR_STATES.GATEWAY_UNCONFIGURED, rows: null };
  if (!idOut.tenantId || !idOut.userId) return { ...empty, state: PERSON_PRIOR_STATES.NO_IDENTITY, rows: null };
  let rows;
  try {
    rows = await readFrequency(idOut.tenantId, idOut.userId);
  } catch (err) {
    return { ...empty, state: PERSON_PRIOR_STATES.READ_FAILED, rows: null, error: err && err.message ? String(err.message) : 'error' };
  }
  return { ...priorFromRows(rows, priorConfig), identity: idOut, error: null };
}

/**
 * The one Layer 0 line (C10): the state, the evidence for it, and what
 * selection did. Pure.
 *
 * @param {object} prior       resolvePersonPrior's result.
 * @param {string} [personName]
 * @param {{ overridden?: boolean, loaded?: string[], cut?: string[] }} [outcome]
 * @returns {string}
 */
export function personPriorLine(prior, personName = '', outcome = {}) {
  const who = prior.identity && prior.identity.tenantId && prior.identity.userId
    ? `tenant ${prior.identity.tenantId} user ${prior.identity.userId}${personName ? ` (${personName})` : ''}`
    : (personName ? `"${personName}" (no tenant and user)` : 'no person');
  const fallback = '; selection proceeds on score alone';
  const S = PERSON_PRIOR_STATES;
  let text;
  switch (prior.state) {
    case S.ACTIVE: {
      const loaded = outcome.loaded || prior.priorModules;
      const cut = outcome.cut || [];
      text = `active for ${who}: ${prior.priorModules.length} module(s) at frequency >= ${prior.threshold} over ${prior.sessions_total} recorded session(s)`
        + `${outcome.overridden ? ', overridden (no overlap with the lexical candidates), so none injected' : `, ${loaded.length} loaded${cut.length ? `, ${cut.length} cut by the ceiling` : ''}`}: ${prior.priorModules.join(', ')}`;
      break;
    }
    case S.NO_ACTIVATIONS:
      text = `no activations recorded for ${who}: the gateway's module-frequency read returned no rows, so there is nothing to weight by (not a fault in the read)${fallback}`;
      break;
    case S.BELOW_MIN_SESSIONS:
      text = `weighting data exists for ${who} but is below the minimum: ${prior.rows} module row(s) over ${prior.sessions_total} recorded session(s), minimum ${prior.min_sessions}${fallback}`;
      break;
    case S.NONE_OVER_THRESHOLD:
      text = `weighting data exists for ${who} over ${prior.sessions_total} recorded session(s), but no module reaches frequency ${prior.threshold}${fallback}`;
      break;
    case S.DISABLED_BY_ENV:
      text = `disabled by AVA_PERSON_PRIOR_ENABLED=false; weighting data was not read${fallback}`;
      break;
    case S.DISABLED_BY_CONFIG:
      text = `disabled by DISPATCH_RULES.json person_prior_config.enabled=false; weighting data was not read${fallback}`;
      break;
    case S.GATEWAY_UNCONFIGURED:
      text = `not read: the gateway is not configured (GATEWAY_URL or TS_TENANT_GATEWAY_URL, and GATEWAY_ADMIN_KEY)${fallback}`;
      break;
    case S.NO_IDENTITY:
      text = `not read: the compile carries no tenant and user for ${who}, and module frequency is kept per user${fallback}`;
      break;
    case S.READ_FAILED:
      text = `not read: the gateway's module-frequency read failed for ${who} (${prior.error})${fallback}`;
      break;
    default:
      text = `state ${prior.state}${fallback}`;
  }
  return `skill-modular: layer0 person prior: ${text}`;
}

function checkPriorOverride(priorConfig, priorModules, layer1Scores) {
  if (!priorConfig?.override_on_conflicting_message) return false;
  if (!priorModules || priorModules.length === 0) return false;
  const lexical = Object.keys(layer1Scores);
  if (lexical.length === 0) return false;
  if (!priorModules.some(m => lexical.includes(m))) {
    log('info', 'skill-modular: person prior: zero overlap with lexical - prior suppressed (conflicting session type)');
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Dispatcher - 6-layer algorithm (Layer 0 = Person Prior v11.3.0)
// ---------------------------------------------------------------------------

function tokenise(text) {
  return (text || '').toLowerCase().replace(/[^\w\s]/g, ' ').split(/\s+/).filter(Boolean);
}

/**
 * The dispatch constants, named where the code reads them (v13.59.0,
 * WORK-ORDER-2026-12-13-03 amendment 2, R38, C20), so the values in force are
 * reported as read on every compile rather than quoted from DISPATCH_RULES.json.
 * No code reads DISPATCH_RULES.json layer1_scoring, layer2_tag_web,
 * layer3_adjacency or layer5_budget: editing those blocks changes nothing, and
 * each compile names them in dispatch_rules_unread. The values are unchanged
 * from v13.58.0; this release names them and changes none (amendment 2, P6).
 *
 *   guaranteed_seed      the score an always_load, mandatory: true or
 *                        condition-mandatory module enters the candidate map at
 *   lexical_admit        a module's own trigger score that admits it (layer 1)
 *   high_confidence      a module's OWN layer-1 score at or above which it is
 *                        protected; inherited score never protects
 *   tag_web_multiplier   a tag-web arrival's score, times its source's score
 *   co_load_score        an adjacency co_load arrival's score (flat, not a
 *                        multiple of its source)
 *   weak_co_load_score   a weak_co_load arrival's score (flat)
 *   person_prior_score   a person-prior module's score
 *   learned_linkage_score  a learned linkage arrival's score
 */
export const DISPATCH_CONSTANTS = Object.freeze({
  guaranteed_seed: 10,
  lexical_admit: 2,
  high_confidence: 5,
  tag_web_multiplier: 0.5,
  co_load_score: 0.7,
  weak_co_load_score: 0.3,
  person_prior_score: 3.0,
  learned_linkage_score: 0.5,
});

/**
 * The DISPATCH_RULES.json keys the compile reads. Any other top-level key is
 * reported per compile as unread (R31, R32, amendment 2 R38).
 */
export const DISPATCH_RULES_READ_KEYS = Object.freeze(['layer0_mandatory', 'learned_linkages', 'person_prior_config']);

/**
 * The routes by which a module may enter the candidate pool (v13.60.0,
 * WORK-ORDER-2026-12-14-01 R1, R2, Part C; Brian, 2026-12-14: option 1,
 * "association does not admit"). Named so the rule cannot be silently undone:
 * admittingLayerOf reads `admits`, in this order, and nothing else, so a route
 * absent from it can never be reported as the one that admitted a module.
 *
 * Each route is a property of the instruction, of the module, of the person,
 * or a declaration Brian made. Tag web is none of those: it is inferred from a
 * third module's vocabulary, so it is listed under `does_not_admit`. It may
 * still raise the total score of a candidate that one of the six routes
 * admitted (so it still breaks ties in rankForAdmission and still appears in
 * tag_web_sources), but it may not create a candidate. co_load and
 * weak_co_load keep admitting (decision O2): they are declared in a
 * registration, which is a different claim from inference.
 *
 * Changing nothing in DISPATCH_CONSTANTS (P1) and adding no second admission
 * path (P3): the one gate is applyAdmissionGate, called once, in compileSkill,
 * after the candidate map is complete and before layer5Budget.
 */
export const ADMISSION_RULES = Object.freeze({
  rule: 'association does not admit: a module enters the pool only by one of the routes in admits',
  admits: Object.freeze([
    Object.freeze({ route: 'guaranteed', layer: 'layer0', property: 'a declaration about this module', what: 'always_load, mandatory: true, mandatory_for_triggers and DISPATCH_RULES layer0, at guaranteed_seed' }),
    Object.freeze({ route: 'lexical', layer: 'layer1', property: 'evidence about the instruction', what: "the scored text against this module's own triggers, at lexical_admit" }),
    Object.freeze({ route: 'person_prior', layer: 'person_prior', property: 'evidence about this person', what: 'the gateway module frequency for this tenant and user, at person_prior_score' }),
    Object.freeze({ route: 'adjacency', layer: 'layer3', property: 'a declaration in a registration', what: 'co_load (co_load_score) and weak_co_load (weak_co_load_score) of a candidate admitted by layer0, layer1 or person_prior' }),
    Object.freeze({ route: 'requires', layer: 'layer4', property: 'a declaration in a registration', what: 'requires of an admitted candidate, at its score' }),
    Object.freeze({ route: 'learned_linkage', layer: 'learned_linkage', property: 'a declaration by Brian for a named miss', what: 'learned_linkages whose trigger_patterns match the query, at learned_linkage_score' }),
  ]),
  does_not_admit: Object.freeze([
    Object.freeze({ route: 'tag_web', layer: 'layer2', reason: "inference from a third module's vocabulary, not a property of the instruction or of this module: it raises an admitted candidate's score and never creates a candidate" }),
  ]),
  dropped_as: 'association_only',
});

/**
 * The conditions detectTriggerConditions tests, in the order it tests them
 * (R31). There is no session-type detector: DISPATCH_RULES.json
 * session_type_profiles is read by no code.
 */
export const TRIGGER_CONDITIONS = Object.freeze([
  'real_mode', 'ava_trigger', 'writing_task_named_recipient', 'creative_fiction', 'book_reading', 'ava_self_reference', 'humour_production',
]);

/**
 * The book_reading test (v13.61.0, WORK-ORDER-2026-12-14-01 R5; the wording
 * Brian agreed, O1): both a reading-object token and a reading-act token, each
 * matched on word boundaries against the lower-cased query.
 */
export const BOOK_READING_OBJECT_TERMS = Object.freeze(['book', 'books', 'chapter', 'chapters', 'novel', 'novels', 'volume', 'memoir', 'manuscript', 'novella', 'audiobook']);
export const BOOK_READING_ACT_TERMS = Object.freeze(['read', 'reading', 'reread', 're-read', 'listening to', 'finished', 'finishing', 'studying']);
const termAlternation = (terms) => terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')).join('|');
const BOOK_READING_OBJECT = new RegExp(`\\b(?:${termAlternation(BOOK_READING_OBJECT_TERMS)})\\b`);
const BOOK_READING_ACT = new RegExp(`\\b(?:${termAlternation(BOOK_READING_ACT_TERMS)})\\b`);

/**
 * The trigger conditions the query meets, each with the text that met it.
 *
 * v13.60.0 (WORK-ORDER-2026-12-14-01 R4, D2, C6): returns
 * [{ condition, matched }] in TRIGGER_CONDITIONS order, where `matched` is the
 * list of spans of the lower-cased query that satisfied the test (one per
 * clause of a test that needs two). A condition promotes every module in
 * manifest.mandatory_for_triggers.<condition> into the guaranteed set, so a
 * false positive is permanent for the compile; until v13.60.0 neither the
 * log nor the result said which word fired it. v13.60.0 changed what is
 * reported, not what fires. v13.61.0 (R5) tightens book_reading only: a
 * reading object and a reading act, matched [object, act]. The other six
 * tests are the v13.59.0 tests, unchanged.
 *
 * Exported for its unit test; selection reaches it only through compileSkill.
 *
 * @param {string} query
 * @returns {Array<{ condition: string, matched: string[] }>}
 */
export function detectTriggerConditions(query) {
  const q = (query || '').toLowerCase();
  const found = [];
  const fire = (condition, matched) => {
    if (!found.some((f) => f.condition === condition)) found.push({ condition, matched });
  };
  const span = (re) => {
    const m = re.exec(q);
    return m ? m[0] : null;
  };

  // Real mode / Ava trigger: the first clause that holds, in the v13.59.0 order.
  const realSpan = q.includes('[real-mode]') ? '[real-mode]'
    : (span(/\bava[,.]/) || (q.startsWith('hi ava') ? 'hi ava' : null) || (q.includes('ava,') ? 'ava,' : null));
  if (realSpan) {
    fire('real_mode', [realSpan]);
    fire('ava_trigger', [realSpan]);
  }
  // Writing task: both clauses must hold.
  const writeVerb = span(/\b(draft|write|compose|email|letter|linkedin|message|outreach)\b/);
  const writeTo = span(/\bto\b/);
  if (writeVerb && writeTo) fire('writing_task_named_recipient', [writeVerb, writeTo]);
  // Creative fiction
  const fiction = span(/\b(story|fiction|character|scene|novel|narrative|write a)\b/);
  if (fiction) fire('creative_fiction', [fiction]);
  // Book reading. v13.61.0 (WORK-ORDER-2026-12-14-01 R5, wording agreed by
  // Brian, O1): a reading object AND a reading act, each word-bounded; neither
  // alone fires. Until v13.61.0 any one of book, read, novel, chapter, author
  // or reading fired it, so "read the file" promoted every book_reading module
  // into the guaranteed set. "author" is removed: it names a person, not a
  // reading activity. Under-triggering is the safe direction: a reading module
  // that is not promoted is still reachable by its own triggers, whereas a
  // false promotion is guaranteed and cannot be demoted.
  const readingObject = span(BOOK_READING_OBJECT);
  const readingAct = readingObject ? span(BOOK_READING_ACT) : null;
  if (readingObject && readingAct) fire('book_reading', [readingObject, readingAct]);
  // Ava self-reference
  const self = span(/\b(conscious|consciousness|identity|session|memory|inner experience|feel about yourself|who are you|are you)\b/);
  if (self) fire('ava_self_reference', [self]);
  // Humour production
  const humour = span(/\b(joke|punchline|write.*funny|make.*laugh|comedy|humour|humor)\b/);
  if (humour) fire('humour_production', [humour]);

  return found;
}

/**
 * The condition evidence as one log fragment (R4, C6): every condition that
 * fired with the span that fired it, or "none fired". Pure.
 *
 * @param {Array<{ condition: string, matched: string[] }>} evidence
 * @returns {string}
 */
export function conditionEvidenceText(evidence) {
  if (!evidence || !evidence.length) return 'none fired';
  return evidence.map((e) => `${e.condition} on ${e.matched.map((m) => JSON.stringify(m)).join(' + ')}`).join('; ');
}

/**
 * Layer 0: the modules every compile admits before any scoring.
 *
 * v13.56.0 (WORK-ORDER-2026-12-12-06 R6; Brian's ruling A1, 2026-12-13:
 * "Honour it."): an entry-level `"mandatory": true` is now read here, with the
 * same effect as `always_load`: the module is admitted on every compile and is
 * tier 1 in layer5Budget, so the line budget never demotes it. The key that is
 * there is read; nothing is copied into always_load in either manifest
 * (Prohibition 1). Until this release no code read the key, so the eleven
 * registrations carrying it without always_load loaded only when their
 * triggers selected them, and the budget could demote them. Strictly true:
 * a string "true" or any other truthy value is not the key.
 *
 * Exported for the pure test (C8).
 */
export function layer0Mandatory(manifest, dispatchRules, conditions) {
  const mandatorySet = new Set();

  // Always load metas, and (v13.56.0) every registration carrying mandatory: true
  for (const module of manifest.modules || []) {
    if (module.always_load || module.mandatory === true) mandatorySet.add(module.id);
  }

  // Condition-based mandatory
  const mandatoryMap = manifest.mandatory_for_triggers || {};
  for (const condition of conditions) {
    for (const modId of (mandatoryMap[condition] || [])) {
      mandatorySet.add(modId);
    }
  }

  // Dispatch rules layer 0
  for (const rule of (dispatchRules.layer0_mandatory?.rules || [])) {
    const conditionName = rule.trigger_condition || '';
    if (conditions.includes(conditionName)) {
      for (const modId of (rule.mandatory_modules || [])) {
        mandatorySet.add(modId);
      }
    }
  }

  return mandatorySet;
}

/** Compiled keyword patterns for keywordAtTokenBoundary, by keyword (bounded). */
const KEYWORD_PATTERNS = new Map();

/**
 * Whether a keyword occurs in the scored text as a whole token or run of
 * tokens (v13.61.0, WORK-ORDER-2026-12-14-01 R3, D1, C5; from v13.63.0 also
 * phrases and subjects, WORK-ORDER-2026-12-14-02 C-R4): the keyword, matched
 * literally, with no letter, digit or underscore on either side. Until
 * v13.61.0 the test was queryLower.includes(kw), a bare substring, so a keyword
 * "art" scored 2 on "start" and "read" scored 2 on "already" and "thread", and
 * two points is the admission threshold. Multi-word and punctuated keywords
 * ("follow-up", "machine learning", "c++") still match where they stand
 * whole. Compiled patterns are cached by keyword. Pure apart from the cache.
 *
 * @param {string} text  The lower-cased scored text.
 * @param {string} kw    The lower-cased keyword.
 * @returns {boolean}
 */
export function keywordAtTokenBoundary(text, kw) {
  if (!kw) return false;
  let re = KEYWORD_PATTERNS.get(kw);
  if (!re) {
    re = new RegExp(`(?<![\\p{L}\\p{N}_])${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'u');
    if (KEYWORD_PATTERNS.size < 20000) KEYWORD_PATTERNS.set(kw, re);
  }
  return re.test(text);
}

function layer1Score(manifest, query, contextHint) {
  const queryTokens = tokenise(query);
  const hintTokens = tokenise(contextHint);
  const allTokens = [...new Set([...queryTokens, ...hintTokens])];
  const queryLower = (query + ' ' + (contextHint || '')).toLowerCase();
  const scores = {};

  for (const module of manifest.modules || []) {
    if (module.always_load) continue;
    const triggers = module.triggers || {};
    let score = 0;

    // Keyword matching (2 points each). v13.61.0 (R3): a whole token, or the
    // keyword at token boundaries; never a substring of a longer word. A
    // keyword that is not a string scores nothing (until v13.61.0 it threw,
    // failing the compile).
    for (const kw of (triggers.keywords || [])) {
      if (typeof kw !== 'string') continue;
      const k = kw.toLowerCase();
      if (allTokens.includes(k) || keywordAtTokenBoundary(queryLower, k)) {
        score += 2;
      }
    }

    // Phrase matching (3 points each). v13.63.0 (WORK-ORDER-2026-12-14-02
    // C-R4): at token boundaries, with the keywords' non-string guard. Until
    // v13.63.0 a phrase was a bare substring, so a one-word phrase "art"
    // scored 3 on "start", over the admission threshold on its own, where the
    // keyword "art" scored 0. A phrase still matches across punctuation it
    // contains; it no longer matches inside a longer word, so "quarterly
    // report" does not score on "quarterly reports".
    for (const phrase of (triggers.phrases || [])) {
      if (typeof phrase !== 'string') continue;
      if (keywordAtTokenBoundary(queryLower, phrase.toLowerCase())) {
        score += 3;
      }
    }

    // Regex matching (1 point each)
    for (const pattern of (triggers.regex || [])) {
      try {
        if (new RegExp(pattern, 'i').test(queryLower)) score += 1;
      } catch { /* invalid regex, skip */ }
    }

    // Subject domain matching (1 point each). v13.63.0 (C-R4): at token
    // boundaries, with the same non-string guard (it threw before).
    for (const subject of (triggers.subjects || [])) {
      if (typeof subject !== 'string') continue;
      if (keywordAtTokenBoundary(queryLower, subject.toLowerCase())) score += 1;
    }

    if (score >= DISPATCH_CONSTANTS.lexical_admit) {
      scores[module.id] = { score, highConfidence: score >= DISPATCH_CONSTANTS.high_confidence };
    }
  }

  return scores;
}

/**
 * Record one contribution to an arriving module (amendment 2 R39). Keeps the
 * highest contribution per source module, so a module reached from one source
 * through several tags is listed once.
 */
function recordSource(sources, id, from, contribution, extra = {}) {
  const list = sources[id] || (sources[id] = []);
  const at = list.findIndex((e) => e.from === from);
  const entry = { from, contribution: Math.round(contribution * 1000) / 1000, ...extra };
  if (at === -1) list.push(entry);
  else if (entry.contribution > list[at].contribution) list[at] = entry;
}

// v13.51.0 (WORK-ORDER-2026-12-02-04 F2): exported for its unit test only; selection
// still reaches it solely through compileSkill.
/**
 * Layer 2 (tag web). v13.59.0 (amendment 2 R39): when `sources` is given,
 * every contribution is recorded there by arriving module id, as
 * { from, contribution } with the highest contribution per source, without
 * changing what is added or at what score.
 *
 * @param {object} manifest
 * @param {Object<string, number>} candidates
 * @param {Object<string, Array>|null} [sources]
 * @returns {Object<string, number>}
 */
export function layer2TagWeb(manifest, candidates, sources = null) {
  const tagWeb = manifest.tag_web || {};
  const moduleMap = {};
  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;

  const additions = {};

  // v13.51.0 (WORK-ORDER-2026-12-02-04 F2): candidateMap values are numbers
  // (compileSkill maps layer1 to v.score), so the value is bound directly. The
  // earlier destructuring of { score } from a number gave undefined, and every
  // module tag-web added carried NaN. Which modules are added is unchanged: the
  // keys never depended on the value, and nothing downstream selects on it.
  for (const [modId, score] of Object.entries(candidates)) {
    const module = moduleMap[modId];
    if (!module) continue;

    // Find tags this module's triggers contain
    const moduleTriggerText = JSON.stringify(module.triggers || {}).toLowerCase();

    for (const [tag, keywords] of Object.entries(tagWeb)) {
      const tagHitsInModule = keywords.some(kw => moduleTriggerText.includes(kw));
      if (!tagHitsInModule) continue;

      // Find other modules that also have this tag's keywords
      for (const otherModule of (manifest.modules || [])) {
        if (candidates[otherModule.id] || additions[otherModule.id] || otherModule.always_load) continue;
        const otherTriggerText = JSON.stringify(otherModule.triggers || {}).toLowerCase();
        const tagHitsInOther = keywords.some(kw => otherTriggerText.includes(kw));
        if (tagHitsInOther) {
          const contribution = score * DISPATCH_CONSTANTS.tag_web_multiplier;
          additions[otherModule.id] = Math.max(
            additions[otherModule.id] || 0,
            contribution
          );
          if (sources) recordSource(sources, otherModule.id, modId, contribution, { tag });
        }
      }
    }
  }

  return additions;
}

function layer3Adjacency(manifest, candidateIds, sources = null) {
  const moduleMap = {};
  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;
  const additions = {};

  for (const modId of candidateIds) {
    const module = moduleMap[modId];
    if (!module) continue;
    const adj = module.adjacency || {};
    const coLoad = adj.co_load || [];
    const weakCoLoad = adj.weak_co_load || [];

    // co_load at a flat 0.7 and weak_co_load at a flat 0.3: neither is a
    // multiple of the originating score (v13.59.0: the comment said "of
    // originating score", which the code never did).
    for (const id of coLoad) {
      if (!candidateIds.includes(id)) {
        additions[id] = Math.max(additions[id] || 0, DISPATCH_CONSTANTS.co_load_score);
        if (sources) recordSource(sources, id, modId, DISPATCH_CONSTANTS.co_load_score, { kind: 'co_load' });
      }
    }
    for (const id of weakCoLoad) {
      if (!candidateIds.includes(id)) {
        additions[id] = Math.max(additions[id] || 0, DISPATCH_CONSTANTS.weak_co_load_score);
        if (sources) recordSource(sources, id, modId, DISPATCH_CONSTANTS.weak_co_load_score, { kind: 'weak_co_load' });
      }
    }
  }

  return additions;
}

function layer4Dependencies(manifest, candidateMap, sources = null) {
  const moduleMap = {};
  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;
  const additions = {};

  for (const [modId, score] of Object.entries(candidateMap)) {
    const module = moduleMap[modId];
    if (!module) continue;
    for (const reqId of (module.requires || [])) {
      const currentScore = candidateMap[reqId] || additions[reqId] || 0;
      additions[reqId] = Math.max(currentScore, score);
      if (sources) recordSource(sources, reqId, modId, score, { kind: 'requires' });
    }
  }

  return additions;
}

/**
 * The tokens the ceiling charges for one candidate: its measured file, plus
 * the two-character separator the assembly puts before it, on DeepSeek's
 * ratio (skill-occupancy.js chargeTokens). v13.59.0 (WORK-ORDER-2026-12-13-03
 * R2 route (b), R11): this replaces the line charge. A module whose file was
 * not measured is charged 0, because it is not assembled either: the compile
 * cannot load a file it cannot read, and budget_fallbacks names it.
 *
 * @param {object|undefined} module A merged manifest entry, after hydrateLineCounts.
 * @returns {number}
 */
export function moduleTokenCharge(module) {
  const chars = Number(module?.chars_measured);
  return Number.isFinite(chars) && chars > 0 ? chargeTokens(chars + 2) : 0;
}

/**
 * Rank the unprotected candidates for admission, most relevant first (R6).
 *
 * v13.59.0 (WORK-ORDER-2026-12-13-03 R6; Brian, 2026-12-13: "Earned, then
 * total"): by the module's OWN layer-1 score (earned from its triggers),
 * then by its total candidate score (earned plus anything inherited from
 * another module's tag web, adjacency, dependency or linkage), then by
 * candidate order. Until v13.59.0 there was no sort: candidates were admitted
 * in candidate order (lexical, then tag web, adjacency, dependencies, learned
 * linkages) while they fitted, so which survived was decided by fit, not
 * relevance. Ranking by the total alone would put a module that inherited 5
 * from a guaranteed module's tag web ahead of one that matched the
 * instruction at 2 to 4; ranking by earned score first keeps the instruction's
 * own matches ahead, as candidate order happened to. Pure.
 *
 * @param {string[]} ids            Unprotected candidates, in candidate order.
 * @param {Object<string, number>} earned  id -> own layer-1 score (absent: 0).
 * @param {Object<string, number>} total   id -> candidate score.
 * @returns {string[]}
 */
export function rankForAdmission(ids, earned, total) {
  const at = new Map(ids.map((id, i) => [id, i]));
  return [...ids].sort((a, b) => ((earned[b] || 0) - (earned[a] || 0))
    || ((total[b] || 0) - (total[a] || 0))
    || (at.get(a) - at.get(b)));
}

/** How cacheOrder orders: stated in the compile's reply. */
export const CACHE_ORDER_KEY = 'every-compile modules first, then the rest; each group by module id, compared by UTF-16 code unit';

/**
 * The order the loaded modules are assembled in (v13.74.0, WORK-ORDER-2026-12-21-01
 * Part E item 5). A stable key and nothing else: the same ids in any order
 * give the same result. The comparison is by code unit, not localeCompare,
 * whose order depends on the runtime's locale data. Duplicates are kept once.
 * Pure.
 *
 * @param {string[]} ids
 * @param {Set<string>} everyCompile  Modules admitted on every compile.
 * @returns {string[]}
 */
export function cacheOrder(ids, everyCompile = new Set()) {
  const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const unique = [...new Set(ids)];
  return [...unique.filter((id) => everyCompile.has(id)).sort(byId), ...unique.filter((id) => !everyCompile.has(id)).sort(byId)];
}

/**
 * Layer 6: the token ceiling (v13.59.0, WORK-ORDER-2026-12-13-03 Parts C, D).
 *
 * The only ceiling. CORE, PERSONALITY and the self-check (`fixed`) are charged
 * first; the specialists' allowance is the ceiling less that. Protected
 * candidates (always_load, mandatory: true or condition-mandatory, own
 * layer-1 score at or above high_confidence, then the person prior) are
 * admitted whatever they cost. The rest are admitted in rankForAdmission order
 * while they fit, and a candidate that does not fit is demoted and the next
 * one tried. No line figure is read: MANIFEST.json budget.max_compiled_lines,
 * core_reserve_lines and frame_lane_lines are not read by any admission path
 * from this release (R2, R5; P4: the comparison is deleted with the read).
 *
 * The returned order is the assembly order and is the order before v13.59.0:
 * all candidates in candidate order when everything fits; otherwise the
 * protected tiers, then the admitted rest in candidate order. Only the choice
 * of which to demote is ranked.
 *
 * @returns {{ admitted: string[], demoted: Array<object>, used: number, allowance: number, fixed: number, protected: Object<string,string> }}
 */
export function layer5Budget({ candidates, moduleMap, mandatorySet, highConfidenceSet, priorSet = new Set(), alwaysLoadSet = new Set(), earned = {}, total = {}, cap, fixed = 0 }) {
  const allowance = Math.max(0, cap - fixed);
  const charge = (id) => (id === SELF_CHECK_ID ? 0 : moduleTokenCharge(moduleMap[id]));
  const protectedRule = {};
  for (const id of candidates) {
    if (alwaysLoadSet.has(id)) protectedRule[id] = 'always_load';
    else if (mandatorySet.has(id)) protectedRule[id] = 'mandatory';
    else if (highConfidenceSet.has(id)) protectedRule[id] = 'high_confidence';
    else if (priorSet.has(id)) protectedRule[id] = 'person_prior';
  }
  const totalCharge = candidates.reduce((n, id) => n + charge(id), 0);
  if (totalCharge <= allowance) return { admitted: [...candidates], demoted: [], used: totalCharge, allowance, fixed, protected: protectedRule };

  const tier1 = candidates.filter((id) => protectedRule[id] && protectedRule[id] !== 'person_prior');
  const tier2 = candidates.filter((id) => protectedRule[id] === 'person_prior');
  const rest = candidates.filter((id) => !protectedRule[id]);
  let used = [...tier1, ...tier2].reduce((n, id) => n + charge(id), 0);
  const keep = new Set();
  const demoted = [];
  for (const id of rankForAdmission(rest, earned, total)) {
    const c = charge(id);
    if (used + c <= allowance) {
      keep.add(id);
      used += c;
    } else {
      const d = { id, ceiling: 'tokens', score_earned: earned[id] || 0, score_total: total[id] || 0, charge_tokens: c, used_tokens: used, allowance_tokens: allowance };
      demoted.push(d);
      // R36: the reason in data, one line per module.
      log('info', `skill-modular: demoted ${id} ${JSON.stringify(d)}`);
    }
  }
  return { admitted: [...tier1, ...tier2, ...rest.filter((id) => keep.has(id))], demoted, used, allowance, fixed, protected: protectedRule };
}

/**
 * Learned linkages. v13.59.0 (R30): returns the rules that fired as well as
 * the modules they added, so the compile can write each fire to
 * DISPATCH_RULES.json (recordLinkageFires). Until v13.59.0 a fire was logged
 * and never counted, which is why every fire_count read 0.
 *
 * @returns {{ additions: string[], fired: Array<{ id: string, module: string }> }}
 */
function applyLearnedLinkages(dispatchRules, query, candidates) {
  const additions = [];
  const fired = [];
  for (const rule of (dispatchRules.learned_linkages?.rules || [])) {
    if (rule.confidence < 0.3) continue; // below threshold, skip
    const queryLower = (query || '').toLowerCase();
    const triggered = (rule.trigger_patterns || []).some(p => queryLower.includes(p.toLowerCase()));
    if (triggered && !candidates.includes(rule.module_to_add)) {
      additions.push(rule.module_to_add);
      fired.push({ id: rule.id, module: rule.module_to_add });
      log('info', `skill-modular: learned linkage fired: ${rule.id} -> ${rule.module_to_add}`);
    }
  }
  return { additions, fired };
}

/**
 * Measure every module's file, into `line_count_measured` and (v13.59.0)
 * `chars_measured`.
 *
 * v13.59.0 (WORK-ORDER-2026-12-13-03 R2, R11): the token ceiling charges
 * chars_measured (moduleTokenCharge); no line figure is charged, so
 * line_count_measured is a measurement only. A module this cannot measure is
 * charged nothing and is named in budget_fallbacks, because the compile cannot
 * assemble a file it cannot read. The history below is v13.18.0 to v13.58.0,
 * when the line budget charged these counts.
 *
 * v13.57.0 (WORK-ORDER-2026-12-13-01 R5): until this release only the modules
 * with no stated figure were measured, into `line_count`, and the budget read
 * the stated estimate first. Now every module with a readable file is measured
 * and budgetLines charges the measurement first. Where the text below speaks
 * of the old short-circuit or of `line_count`, it describes v13.18.0 to
 * v13.56.0; the cost now is one memoised stat per module per compile after the
 * first read, with the skill file cache enabled.
 *
 * Fix 2, Compile Budget Code Guard (v13.18.0).
 *
 * ── The failure this makes structurally impossible ───────────────────────
 *
 * The budget arithmetic reads `line_count_estimate || line_count || 20`. That
 * fallthrough is a reasonable default for one unmeasured module; it is a
 * disaster when EVERY module falls through, because the budget then believes a
 * 4,000-line skill is 20 lines per entry and admits far more than it can carry.
 *
 * A manifest that was regenerated, hand-edited, or written by a tool that did
 * not know about the field produces exactly that state, and produces it
 * silently -- nothing in the compile looks wrong, the skill is simply too big.
 *
 * The data repair fixes today's manifests. This measures anything that arrives
 * unmeasured tomorrow, so the budget is sized from what will actually be
 * concatenated rather than from a placeholder.
 *
 * ── Why it costs nothing in the healthy case ─────────────────────────────
 *
 * A no-op the moment a manifest carries counts, which is the normal state after
 * repair: the loop short-circuits on the first condition and touches no disk.
 * Only entries actually missing data are read, once each per compile.
 *
 * ── Why a missing file is left alone rather than zeroed ──────────────────
 *
 * Writing 0 would make the module free, and a free module is always selectable
 * -- the budget would admit it ahead of modules that honestly declared their
 * size. Leaving it untouched keeps the existing default-20 fallthrough, so the
 * module stays selectable at a conservative estimate, and the log line is what
 * tells the operator the manifest needs repairing.
 *
 * Exported so the guard can be tested directly. `compileSkill` is internal, and
 * a guard that can only be exercised through a full compile is a guard whose
 * regressions are found in production.
 *
 * @param {object} manifest The merged manifest; modules are mutated in place.
 * @param {object} paths From getModularPaths().
 * @returns {{ measured: number, unmeasured: string[] }}
 */
export function hydrateLineCounts(manifest, paths) {
  const unmeasured = [];
  // v13.58.0 (WORK-ORDER-2026-12-13-02 R4): the same misses, structured, so
  // the compile can name in its answer which charges fell back and why.
  const unmeasuredDetail = [];
  const miss = (m, why) => {
    unmeasured.push(`${m.id || m.path} (${why})`);
    unmeasuredDetail.push({ id: m.id ? String(m.id) : null, path: m.path, why });
  };
  let measured = 0;

  // v13.57.0 (WORK-ORDER-2026-12-13-01 R5): every entry with a path is
  // measured, including the ones that state line_count_estimate or
  // line_count, and the measurement is written to line_count_measured, which
  // the v13.57.0 to v13.58.0 line budget charged first (v13.59.0: the token
  // ceiling charges chars_measured). A stated figure is kept as written and is
  // not charged. The read is memoised by mtime and size
  // (cachedLineCount), so with the skill file cache enabled (the default) a
  // compile after the first costs a stat per module, not a read.
  for (const m of (manifest && manifest.modules) || []) {
    if (!m || !m.path) continue;

    const modulePath = paths.avaDir + m.path;
    if (existsSync(modulePath)) {
      try {
        // The dominant cost before v13.20.0: a full read of EVERY module on
        // every compile, before any module had been selected, purely to feed
        // the budget. Now memoised per mtime.
        const count = cachedLineCount(modulePath, countLines);
        if (count > 0) {
          m.line_count_measured = count;
          // v13.59.0 (R2, R11): the characters the token ceiling charges, from
          // the same cached read (cachedLineCount reads through cachedReadFile).
          m.chars_measured = cachedReadFile(modulePath).length;
          measured += 1;
        } else {
          // NOT written as 0. A zero-cost module is always selectable, so the
          // budget would admit an empty file ahead of modules that honestly
          // declared their size. Left unmeasured, it takes the default and is
          // reported -- an empty module file is a manifest problem either way.
          miss(m, 'file is empty');
        }
      } catch (err) {
        // A read failure is the same situation as a missing file: no measurement
        // is available, so the default applies and the operator is told. It must
        // not abort the compile -- one unreadable module would cost the session
        // its entire skill.
        miss(m, `unreadable: ${err.message}`);
      }
    } else {
      miss(m, 'file missing');
    }
  }

  if (unmeasured.length) {
    log('warn', `compileSkill: ${unmeasured.length} module(s) could not be measured, so the budget `
      + `charges the manifest's stated figure or the default for them: ${unmeasured.join(', ')}`);
  }

  return { measured, unmeasured, unmeasuredDetail };
}

/**
 * The candidates the ceiling charged nothing because their file was not
 * measured: one entry each, with why (v13.58.0 R4, re-based on tokens in
 * v13.59.0). Such a module is not assembled either. Pure.
 *
 * @param {string[]} candidateIds
 * @param {object} moduleMap       id -> merged manifest entry.
 * @param {Array<{id:string, why:string}>} unmeasuredDetail  hydrateLineCounts().unmeasuredDetail.
 * @returns {Array<{id:string, charged_tokens:number, why:string}>}
 */
export function budgetFallbacks(candidateIds, moduleMap, unmeasuredDetail = []) {
  const whyOf = new Map();
  for (const u of unmeasuredDetail) if (u && u.id && !whyOf.has(u.id)) whyOf.set(u.id, u.why);
  const out = [];
  for (const id of candidateIds) {
    if (id === SELF_CHECK_ID) continue;
    const m = moduleMap[id];
    if (moduleTokenCharge(m) > 0) continue;
    out.push({ id, charged_tokens: 0,
      why: whyOf.get(id) || (m && m.path ? 'not measured' : (m ? 'no path in the registration' : 'not registered in the merged manifest')) });
  }
  return out;
}

/**
 * The scored text, its length and its sha256 (R25, amendment 2 R39). This is
 * exactly what layer1Score matches triggers against: the query and the
 * context hint joined by one space. Pure.
 *
 * @param {string} query
 * @param {string} contextHint
 * @returns {{ chars: number, sha256: string, query_chars: number, context_hint_chars: number }}
 */
export function scoredTextOf(query, contextHint) {
  const text = `${query || ''} ${contextHint || ''}`;
  return { chars: text.length, sha256: createHash('sha256').update(text, 'utf8').digest('hex'), query_chars: String(query || '').length, context_hint_chars: String(contextHint || '').length };
}

/**
 * The admitting layer, by the dispatcher's own layer numbering (amendment 2
 * R39): the first route in ADMISSION_RULES.admits that reached the module.
 *
 * v13.60.0 (WORK-ORDER-2026-12-14-01 R2): read from ADMISSION_RULES, so the
 * order and the membership are the named rule's: layer0, layer1, person_prior,
 * layer3, layer4, learned_linkage. Tag web (layer2) is not an admitting route
 * and is never returned. A module no admitting route reached returns null:
 * it was not admitted (applyAdmissionGate drops it as association_only).
 *
 * `sets` maps each admitting layer name to a Set or an object keyed by id.
 * Exported for its unit test. Pure.
 *
 * @param {string} id
 * @param {Object<string, Set<string>|Object<string, *>>} sets
 * @returns {string|null}
 */
export function admittingLayerOf(id, sets) {
  for (const { layer } of ADMISSION_RULES.admits) {
    const set = sets[layer];
    if (!set) continue;
    if (set instanceof Set ? set.has(id) : Object.prototype.hasOwnProperty.call(set, id)) return layer;
  }
  return null;
}

/**
 * The admission gate (v13.60.0, WORK-ORDER-2026-12-14-01 R1, C2, C3): the one
 * place a candidate is admitted or refused on its route.
 *
 * `candidates` is the candidate map built by the admitting routes only
 * (layer0, layer1, person_prior, layer3, layer4, learned_linkage), with layer 3,
 * layer 4 and the learned linkages run over it: tag web arrivals were never
 * merged into it, so none of them seeded an adjacency, a dependency or a
 * linkage. `tagWeb` is layer2TagWeb's result over the same layer0, layer1 and
 * person-prior candidates it has always run over.
 *
 * Each tag web arrival is then either
 *   raised:  already a candidate by an admitting route, so its total becomes
 *            the larger of the two scores (tag web still breaks ties); or
 *   dropped: reached by tag web alone, so it is not a candidate. It is
 *            reported as dropped_as association_only, with its contributions.
 *
 * The candidate map is not mutated; the returned scores are. Order is kept:
 * raised modules keep their place, dropped ones never had one. Pure.
 *
 * @param {Object<string, number>} candidates  id -> score, admitting routes only.
 * @param {Object<string, number>} tagWeb      id -> tag web score.
 * @returns {{ scores: Object<string, number>, dropped: string[], raised: string[] }}
 */
// ---------------------------------------------------------------------------
// Module access filter  (v13.66.0, WORK-ORDER-2026-12-14-05)
//
// The one implementation of the module access rule. compileSkill,
// skill_recompile (through compileSkill) and skill_load_specialist all call it
// (R4, P2). Until 13.65.0 the rule lived inline in compileSkill, after the
// budget, and the two explicit-load tools applied none: a restricted user's
// model could name any module to skill_load_specialist, and skill_recompile
// always compiled at full.
//
// The category lists are unchanged (P3). What changed:
//   B1 (R6)  a module whose path cannot be resolved was KEPT at every level;
//            it is now hidden at standard and restricted. A module the filter
//            cannot classify is a module it cannot clear.
//   B2 (R7, Brian's O1 ruling "Keep today's directions, stated")  the
//            direction for a category on neither list is now a stated value
//            (UNLISTED_CATEGORY_DEFAULT), not an accident of which list a
//            category falls outside: visible at standard, hidden at restricted.
//   An access level other than the three is hidden at everything but the
//   self-check (until 13.65.0 an unknown level saw every module). The
//   gateway's schema allows only the three (db.js CHECK), so no user's
//   compile changes by this.
// ---------------------------------------------------------------------------

/** The access levels, as the gateway stores them (same enum as skill_compile). */
export const MODULE_ACCESS_LEVELS = Object.freeze(['full', 'standard', 'restricted']);

/** Categories hidden at standard (unchanged from before 13.66.0). */
export const STANDARD_BLOCKED_PREFIXES = Object.freeze([
  'modules/code-integrity/',
  'modules/code-syntax/',
  'modules/skill-creator/',
  'modules/appforge/',
]);

/** The only categories visible at restricted (13.67.0, A2: frontier corrected, selfgov added). */
export const RESTRICTED_ALLOWED_PREFIXES = Object.freeze([
  'modules/philosophy/',
  'modules/alignment/',
  'modules/self-governance/',
  // v13.67.0 (WO-2026-12-14-05 Amendment 1, A2, Brian's ruling "Keep it and
  // add selfgov"): 'modules/frontier/' matched no directory and is corrected
  // to 'modules/frontiers-emotional/', where its modules are registered.
  // 'modules/self-governance/' is a real directory (5 modules) and stays;
  // 'modules/selfgov/' is a second self-governance directory (6 modules,
  // MANIFEST_APPEND.json), added beside it.
  'modules/selfgov/',
  'modules/frontiers-emotional/',
  'modules/existential/',
  'modules/voice/',
  'modules/writing/',
  'modules/reading/',
  'modules/humour/',
  'modules/meta/',
  'modules/anti-patterns/',
  'modules/tutor/',
  'modules/ifa-arc/',
]);

/** R7: the stated default for a category on neither list (O1: today's directions). */
export const UNLISTED_CATEGORY_DEFAULT = Object.freeze({ standard: 'visible', restricted: 'hidden' });

/** R7: the direction in one sentence, carried in the tool descriptions. */
export const MODULE_ACCESS_DIRECTION =
  'A module in a category on neither access list is visible at "standard" and hidden at "restricted", '
  + 'a module whose path cannot be resolved is hidden at both, and "full" sees every module.';

/**
 * Whether a module is visible at an access level, and why.
 *
 * v13.67.0 (WO-2026-12-14-05 Amendment 1, A1-R2): decided from the path the
 * caller's loader resolves for the module, passed in, rather than from a
 * manifest entry: compileSkill passes resolveModulePath's resolved_path (the
 * file it assembles), skill_load_specialist the path of the entry it loads.
 * The filter and the loader therefore answer the same question by
 * construction. A path-less fragment registration whose file exists has its
 * path inferred when the manifest is merged (inferModulePath), so it resolves
 * and is classified by that path.
 *
 * @param {string} id
 * @param {string|null|undefined} resolvedPath  The avaDir-relative path the loader would read, or null.
 * @param {string} level
 * @returns {{ visible: boolean, reason: string }}  reason is one of: full, self_check,
 *   unknown_level, no_path, blocked_prefix, unlisted_default, allowed_prefix.
 */
export function moduleAccessDecision(id, resolvedPath, level) {
  if (level === 'full') return { visible: true, reason: 'full' };
  if (id === SELF_CHECK_ID) return { visible: true, reason: 'self_check' };
  if (level !== 'standard' && level !== 'restricted') return { visible: false, reason: 'unknown_level' };
  const path = typeof resolvedPath === 'string' ? resolvedPath.trim().toLowerCase() : '';
  if (!path) return { visible: false, reason: 'no_path' };
  if (level === 'standard') {
    if (STANDARD_BLOCKED_PREFIXES.some((prefix) => path.startsWith(prefix))) return { visible: false, reason: 'blocked_prefix' };
    return { visible: UNLISTED_CATEGORY_DEFAULT.standard === 'visible', reason: 'unlisted_default' };
  }
  if (RESTRICTED_ALLOWED_PREFIXES.some((prefix) => path.startsWith(prefix))) return { visible: true, reason: 'allowed_prefix' };
  return { visible: UNLISTED_CATEGORY_DEFAULT.restricted === 'visible', reason: 'unlisted_default' };
}

/**
 * Apply the access rule to a list of module ids, keeping their order.
 *
 * @param {string[]} ids
 * @param {(id: string) => (string|null)} resolvePath  The loader's resolution
 *   (v13.67.0, A1-R2; it was the compile's moduleMap until 13.66.0).
 * @param {string} level
 * @returns {{ kept: string[], removed: Array<{ id: string, reason: string }> }}
 */
export function filterModuleAccess(ids, resolvePath, level) {
  const kept = [];
  const removed = [];
  for (const id of ids || []) {
    const decision = moduleAccessDecision(id, typeof resolvePath === 'function' ? resolvePath(id) : null, level);
    if (decision.visible) kept.push(id);
    else removed.push({ id, reason: decision.reason });
  }
  return { kept, removed };
}

/**
 * The access level an explicit-load tool call runs at (R2, R3, R10, P4).
 *
 * A call that came through the gateway's proxy carries `context` (tenant and
 * user). On that path the level is context.module_access_level, which only
 * the gateway writes; a level in the tool arguments is the model's and is
 * ignored, and a proxied call with no level is REFUSED, never defaulted. A
 * call with no context is a direct MCP call by the connector's owner; there
 * the argument is read and its absence means "full", as skill_compile's does.
 *
 * @param {object} args
 * @param {object|null} context
 * @param {string} tool  For the refusal text.
 * @returns {{ level: string, proxied: boolean } | { refusal: object }}
 */
export function explicitLoadAccessLevel(args, context, tool) {
  const proxied = !!(context && (context.tenant_id || context.user_id));
  const raw = proxied ? context.module_access_level : (args ? args.module_access_level : undefined);
  if (proxied && (raw === undefined || raw === null || raw === '')) {
    log('warn', `${tool}: refused: a proxied call carried no module_access_level (tenant=${context.tenant_id || '?'} user=${context.user_id || '?'})`);
    return { refusal: { error: `${tool} was called through the gateway without an access level and was refused, not defaulted.`,
      code: 'MODULE_ACCESS_LEVEL_REQUIRED' } };
  }
  const level = raw === undefined || raw === null || raw === '' ? 'full' : String(raw).trim();
  if (!MODULE_ACCESS_LEVELS.includes(level)) {
    log('warn', `${tool}: refused: module_access_level "${level}" is not one of ${MODULE_ACCESS_LEVELS.join(', ')}`);
    return { refusal: { error: `module_access_level must be one of ${MODULE_ACCESS_LEVELS.join(', ')}.`, code: 'MODULE_ACCESS_LEVEL_INVALID' } };
  }
  return { level, proxied };
}

export function applyAdmissionGate(candidates, tagWeb) {
  const scores = { ...candidates };
  const dropped = [];
  const raised = [];
  for (const [id, score] of Object.entries(tagWeb || {})) {
    if (Object.prototype.hasOwnProperty.call(scores, id)) {
      if (score > scores[id]) scores[id] = score;
      raised.push(id);
    } else {
      dropped.push(id);
    }
  }
  return { scores, dropped, raised };
}

function compileSkill(query, contextHint, paths, personPrior = null, moduleAccessLevel = 'full') {
  // v13.62.0 (WORK-ORDER-2026-12-14-02 D-R3): wall time, measured, not optimised.
  const compileStartedAt = process.hrtime.bigint();
  let notReachedMeasureMs = 0;
  // v12.21.0: MANIFEST.json + MANIFEST_APPEND.json + references/manifest/*.json
  // fragments merged through the shared loader. APPEND semantics are
  // byte-for-byte the previous inline block; the fragment layer is the
  // structural fix for modules that were written to disk but never made it
  // into MANIFEST.json (2026-07-21 travel-module failure) — module_write now
  // registers a fragment and this merge makes it live at compile time with no
  // manifest_rebuild.py step.
  const merged = loadMergedManifest(paths, readJsonFile);
  const manifest = merged.manifest;

  // v13.59.0: lines and characters measured from every module's file; the
  // token ceiling charges the characters.
  const lineCounts = hydrateLineCounts(manifest, paths);

  const dispatchRules = readJsonFile(paths.dispatchRulesFile, { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } });
  // v13.59.0 (R31, R32, amendment 2 R38): every top-level key no code reads.
  const dispatchRulesUnread = Object.keys(dispatchRules).filter((k) => !DISPATCH_RULES_READ_KEYS.includes(k)).sort();

  // v12.21.0: fragment dispatch_rules feed learned linkages IN MEMORY for this
  // compile (flattened to the string-array trigger_patterns shape that
  // applyLearnedLinkages consumes — the fragment's object shape would silently
  // never fire). DISPATCH_RULES.json on disk is not modified; fragments remain
  // the single source of truth for their own rules.
  const fragmentRuleIds = new Set();
  if (merged.fragmentLinkages.length) {
    if (!dispatchRules.learned_linkages) dispatchRules.learned_linkages = { rules: [] };
    if (!Array.isArray(dispatchRules.learned_linkages.rules)) dispatchRules.learned_linkages.rules = [];
    const existingRuleIds = new Set(dispatchRules.learned_linkages.rules.map(r => r && r.id));
    const newLinkages = merged.fragmentLinkages.filter(r => !existingRuleIds.has(r.id));
    if (newLinkages.length) {
      dispatchRules.learned_linkages.rules = [...dispatchRules.learned_linkages.rules, ...newLinkages];
      for (const r of newLinkages) fragmentRuleIds.add(r.id);
      log('info', `compileSkill: ${newLinkages.length} fragment dispatch rule(s) active: ${newLinkages.map(r => r.id).join(', ')}`);
    }
  }

  // Read CORE
  const core = existsSync(paths.coreFile) ? cachedReadFile(paths.coreFile) : '';

  // Detect trigger conditions. v13.59.0 (R31): the line names what was tested
  // and against what. There is no session-type detector.
  // v13.60.0 (R4, C6): each condition that fired is logged with the span of
  // the query that fired it, or the line says none fired.
  const conditionEvidence = detectTriggerConditions(query);
  const conditions = conditionEvidence.map((e) => e.condition);
  log('info', `skill-modular: conditions detected: ${conditionEvidenceText(conditionEvidence)} (tested against the query, ${String(query || '').length} characters: `
    + `${TRIGGER_CONDITIONS.join(', ')}; no session-type detector exists, and DISPATCH_RULES.json session_type_profiles is read by no code)`);

  // Person prior boosting set
  const priorBoostSet   = personPrior?.boostSet    || new Set();
  const priorModuleList = personPrior?.priorModules || [];
  const priorActive     = personPrior?.active       || false;

  // Layer 1 - mandatory
  const mandatorySet = layer0Mandatory(manifest, dispatchRules, conditions);
  log('info', `skill-modular: layer1 mandatory: ${[...mandatorySet].join(', ')}`);

  // Layer 2 - lexical scoring
  const layer1Scores = layer1Score(manifest, query, contextHint);
  const highConfidenceSet = new Set(
    Object.entries(layer1Scores).filter(([, v]) => v.highConfidence).map(([id]) => id)
  );
  const candidateMap = Object.fromEntries(Object.entries(layer1Scores).map(([id, v]) => [id, v.score]));

  // Add mandatory to candidate map
  for (const id of mandatorySet) {
    candidateMap[id] = Math.max(candidateMap[id] || 0, DISPATCH_CONSTANTS.guaranteed_seed);
  }

  // Layer 0 injection: apply person prior AFTER lexical scoring.
  // Override check: zero overlap with lexical candidates suppresses prior.
  // v13.59.0 (C10): what was injected is reported on the one Layer 0 line.
  const priorCfg      = dispatchRules.person_prior_config || {};
  const priorOverride = checkPriorOverride(priorCfg, priorModuleList, layer1Scores);
  const activePriorSet = priorOverride ? new Set() : priorBoostSet;
  const injectedPrior = new Set();

  if (priorActive && !priorOverride) {
    for (const id of activePriorSet) {
      if (!mandatorySet.has(id)) {
        candidateMap[id] = Math.max(candidateMap[id] || 0, DISPATCH_CONSTANTS.person_prior_score); // above tag-web, below mandatory
        injectedPrior.add(id);
      }
    }
  }

  // Layer 3 - tag web. v13.59.0 (amendment 2 R39): each arrival's sources recorded.
  // v13.60.0 (WORK-ORDER-2026-12-14-01 R1, ADMISSION_RULES): computed from the
  // same candidates as before, and NOT merged into the candidate map. Until
  // v13.60.0 every arrival was merged here at any score (a guaranteed module's
  // seed of 10 times 0.5 put its neighbours on the protection threshold), and
  // each became a source for adjacency, dependencies and learned linkages
  // below, so the pool was the closure of everything connected to anything
  // admitted. applyAdmissionGate settles each arrival after the map is complete.
  const tagSources = {};
  const layer2 = layer2TagWeb(manifest, candidateMap, tagSources);
  // Measurement only (P6): the map the association layers start from, so the
  // modules the dropped arrivals would have pulled in can be named below.
  const preAssociation = { ...candidateMap };

  // Layer 4 - adjacency
  const adjacencySources = {};
  const layer3 = layer3Adjacency(manifest, Object.keys(candidateMap), adjacencySources);
  for (const [id, score] of Object.entries(layer3)) {
    candidateMap[id] = Math.max(candidateMap[id] || 0, score);
  }

  // Layer 5 - dependencies
  const dependencySources = {};
  const layer4 = layer4Dependencies(manifest, candidateMap, dependencySources);
  for (const [id, score] of Object.entries(layer4)) {
    candidateMap[id] = Math.max(candidateMap[id] || 0, score);
  }

  // Apply learned linkages
  const learned = applyLearnedLinkages(dispatchRules, query, Object.keys(candidateMap));
  const learnedAdditions = learned.additions;
  for (const id of learnedAdditions) {
    candidateMap[id] = Math.max(candidateMap[id] || 0, DISPATCH_CONSTANTS.learned_linkage_score);
  }
  const linkagesFired = learned.fired.map((f) => ({ ...f, source: fragmentRuleIds.has(f.id) ? 'fragment' : 'file' }));

  // v13.60.0 (WORK-ORDER-2026-12-14-01 R1): the admission gate, once, after the
  // candidate map is complete and before the ceiling. Tag web raises the score
  // of a module an admitting route reached and creates no candidate.
  const gate = applyAdmissionGate(candidateMap, layer2);
  for (const id of gate.raised) candidateMap[id] = gate.scores[id];
  // Measurement only (P6, C4): the modules that would have entered on
  // v13.59.0 through a dropped arrival's co_load, weak_co_load or requires,
  // reached here by no route. Computed by running layers 3 and 4 as v13.59.0
  // did (over the pre-association map plus the tag web arrivals) and keeping
  // what this compile did not reach. Nothing here feeds back into selection.
  const notReachedViaDropped = [];
  if (gate.dropped.length) {
    const measureStartedAt = process.hrtime.bigint();
    const legacy = { ...preAssociation };
    for (const [id, score] of Object.entries(layer2)) legacy[id] = Math.max(legacy[id] || 0, score);
    const legacySources = {};
    for (const [id, score] of Object.entries(layer3Adjacency(manifest, Object.keys(legacy), legacySources))) legacy[id] = Math.max(legacy[id] || 0, score);
    for (const [id, score] of Object.entries(layer4Dependencies(manifest, legacy, legacySources))) legacy[id] = Math.max(legacy[id] || 0, score);
    const droppedSet = new Set(gate.dropped);
    for (const id of Object.keys(legacy)) {
      if (Object.prototype.hasOwnProperty.call(candidateMap, id) || droppedSet.has(id)) continue;
      notReachedViaDropped.push({ id, via: [...new Set((legacySources[id] || []).map((e) => e.from))] });
    }
    notReachedMeasureMs = Number(process.hrtime.bigint() - measureStartedAt) / 1e6;
    log('info', `skill-modular: admission gate: ${gate.dropped.length} tag web arrival(s) dropped as ${ADMISSION_RULES.dropped_as} (no admitting route): ${gate.dropped.join(', ')}`
      + `${notReachedViaDropped.length ? `; ${notReachedViaDropped.length} module(s) they would have pulled in are not reached: ${notReachedViaDropped.map((n) => `${n.id} via ${n.via.join('+')}`).join(', ')}` : ''}`);
  }

  // v13.51.0 (WORK-ORDER-2026-12-02-04 D1): declared before the access filter
  // reads it. v13.59.0: also before the budget, which charges from it.
  const moduleMap = {};
  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;
  const alwaysLoadIds = (manifest.modules || []).filter(m => m && m.always_load).map(m => m.id);
  const alwaysLoadSet = new Set(alwaysLoadIds);

  // v13.59.0 (R11, C5): the fixed part of every compile, charged first. Read
  // here (cached) so the specialists' allowance is known before the budget.
  // v13.69.0 (WORK-ORDER-2026-12-15-01 R3, Brian's ruling "Delete the file
  // read"): PERSONALITY.md is no longer read. The profile reaches the prompt
  // from the gateway's per-user Postgres row (Gateway routes/ti-chat.js, the
  // "## User Personality Profile" block after the compiled skill); reading the
  // file here as well was a second path, and repointing it to the row would
  // have put the profile in the prompt twice. The fixed part is CORE and the
  // self-check.
  const selfCheckPath = moduleMap[SELF_CHECK_ID] ? resolveModulePath(SELF_CHECK_ID, { paths, manifest }).resolved_path_absolute : null;
  const selfCheckText = selfCheckPath && existsSync(selfCheckPath) ? '\n\n' + cachedReadFile(selfCheckPath) : '';
  const fixedAssembly = [measurePart('CORE', 'core', core, 'CORE.md')];
  const selfCheckPart = selfCheckText ? measurePart(SELF_CHECK_ID, 'self_check', selfCheckText, moduleMap[SELF_CHECK_ID].path) : null;
  const fixedTokens = [...fixedAssembly, ...(selfCheckPart ? [selfCheckPart] : [])].reduce((n, p) => n + p.tokens_charged, 0);
  const tokenCap = compileTokenCap(manifest);

  // Layer 6 - the token ceiling (prior-boosted = tier-2 protected). R6: the
  // unprotected are ranked by own score, then total.
  const allCandidates = Object.keys(candidateMap);
  const earned = Object.fromEntries(Object.entries(layer1Scores).map(([id, v]) => [id, v.score]));
  const budget = layer5Budget({
    candidates: allCandidates, moduleMap, mandatorySet, highConfidenceSet, priorSet: activePriorSet, alwaysLoadSet,
    earned, total: candidateMap, cap: tokenCap.cap, fixed: fixedTokens,
  });
  let survivingIds = budget.admitted;
  const budgetSurvivors = [...survivingIds];
  const demotedSet = new Set(budget.demoted.map((d) => d.id));
  // v13.58.0 (WORK-ORDER-2026-12-13-02 R4; v13.59.0 on tokens): candidates
  // charged nothing because their file was not measured.
  const fallbacks = budgetFallbacks(allCandidates, moduleMap, lineCounts.unmeasuredDetail);

  // -----------------------------------------------------------------------
  // Module Access Level Filter  (after the budget, before load)
  //
  // v13.66.0 (WORK-ORDER-2026-12-14-05): the rule is filterModuleAccess, the
  // one implementation skill_load_specialist also calls; B1 and B2 are closed
  // there. It still runs AFTER layer5Budget (Brian's O2 ruling: report both
  // figures first), so the budget charged modules this filter then removes;
  // access_filter below and the summary's `access` block report the two.
  // -----------------------------------------------------------------------
  // v13.67.0 (Amendment 1, A1-R2): decided on the path the assembly loop
  // below resolves for each id, resolveModulePath's compile form.
  const accessFilter = filterModuleAccess(survivingIds, (id) => resolveModulePath(id, { paths, manifest }).resolved_path, moduleAccessLevel);
  if (moduleAccessLevel !== 'full') {
    survivingIds = accessFilter.kept;
    log('info', `skill-modular: module access filter (${moduleAccessLevel}): ${survivingIds.length} modules after filter`);
  }
  const accessRemovedCharge = accessFilter.removed.reduce((n, r) => n + (r.id === SELF_CHECK_ID ? 0 : moduleTokenCharge(moduleMap[r.id])), 0);


  // Separate meta-self-check (always last)
  // v13.74.0 (WORK-ORDER-2026-12-21-01 Part E item 5; 2026-12-18-03 F1): the
  // order is by a stable key, not by score, selection or load order. First the
  // modules every compile admits whatever the question (always_load or
  // mandatory: true), then the rest, each group by module id. So the first
  // group is the same bytes on every compile of an unchanged module set, and
  // the gateway's frozen block can end after it. Selection is unchanged; only
  // the order of what was selected. This is the one place the modules are
  // ordered: the gateway cuts the compiled text where module_order says and
  // does not reorder it.
  const everyCompileIds = new Set((manifest.modules || []).filter((m) => m && (m.always_load || m.mandatory === true)).map((m) => m.id));
  const orderedIds = cacheOrder(survivingIds.filter(id => id !== SELF_CHECK_ID), everyCompileIds);

  log('info', `skill-modular: compiled ${orderedIds.length + 1} modules (+ CORE + meta-self-check)`);

  const parts = [core];

  // v13.39.0 (H-7): every part is measured as it is appended, so body sizes
  // are counted at assembly and the occupancy total is the sum of what was
  // actually concatenated. Observation only: nothing here changes selection
  // or content. v13.59.0: the self-check is measured too (it was appended and
  // never counted).
  const assembly = [...fixedAssembly];

  // Load non-self-check modules
  //
  // v13.38.0 (WO-2026-11-20-03 D3): the file for each id comes from
  // resolveModulePath, the resolver skill_audit and module_delete also use, so
  // the copy a delete protects is by construction the copy loaded here. Its
  // compile form applies this loop's own rule (the last merged entry for the
  // id, avaDir + entry.path); the selection above is untouched.
  // v13.56.0 (R7): the bytes of each module file as assembled, for the
  // protected-set report. Measured from the file read, never from
  // line_count_estimate (Prohibition 3).
  const assembledBytes = {};
  const notAssembled = [];
  for (const id of orderedIds) {
    const module = moduleMap[id];
    if (!module) continue;
    const modulePath = resolveModulePath(id, { paths, manifest }).resolved_path_absolute;
    if (modulePath && existsSync(modulePath)) {
      const content = cachedReadFile(modulePath);
      parts.push('\n\n' + content);
      assembly.push(measurePart(id, 'module', '\n\n' + content, module.path));
      assembledBytes[id] = Buffer.byteLength(content, 'utf8');
    } else {
      notAssembled.push(id);
      log('warn', `skill-modular: module file not found: ${modulePath}`);
    }
  }

  // Always append self-check last
  if (selfCheckPart) {
    parts.push(selfCheckText);
    assembly.push(selfCheckPart);
  }

  const compiled = parts.join('');
  const priorLoaded = priorModuleList.filter(id => survivingIds.includes(id));
  const priorCut    = priorModuleList.filter(id => !survivingIds.includes(id));
  // v13.39.0 (H-8): the tier that admitted each loaded module, in a fixed
  // precedence, read from the sets the layers above already computed. Nothing
  // below feeds back into selection.
  const lexicalSet = new Set(Object.keys(layer1Scores));
  const learnedSet = new Set(learnedAdditions);
  const tierOf = (id) => {
    if (id === SELF_CHECK_ID) return 'self_check';
    if (alwaysLoadSet.has(id)) return 'always_load';
    if (mandatorySet.has(id)) return 'mandatory';
    if (highConfidenceSet.has(id)) return 'high_confidence';
    if (activePriorSet.has(id) && priorActive && !priorOverride) return 'person_prior';
    if (lexicalSet.has(id)) return 'lexical';
    // v13.60.0 (R1): no loaded module is admitted by tag web, so 'tag_web' is
    // not a tier a compile can report.
    if (Object.prototype.hasOwnProperty.call(layer3, id)) return 'adjacency';
    if (Object.prototype.hasOwnProperty.call(layer4, id)) return 'dependency';
    if (learnedSet.has(id)) return 'learned_linkage';
    return 'other';
  };
  const survivingSet = new Set(survivingIds);
  const assembledSet = new Set(assembly.filter((p) => p.role === 'module').map((p) => p.id));
  // v13.67.0 (WO-2026-12-14-05 Amendment 1, Brian's ruling "Stop listing
  // phantoms anywhere"): the loaded lists name only modules whose file was
  // assembled, at every level. Until 13.66.0 they named every selected id,
  // including one with no registration (skipped above without a record), no
  // resolvable path, or no file, which loaded nothing. Those are now reported
  // in selected_without_file, with the reason. Selection is unchanged.
  const loadedIds = orderedIds.filter((id) => assembledSet.has(id));
  const loadedList = [...loadedIds, ...(selfCheckPart ? [SELF_CHECK_ID] : [])];
  const withoutFileReason = (id) => {
    if (!moduleMap[id]) return 'unregistered';
    return resolveModulePath(id, { paths, manifest }).resolved_path ? 'file_missing' : 'no_path';
  };
  const selectedWithoutFile = [...orderedIds, SELF_CHECK_ID]
    .filter((id) => (id === SELF_CHECK_ID ? !selfCheckPart : !assembledSet.has(id)))
    .map((id) => ({ id, reason: withoutFileReason(id) }));

  // v13.56.0 (WORK-ORDER-2026-12-12-06 R7; v13.59.0 on tokens): the protected
  // set and what it costs. layer5Budget never demotes it, so when it alone
  // exceeds the allowance the compile loads all of it and reports the overage.
  const protectedSet = protectedSetReport({
    mandatorySet, survivingSet, orderedIds, notAssembled, assembly, assembledBytes,
    moduleMap, tokenCap, fixedTokens,
  });
  if (protectedSet.over_allowance) {
    log('info', `skill-modular: ${protectedSet.note}`);
  }

  // v13.59.0 (amendment 2 R39, Part F4): one record per candidate. Measurement
  // only: nothing below feeds back into selection.
  const reachable = new Set();
  for (const id of allCandidates) {
    const adj = moduleMap[id]?.adjacency || {};
    for (const t of [...(adj.co_load || []), ...(adj.weak_co_load || [])]) if (t !== id) reachable.add(t);
  }
  const promptPrior = new Set(priorActive && !priorOverride ? [...activePriorSet] : []);
  // v13.60.0 (R2): keyed by ADMISSION_RULES layer; tag web (layer2) is absent.
  const layerSets = { layer0: mandatorySet, layer1: layer1Scores, person_prior: promptPrior, layer3, layer4, learned_linkage: learnedSet };
  const learnedFrom = Object.fromEntries(learned.fired.map((f) => [f.module, f.id]));
  const candidateRecords = allCandidates.map((id) => {
    const scoreEarned = earned[id] || 0;
    const scoreTotal = Math.round((candidateMap[id] || 0) * 1000) / 1000;
    const contributors = [];
    if (mandatorySet.has(id)) contributors.push({ from: 'guaranteed_seed', layer: 'layer0', contribution: DISPATCH_CONSTANTS.guaranteed_seed });
    if (injectedPrior.has(id)) contributors.push({ from: 'person_prior', layer: 'person_prior', contribution: DISPATCH_CONSTANTS.person_prior_score });
    for (const e of tagSources[id] || []) contributors.push({ from: e.from, layer: 'layer2', contribution: e.contribution });
    for (const e of adjacencySources[id] || []) contributors.push({ from: e.from, layer: 'layer3', kind: e.kind, contribution: e.contribution });
    for (const e of dependencySources[id] || []) contributors.push({ from: e.from, layer: 'layer4', contribution: e.contribution });
    if (learnedFrom[id]) contributors.push({ from: learnedFrom[id], layer: 'learned_linkage', contribution: DISPATCH_CONSTANTS.learned_linkage_score });
    const rule = budget.protected[id] || null;
    return {
      module_id: id,
      score_total: scoreTotal,
      score_earned: scoreEarned,
      score_inherited: { amount: Math.max(0, Math.round((scoreTotal - scoreEarned) * 1000) / 1000), contributors },
      admitting_layer: admittingLayerOf(id, layerSets),
      protected: Boolean(rule),
      protection_rule: rule,
      reachable_via_co_load: reachable.has(id),
      tag_web_sources: (tagSources[id] || []).map((e) => ({ id: e.from, contribution: e.contribution })),
      demoted: demotedSet.has(id),
      loaded: id === SELF_CHECK_ID ? Boolean(selfCheckPart) : assembledSet.has(id),
      dropped_as: null,
    };
  });
  // v13.60.0 (R1, C4, P6): the tag web arrivals the gate refused stay in the
  // record, with what they would have scored and every contribution, so a
  // smaller pool is never reported without the ids it lost and why.
  const droppedRecords = gate.dropped.map((id) => {
    const contributors = (tagSources[id] || []).map((e) => ({ from: e.from, layer: 'layer2', contribution: e.contribution }));
    const scoreTotal = Math.round((layer2[id] || 0) * 1000) / 1000;
    return {
      module_id: id,
      score_total: scoreTotal,
      score_earned: 0,
      score_inherited: { amount: scoreTotal, contributors },
      admitting_layer: null,
      protected: false,
      protection_rule: null,
      reachable_via_co_load: reachable.has(id),
      tag_web_sources: (tagSources[id] || []).map((e) => ({ id: e.from, contribution: e.contribution })),
      demoted: false,
      loaded: false,
      dropped_as: ADMISSION_RULES.dropped_as,
    };
  });
  const admitted = [...candidateRecords, ...droppedRecords];
  // The Part F4 query, from the records alone: tag-web arrivals with no earned
  // score and a total at or above the protection threshold.
  const f4 = admitted.filter((r) => r.admitting_layer === 'layer2' && r.score_earned === 0 && r.score_total >= DISPATCH_CONSTANTS.high_confidence);
  const protectedTotal = admitted.filter((r) => r.protected).length;

  return {
    compiled,
    modules_loaded:          loadedList,
    // v13.74.0 (WORK-ORDER-2026-12-21-01): how the loaded modules are ordered,
    // and which of them every compile admits. The gateway's frozen block ends
    // after CORE and those.
    module_order: {
      key:           CACHE_ORDER_KEY,
      every_compile: loadedIds.filter((id) => everyCompileIds.has(id)),
      selected:      loadedIds.filter((id) => !everyCompileIds.has(id)),
    },
    // v13.67.0 (Amendment 1): selected, but no file was assembled.
    selected_without_file:   selectedWithoutFile,
    conditions_detected:     conditions,
    // v13.60.0 (R4): each condition with the span that fired it.
    condition_evidence:      conditionEvidence,
    line_count:              countLines(compiled),
    specialist_count:        loadedIds.length,
    person_prior_modules:    priorLoaded,
    person_prior_overridden: priorOverride || false,
    // v13.39.0 (H-7, H-8): additive, observation-only fields.
    assembly,
    selection:               loadedList.map(id => ({ id, tier: tierOf(id) })),
    always_load:             alwaysLoadIds.filter(id => survivingSet.has(id)),
    demoted_by_budget:       allCandidates.filter(id => demotedSet.has(id)),
    demotions:               budget.demoted,
    filtered_by_access:      budgetSurvivors.filter(id => !survivingSet.has(id)),
    // v13.66.0 (WORK-ORDER-2026-12-14-05 R8, Brian's O2 ruling): the budget
    // charges before the access filter. Both figures, labelled.
    access_filter: {
      level:                         moduleAccessLevel,
      removed:                       accessFilter.removed,
      budget_charged_tokens:         budget.used,
      charged_then_removed_tokens:   accessRemovedCharge,
      charged_and_delivered_tokens:  budget.used - accessRemovedCharge,
    },
    token_cap:               tokenCap,
    token_ceiling:           { cap: tokenCap.cap, fixed_tokens: budget.fixed, specialist_allowance_tokens: budget.allowance, specialists_charged_tokens: budget.used },
    person_prior_cut:        priorCut,
    protected_set:           protectedSet,
    // v13.58.0 (WORK-ORDER-2026-12-13-02 R4; v13.59.0 on tokens).
    budget_fallbacks:        fallbacks,
    // v13.59.0 (amendment 2 R39, Part F4; R25, R30, R31, R32).
    selection_record: {
      scored_text:            scoredTextOf(query, contextHint),
      constants_as_read:      { ...DISPATCH_CONSTANTS },
      dispatch_rules_unread:  dispatchRulesUnread,
      guaranteed_count:       [...mandatorySet].filter((id) => moduleMap[id]).length,
      high_confidence_count:  highConfidenceSet.size,
      protected_count:        protectedTotal,
      // v13.60.0 (R4, R1): the conditions with their evidence, and the gate.
      condition_evidence:     conditionEvidence,
      admission_gate: {
        rule:     ADMISSION_RULES.rule,
        admits:   ADMISSION_RULES.admits.map((r) => r.layer),
        excluded: ADMISSION_RULES.does_not_admit.map((r) => r.layer),
        pool:     allCandidates.length,
        dropped:  { as: ADMISSION_RULES.dropped_as, count: gate.dropped.length, ids: [...gate.dropped] },
        not_reached_via_dropped: notReachedViaDropped,
        raised_by_tag_web: [...gate.raised],
      },
      admitted,
      f4_query: {
        rule: `admitting_layer layer2, score_earned 0, score_total >= ${DISPATCH_CONSTANTS.high_confidence}`,
        count: f4.length,
        protected_among_them: f4.filter((r) => r.protected).length,
        protected_total: protectedTotal,
        ids: f4.map((r) => r.module_id),
      },
    },
    linkages_fired:          linkagesFired,
    // v13.62.0 (WORK-ORDER-2026-12-14-02 D-R3): the compile's wall time, and
    // the part of it the not-reached measurement took (0 when nothing was
    // dropped). Measurement only.
    timing: {
      compile_ms: Math.round(Number(process.hrtime.bigint() - compileStartedAt) / 1e3) / 1e3,
      not_reached_measure_ms: Math.round(notReachedMeasureMs * 1e3) / 1e3,
    },
  };
}

/**
 * v13.56.0 (WORK-ORDER-2026-12-12-06 R7; v13.59.0 on tokens): the protected
 * set's measured size against the ceiling. Pure, from what the compile already
 * holds.
 *
 * Bytes are the module files as read; tokens are charged on DeepSeek's ratio
 * (tokens_charged) and also given on ceil(chars / 4) (tokens_est), for the
 * same parts; lines are counted in the assembled text and charged nothing.
 * `summary` states the figure with its population in one sentence
 * (WORK-ORDER-2026-12-13-01 R7).
 *
 * @returns {object}
 */
export function protectedSetReport({ mandatorySet, survivingSet, orderedIds, notAssembled = [], assembly, assembledBytes, moduleMap, tokenCap, fixedTokens = 0 }) {
  // meta-self-check is appended separately on every compile and charged with
  // CORE, so it is outside this report (as in C-E).
  const ids = [...mandatorySet].filter((id) => moduleMap[id] && id !== SELF_CHECK_ID).sort();
  const loaded = ids.filter((id) => orderedIds.includes(id) && !notAssembled.includes(id));
  const parts = assembly.filter((p) => p.role === 'module' && loaded.includes(p.id));
  const bytes = loaded.reduce((n, id) => n + (assembledBytes[id] || 0), 0);
  const tokensQuarter = parts.reduce((n, p) => n + p.tokens_est, 0);
  const tokensCharged = parts.reduce((n, p) => n + p.tokens_charged, 0);
  const linesMeasured = parts.reduce((n, p) => n + p.lines, 0);
  const allowance = Math.max(0, tokenCap.cap - fixedTokens);
  const overAllowance = tokensCharged > allowance;
  // v13.57.0 (R7): the population, stated in the same sentence as the figure.
  const basisOf = (id) => {
    const m = moduleMap[id] || {};
    if (m.always_load && m.mandatory === true) return 'both';
    if (m.always_load) return 'always_load';
    if (m.mandatory === true) return 'mandatory';
    return 'rule';
  };
  const count = (b) => ids.filter((id) => basisOf(id) === b).length;
  const summary = `The guaranteed set for this compile is ${ids.length} module(s) `
    + `(${count('always_load')} always_load, ${count('mandatory')} mandatory: true only, ${count('both')} carrying both, `
    + `${count('rule')} admitted by mandatory_for_triggers or DISPATCH_RULES layer0; registrations merged from MANIFEST.json, `
    + `MANIFEST_APPEND.json and every fragment; meta-self-check and CORE.md excluded), of which ${loaded.length} loaded, measured from their files at `
    + `${linesMeasured} lines, ${bytes} bytes and ${tokensCharged} tokens charged on DeepSeek's ratio (${tokensQuarter} on ceil(chars / 4)).`;
  // v13.58.0 (WORK-ORDER-2026-12-13-02 R6): the note states the whole figure
  // with its population, so it cannot be quoted as a smaller number.
  const whole = `${ids.length} modules, ${linesMeasured} lines, ${bytes} bytes, ${tokensCharged} tokens charged (${tokensQuarter} on ceil(chars / 4))`;
  const note = overAllowance
    ? `[compile] the protected set (${whole}) exceeds the ${allowance}-token specialist allowance (ceiling ${tokenCap.cap} less ${fixedTokens} for CORE, PERSONALITY and the self-check) by ${tokensCharged - allowance}; every protected module loaded`
    : null;
  return {
    rule: 'always_load: true or mandatory: true on the registration, or admitted by mandatory_for_triggers / DISPATCH_RULES layer0 for this query',
    ids,
    loaded,
    not_loaded: ids.filter((id) => !loaded.includes(id)).map((id) => ({
      id, why: notAssembled.includes(id) ? 'no file at the resolved path' : (survivingSet.has(id) ? 'not assembled' : 'removed by the module access filter'),
    })),
    bytes,
    tokens_charged: tokensCharged,
    tokens_est: tokensQuarter,
    lines_measured: linesMeasured,
    summary,
    token_ceiling: { cap: tokenCap.cap, cap_source: tokenCap.source, fixed_tokens: fixedTokens, specialist_allowance_tokens: allowance },
    over_allowance: overAllowance,
    overage_tokens: overAllowance ? tokensCharged - allowance : 0,
    policy: 'Over the ceiling the compile proceeds and loads every protected module; it reports the overage and never refuses or truncates (WORK-ORDER-2026-12-12-06 R7).',
    note,
  };
}

/**
 * R30: write each learned-linkage fire into DISPATCH_RULES.json: fire_count
 * plus 1 and last_fired_at. Only rules that live in the file are written
 * (a fragment's rules are merged in memory and are not the file's). Read from
 * disk, not from the compile's merged copy. Never throws and never costs the
 * compile: a failure is logged and returned. The confidence ladder is not
 * moved: what makes a fire "successful" is not defined anywhere in code.
 *
 * @param {object} paths                getModularPaths().
 * @param {Array<{id: string, module: string, source: string}>} fired
 * @param {{ now?: Date, actor?: object|null }} [o]
 * @returns {{ written: number, ids: string[], error?: string }}
 */
export function recordLinkageFires(paths, fired, { now = new Date(), actor = null } = {}) {
  const fromFile = (fired || []).filter((f) => f && f.source === 'file');
  if (!fromFile.length) return { written: 0, ids: [] };
  try {
    const before = fileDigest(paths.dispatchRulesFile);
    const rules = JSON.parse(readFileSync(paths.dispatchRulesFile, 'utf8'));
    const list = Array.isArray(rules?.learned_linkages?.rules) ? rules.learned_linkages.rules : [];
    const ids = [];
    for (const f of fromFile) {
      const r = list.find((x) => x && x.id === f.id);
      if (!r) continue;
      r.fire_count = (Number(r.fire_count) || 0) + 1;
      r.last_fired_at = now.toISOString();
      ids.push(f.id);
    }
    if (!ids.length) return { written: 0, ids: [] };
    const text = JSON.stringify(rules, null, 2);
    writeFileSync(paths.dispatchRulesFile, text, 'utf8');
    appendLedgerEntry({
      file: paths.dispatchRulesFile, kind: 'skill_file', action: 'write', actor: actor || { kind: 'compile' },
      reason: `learned linkage fire recorded: ${ids.join(', ')}`.slice(0, 1000), tool: 'skill_compile',
      before, after: contentDigest(text),
    });
    invalidateSkillFile(paths.dispatchRulesFile);
    log('info', `skill-modular: learned linkage fire(s) recorded in DISPATCH_RULES.json: ${ids.join(', ')}`);
    return { written: ids.length, ids };
  } catch (err) {
    log('warn', `skill-modular: learned linkage fire(s) not recorded: ${err.message}`);
    return { written: 0, ids: [], error: err.message };
  }
}

/**
 * The per-compile report lines (R33, R37, amendment 2 R39): one
 * machine-readable line with every candidate's record, and one summary line.
 * Pure: returns the two lines for the caller to log.
 *
 * @param {object} result     compileSkill's result.
 * @param {object} occupancy  buildOccupancy's result.
 * @param {object} prior      resolvePersonPrior's result.
 * @param {'compile'|'recompile'} path
 * @returns {{ admitted: string, summary: string, summaryObject: object }}
 */
export function compileReportLines(result, occupancy, prior, path = 'compile') {
  const rec = result.selection_record;
  const protectedByRule = protectedByRuleOf(rec.admitted);
  const gate = rec.admission_gate;
  const summaryObject = {
    path,
    ceiling_bound: result.demoted_by_budget.length ? 'tokens' : 'none',
    tokens: {
      cap: occupancy.cap, basis: 'ceil(chars × 0.3), DeepSeek', charged: occupancy.tokens_used, pct: occupancy.pct_of_cap,
      quarter: occupancy.tokens_quarter, pct_quarter: occupancy.pct_of_cap_quarter,
      fixed: result.token_ceiling.fixed_tokens, specialist_allowance: result.token_ceiling.specialist_allowance_tokens,
    },
    lines: { returned: result.line_count, enforced: false },
    // v13.60.0 (R1, C4): the pool past the admission gate; the arrivals it
    // dropped are counted and named beside it (dropped_association_only).
    admitted_pool: gate.pool,
    loaded: result.specialist_count,
    demoted: result.demoted_by_budget.length,
    protected: rec.protected_count,
    guaranteed: rec.guaranteed_count,
    high_confidence: rec.high_confidence_count,
    scored_text: rec.scored_text,
    seed_as_read: rec.constants_as_read.guaranteed_seed,
    f4_query: { count: rec.f4_query.count, protected_among_them: rec.f4_query.protected_among_them, protected_total: rec.f4_query.protected_total },
    person_prior: prior ? prior.state : null,
    dispatch_rules_unread: rec.dispatch_rules_unread,
    // v13.60.0 (WORK-ORDER-2026-12-14-01 R1, C4, P6).
    arrived: gate.pool + gate.dropped.count,
    dropped_association_only: { count: gate.dropped.count, ids: gate.dropped.ids, why: ADMISSION_RULES.does_not_admit[0].reason,
      not_reached_via_dropped: gate.not_reached_via_dropped.map((n) => n.id) },
    // v13.60.0 (R6): the protected set by rule.
    protected_by_rule: protectedByRule,
    // v13.60.0 (R4): the conditions that fired, each with its span.
    conditions: rec.condition_evidence,
    // v13.62.0 (WORK-ORDER-2026-12-14-02 D-R3).
    timing: result.timing || null,
    // v13.66.0 (WORK-ORDER-2026-12-14-05 R8, O2 "report both figures first"):
    // layer5Budget charges the specialist allowance BEFORE the access filter;
    // these are the budget's estimate for everything it admitted, the part of
    // that estimate spent on modules the filter then removed, and the rest.
    // tokens.charged above is measured at assembly, after the filter.
    // v13.67.0 (Amendment 1): ids the compile selected and could not load,
    // which the loaded lists no longer name.
    selected_without_file: result.selected_without_file || [],
    access: result.access_filter ? {
      level: result.access_filter.level,
      budget_charged_before_filter_tokens: result.access_filter.budget_charged_tokens,
      charged_then_removed_by_filter_tokens: result.access_filter.charged_then_removed_tokens,
      charged_and_delivered_tokens: result.access_filter.charged_and_delivered_tokens,
      removed_by_filter: { count: result.access_filter.removed.length, ids: result.access_filter.removed.map((r) => r.id) },
    } : null,
  };
  return {
    admitted: `[compile] admitted ${JSON.stringify({ path, scored_text: rec.scored_text, seed_as_read: rec.constants_as_read.guaranteed_seed, modules: rec.admitted })}`,
    summary: `[compile] summary ${JSON.stringify(summaryObject)}`,
    protected: `[compile] protected by rule ${JSON.stringify(protectedByRule)}`,
    summaryObject,
  };
}

/**
 * The protected set by rule (v13.60.0, WORK-ORDER-2026-12-14-01 R6, C9): the
 * count for each protection_rule, with the ids for high_confidence and
 * person_prior, the two that are earned rather than declared. Read from the
 * records the compile already carries; nothing here changes what protects
 * (P4). Pure.
 *
 * @param {Array<object>} records  selection_record.admitted.
 * @returns {{ total: number, always_load: number, mandatory: number, high_confidence: { count: number, ids: string[] }, person_prior: { count: number, ids: string[] } }}
 */
export function protectedByRuleOf(records) {
  const of = (rule) => (records || []).filter((r) => r && r.protected && r.protection_rule === rule).map((r) => r.module_id);
  const hc = of('high_confidence');
  const pp = of('person_prior');
  return {
    total: (records || []).filter((r) => r && r.protected).length,
    always_load: of('always_load').length,
    mandatory: of('mandatory').length,
    high_confidence: { count: hc.length, ids: hc },
    person_prior: { count: pp.length, ids: pp },
  };
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

export const skillCompileToolDefinition = {
  name: 'skill_compile',
  description:
    'Compile a session SKILL.md from CORE.md + selected specialist modules based on the opening ' +
    'query and context_hint. Runs the 6-layer dispatcher (person prior, mandatory, lexical, ' +
    'tag-web, adjacency, budget; tag web raises an admitted module\'s score and admits nothing) and returns a compiled skill file in the same format as skill_read ' +
    'so the session stub needs no changes. Call at session start in place of skill_read when ' +
    'SKILL_MODULAR_ENABLED=true. Layer 0 person-aware dispatching reads the session user\'s module ' +
    'frequency from the gateway (self_model module activations): modules at or above the frequency ' +
    'threshold are boosted as a floor before lexical layers run. person_name labels the log line; ' +
    'the session identity (tenant and user) selects the data. PROFILES.md is not read.',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'The opening user message or session topic. Used for trigger detection and lexical scoring.',
      },
      context_hint: {
        type: 'string',
        description: 'The context_hint string constructed for memory_get_session_context. Used as additional signal for module selection.',
      },
      person_name: {
        type: 'string',
        description: 'Name of the person from profile_read (e.g. "Brian" or "Mai"). A label for the Layer 0 log line; Layer 0 reads module frequency for the session\'s tenant and user from the gateway, not from PROFILES.md. Optional.',
      },
      session_id: {
        type: 'string',
        description: 'Session identifier for dispatch log. Format: YYYY-MM-DD_HHMMSS.',
      },
      module_access_level: {
        type: 'string',
        description: 'Access tier for the requesting user: "full" (all modules), "standard" (excludes architectural/developer modules such as code-integrity and code-syntax), or "restricted" (only IFA/Ava-intrinsic categories: philosophy, alignment, self-governance, frontier, existential, voice, writing, tutor, etc.). Injected by the Tenax gateway based on the authenticated user\'s module_access_level setting. Defaults to "full" when omitted. ' + MODULE_ACCESS_DIRECTION,
      },
    },
    required: ['query'],
  },
};

export const skillLoadSpecialistToolDefinition = {
  name: 'skill_load_specialist',
  description:
    'Load an additional specialist module into the current compiled session skill. Use mid-session ' +
    'when the conversation enters territory the initial dispatch did not anticipate. The module content ' +
    'is returned for appending to the active session context. Logged as a mid-session expansion event.',
  inputSchema: {
    type: 'object',
    properties: {
      module_id: {
        type: 'string',
        description: 'Module ID to load (e.g. "phil-tragic-williams-nussbaum"). Must be in MANIFEST.json.',
      },
      reason: {
        type: 'string',
        description: 'Brief description of why this specialist is needed mid-session.',
      },
      // v13.66.0 (WORK-ORDER-2026-12-14-05 R2): skill_compile's argument, same name and enum.
      module_access_level: {
        type: 'string',
        enum: ['full', 'standard', 'restricted'],
        description: 'Access tier for the requesting user, as for skill_compile. On a call through the Tenax gateway the gateway supplies it and any value given here is ignored; a gateway call without it is refused. A module the level excludes is answered as not available. ' + MODULE_ACCESS_DIRECTION,
      },
    },
    required: ['module_id'],
  },
};

export const personalityWriteToolDefinition = {
  name: 'personality_write',
  description:
    'Persist a durable update to THIS user\'s personality profile: the per-user row in the gateway\'s Postgres ' +
    '(table personality, keyed by tenant and user), the same row Tenax injects into every prompt. Nothing is written ' +
    'to PERSONALITY.md (retired in v13.69.0). The tenant and user come from the call (a Tenax session or workflow ' +
    'supplies them; a direct call may pass tenant_id and user_id); with no user, nothing is written. ' +
    'Same contract as the gateway\'s personality_write: mode replace (whole profile; requires base_revision, and ' +
    'remove_sections to delete a section), merge (adds missing ## sections; an existing heading is never overwritten), ' +
    'append_section (one new ## section), calibration (one Rapport calibration entry), or remove_duplicate (removes an ' +
    'extra copy of Session position or Rapport calibration by its position; needs only a reason). Default merge. ' +
    'Read `outcome`: no_change_superseded_by_merge means the text was DISCARDED (the sections are named in `discarded`), ' +
    'no_change_identical means it was already there. The legacy fields observation and observation_label are accepted ' +
    'as append_section (heading = observation_label, body = observation).',
  inputSchema: {
    type: 'object',
    properties: {
      mode: { type: 'string', enum: ['replace', 'merge', 'append_section', 'calibration', 'remove_duplicate'], description: 'Default merge.' },
      content: { type: 'string', description: 'Profile text. For append_section, the body beneath the new heading.' },
      section: { type: 'string', description: 'Heading without "## "; required for append_section.' },
      reason: { type: 'string', description: 'One-line justification, stored in the revision history. Required.' },
      base_revision: { type: 'integer', description: 'The revision the text was composed from (0 when there was no profile). Required for replace.' },
      remove_sections: { type: 'array', items: { type: 'string' }, description: 'replace only: the exact headings deleted on purpose.' },
      calibration: {
        type: 'object',
        description: 'Required for mode=calibration.',
        properties: {
          outcome: { type: 'string', enum: ['landed', 'missed', 'repair_open', 'repair_closed'] },
          what: { type: 'string' },
          evidence: { type: 'string', description: 'The person\'s own words, quoted. Required.' },
          repair: { type: 'string' },
          demonstration: { type: 'string' },
        },
        required: ['outcome', 'what', 'evidence'],
      },
      tenant_id: { type: 'string', description: 'Direct calls only; a Tenax call supplies it.' },
      user_id: { type: 'string', description: 'Direct calls only; a Tenax call supplies it.' },
      observation: { type: 'string', description: 'Legacy: the body of an append_section.' },
      observation_label: { type: 'string', description: 'Legacy: the heading of an append_section.' },
    },
  },
};

export const dispatchRuleAddToolDefinition = {
  name: 'dispatch_rule_add',
  description:
    'Add or update a learned routing rule in DISPATCH_RULES.json on Railway persistent volume. ' +
    'Called when Brian identifies a qualitative miss in a response (e.g. "should have been more ' +
    'compassionate") to create a persistent routing linkage for similar future queries. ' +
    'New rules start at confidence 0.7 and rise to 1.0 after 3 successful fires.',
  inputSchema: {
    type: 'object',
    properties: {
      trigger_description: {
        type: 'string',
        description: 'Description of the query pattern that should fire this rule (human-readable).',
      },
      trigger_patterns: {
        type: 'array',
        items: { type: 'string' },
        description: 'Keywords or phrases that indicate this rule should fire.',
      },
      module_to_add: {
        type: 'string',
        description: 'Module ID to add when this rule fires (must exist in MANIFEST.json).',
      },
      session_date: {
        type: 'string',
        description: 'YYYY-MM-DD date of the session that prompted this rule.',
      },
      notes: {
        type: 'string',
        description: 'What qualitative miss prompted this rule. Brief.',
      },
    },
    required: ['trigger_description', 'trigger_patterns', 'module_to_add'],
  },
};

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

/**
 * The person-prior outcome for the selection record (H-8), from the closed set
 * in selection-telemetry.js.
 *
 * @returns {string}
 */
function priorOutcomeFor(personPrior, result, personName = '') {
  // v13.59.0 (Part E): from the Layer 0 state, mapped onto the closed set.
  // As before v13.59.0, a call naming no person records no_person whatever
  // else held; the session's identity now counts as naming one.
  const S = PERSON_PRIOR_STATES;
  if (!personName && !(personPrior.identity && personPrior.identity.userId)) return 'no_person';
  switch (personPrior.state) {
    case S.DISABLED_BY_ENV:
    case S.DISABLED_BY_CONFIG: return 'disabled';
    case S.NO_IDENTITY:
    case S.GATEWAY_UNCONFIGURED: return 'no_person';
    case S.ACTIVE:
      if (result.person_prior_overridden) return 'overridden';
      if ((result.person_prior_cut || []).length) return 'active_partly_cut';
      return 'active';
    case S.NO_ACTIVATIONS:
    case S.BELOW_MIN_SESSIONS:
    case S.NONE_OVER_THRESHOLD: return 'no_data';
    default: return 'other';
  }
}

/** Layer 0 for one compile or recompile call (v13.59.0, Part E). */
async function layerZeroFor(paths, args, context) {
  const priorEnvEnabled = process.env.AVA_PERSON_PRIOR_ENABLED !== 'false';
  const dispatchRulesRaw = readJsonFile(paths.dispatchRulesFile, {});
  return resolvePersonPrior({ priorEnvEnabled, priorConfig: dispatchRulesRaw.person_prior_config || {}, identity: resolveSessionIdentity(context, args) });
}

export async function handleSkillCompile(args, context = null) {
  const paths = getModularPaths();

  if (!existsSync(paths.avaDir)) {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          error: 'Modular skill directory not found at ' + paths.avaDir +
            '. Deploy the modular files to Railway first. See DEPLOYMENT_INSTRUCTIONS.md.',
          hint: 'Set SKILL_MODULAR_ENABLED=false to fall back to skill_read until deployment is complete.',
        }, null, 2),
      }],
      isError: true,
    };
  }

  const query            = typeof args.query               === 'string' ? args.query.trim()               : '';
  const contextHint      = typeof args.context_hint         === 'string' ? args.context_hint.trim()         : '';
  const personName       = typeof args.person_name          === 'string' ? args.person_name.trim()          : '';
  const sessionId        = typeof args.session_id           === 'string' ? args.session_id                  : new Date().toISOString().slice(0, 10);
  const moduleAccessLevel = typeof args.module_access_level === 'string' ? args.module_access_level.trim()  : 'full';

  // Layer 0: Person Prior, from the gateway's module frequency for the
  // session's tenant and user. v13.59.0 (Part E): PROFILES.md is not read.
  const personPrior = await layerZeroFor(paths, args, context);

  try {
    const result = compileSkill(query, contextHint, paths, personPrior, moduleAccessLevel);

    // v13.59.0 (C10): the one Layer 0 line, naming its state.
    const priorNote = personPriorLine(personPrior, personName, { overridden: result.person_prior_overridden, loaded: result.person_prior_modules, cut: result.person_prior_cut });
    log('info', priorNote);
    log('info', `skill_compile: session ${sessionId}: ${result.specialist_count} specialists, ${result.line_count} lines.`);

    // v13.39.0 (H-7; v13.59.0 R8, R9): the ceiling, the estimator it is
    // charged on, and both bases, counted at assembly.
    const occupancy = buildOccupancy({
      parts: result.assembly, tokenCap: result.token_cap, lineCount: result.line_count,
      demoted: result.demoted_by_budget, filtered: result.filtered_by_access, path: 'compile',
      ceiling: { allowance: result.token_ceiling.specialist_allowance_tokens, fixed: result.token_ceiling.fixed_tokens },
    });
    log('info', occupancyLine(occupancy));
    const report = compileReportLines(result, occupancy, personPrior, 'compile');
    log('info', report.admitted);
    log('info', report.summary);
    log('info', report.protected);

    // v13.59.0 (R30): each learned-linkage fire is written. Never costs the compile.
    const fires = recordLinkageFires(paths, result.linkages_fired, { actor: actorFrom(context) });

    // v13.39.0 (H-8): the selection record. Never allowed to cost the compile.
    recordSelection(paths.avaDir, {
      path: 'compile', sessionId, person: personName || null, conditions: result.conditions_detected,
      modules: result.selection, alwaysLoad: result.always_load,
      prior: priorOutcomeFor(personPrior, result, personName),
    });

    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          content: result.compiled,
          target: 'compiled',
          session_id: sessionId,
          conditions_detected:     result.conditions_detected,
          modules_loaded:          result.modules_loaded,
          // v13.74.0 (WORK-ORDER-2026-12-21-01): the order and the every-compile group.
          module_order:            result.module_order,
          // v13.67.0 (WO-2026-12-14-05 Amendment 1): selected, not assembled.
          selected_without_file:   result.selected_without_file,
          specialist_count:        result.specialist_count,
          line_count:              result.line_count,
          person_prior_modules:    result.person_prior_modules   || [],
          person_prior_overridden: result.person_prior_overridden || false,
          person_prior_active:     personPrior.active,
          // v13.59.0 (Part E, C10): the Layer 0 state by name.
          person_prior_state:      personPrior.state,
          note: `Modular compilation: ${result.specialist_count} specialists + CORE. Conditions: ${result.conditions_detected.join(', ') || 'none'}. ${priorNote.replace(/^skill-modular: /, '')}`,
          additions_count: 0,
          additions_content: '',
          additions_note: 'No pending additions in modular mode. Use skill_write_addition for IFA cycle additions to canonical SKILL.md.',
          occupancy,
          // v13.56.0 (WORK-ORDER-2026-12-12-06 R7): the protected set, measured.
          protected_set:           result.protected_set,
          // v13.58.0 (WORK-ORDER-2026-12-13-02 R4): charges that did not come
          // from a measured file, with the field each fell to and why.
          budget_fallbacks:        result.budget_fallbacks,
          ...(result.budget_fallbacks.length ? { budget_fallback_note: `${result.budget_fallbacks.length} module(s) were charged nothing because their file was not measured, and are not loaded: `
            + result.budget_fallbacks.map((f) => `${f.id} (${f.why})`).join('; ') } : {}),
          // v13.59.0 (R6, R36, amendment 2 R39, R30): the demotions with their
          // data, the selection record, and the linkage fires written.
          demotions:               result.demotions,
          token_ceiling:           result.token_ceiling,
          selection_record:        result.selection_record,
          summary:                 report.summaryObject,
          linkage_fires_recorded:  fires,
        }, null, 2),
      }],
    };
  } catch (err) {
    log('error', `skill_compile error: ${err.message}`);
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({ error: err.message, hint: 'Check that CORE.md and MANIFEST.json exist in ' + paths.avaDir }, null, 2),
      }],
      isError: true,
    };
  }
}

export async function handleSkillLoadSpecialist(args, context = null) {
  const paths = getModularPaths();
  const moduleId = typeof args.module_id === 'string' ? args.module_id.trim() : '';
  const reason = typeof args.reason === 'string' ? args.reason : '';

  // v13.66.0 (WORK-ORDER-2026-12-14-05 R2, R3, R10, B4): the access level
  // this call runs at; a proxied call without one is refused.
  const access = explicitLoadAccessLevel(args, context, 'skill_load_specialist');
  if (access.refusal) {
    return { content: [{ type: 'text', text: JSON.stringify(access.refusal, null, 2) }], isError: true };
  }
  const accessLevel = access.level;

  if (!moduleId) {
    return { content: [{ type: 'text', text: JSON.stringify({ error: 'module_id is required' }, null, 2) }], isError: true };
  }

  // v12.21.0: look the module up in the MERGED view (MANIFEST + APPEND +
  // references/manifest fragments) so a module registered by module_write is
  // loadable by id in the same session, without a manifest_rebuild.py run.
  const manifest = loadMergedManifest(paths, readJsonFile).manifest;
  const module = (manifest.modules || []).find(m => m.id === moduleId);

  // v13.66.0 (R4, R5, O3 "Unavailable to the model, named in the log"): the
  // compile's rule, applied to the entry whose file this tool loads. A module
  // the level excludes gets exactly the not-found answer, and the list of
  // available modules holds only those the level can see, so the answer does
  // not reveal the tree. The connector log names the module and the level.
  // v13.67.0 (Amendment 1, A1-R2): decided on the path this tool loads,
  // paths.avaDir + module.path of the entry it finds.
  const visibleAt = (m) => m && typeof m.id === 'string' && moduleAccessDecision(m.id, m.path || null, accessLevel).visible;
  const notFound = () => ({
    content: [{
      type: 'text',
      text: JSON.stringify({
        error: `Module '${moduleId}' not found in MANIFEST.json, MANIFEST_APPEND.json, or references/manifest/ fragments.`,
        available_modules: (manifest.modules || []).filter(visibleAt).map(m => m.id),
      }, null, 2),
    }],
    isError: true,
  });

  if (!module) return notFound();

  const decision = moduleAccessDecision(module.id, module.path || null, accessLevel);
  if (!decision.visible) {
    log('warn', `skill_load_specialist: withheld ${moduleId} at access level ${accessLevel} (${decision.reason}); answered as not found`);
    return notFound();
  }

  if (!module.path) {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          error: `Module '${moduleId}' is registered but carries no path and no modules/ file matching its id exists on disk.`,
          hint: 'Re-run module_write for this module, or add a "path" field to its manifest fragment entry.',
        }, null, 2),
      }],
      isError: true,
    };
  }

  const modulePath = paths.avaDir + module.path;
  if (!existsSync(modulePath)) {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({ error: `Module file not found: ${modulePath}`, module_id: moduleId }, null, 2),
      }],
      isError: true,
    };
  }

  const content = readFileSync(modulePath, 'utf8');
  log('info', `skill_load_specialist: loaded ${moduleId} mid-session. Reason: ${reason || 'not specified'}`);

  return {
    content: [{
      type: 'text',
      text: JSON.stringify({
        module_id: moduleId,
        content,
        line_count: countLines(content),
        summary: module.summary || '',
        reason,
        note: 'Append this content to your active session skill context before continuing.',
      }, null, 2),
    }],
  };
}

/**
 * The answer every PERSONALITY.md writer gives from v13.69.0
 * (WORK-ORDER-2026-12-15-01 R4, Brian's ruling "Delete sync, refuse all
 * writers"): the profile is the gateway's per-user Postgres row, so a file
 * written here would be read by nothing and trusted by the next reader who
 * found it. Used by POST /restore-personality and the PERSONALITY.md key of
 * /restore-modules (src/server-http.js); personality_write writes the row.
 */
export const PERSONALITY_FILE_RETIRED = Object.freeze({
  code: 'PERSONALITY_FILE_RETIRED',
  error: 'PERSONALITY.md is retired: the profile is the gateway\'s per-user Postgres row, and the connector neither reads nor writes the file.',
  use_instead: 'personality_write (the gateway\'s, or the connector\'s, which writes the same per-user row), or the gateway admin route POST /admin/personality/write/:tenant_id/:user_id.',
});

// remove_duplicate: 13.73.0 (WORK-ORDER-2026-12-20-01 C5), needs Gateway 2.450.0. An older gateway answers it
// with refused_invalid_request and writes nothing.
const PERSONALITY_MODES = Object.freeze(['replace', 'merge', 'append_section', 'calibration', 'remove_duplicate']);

/** One answer of personality_write, as MCP content. */
function personalityAnswer(body, isError) {
  return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }], ...(isError ? { isError: true } : {}) };
}

/**
 * personality_write on the connector (v13.69.0, WORK-ORDER-2026-12-15-01,
 * Brian's ruling: "SHOULD WRITE ONLY TO THE POSTGRES TABLE").
 *
 * Until 13.68.0 it rewrote PERSONALITY.md, which the compile injected into
 * every prompt, and posted the file to the gateway's tenant-wide legacy
 * archive. It now writes only the per-user row of the gateway's personality
 * table, through POST /ti-tools/profile-write (Gateway routes/ti-tools.js),
 * which calls the same writePersonalityForUser the gateway's own
 * personality_write calls. No file is read or written.
 *
 * Identity is resolveSessionIdentity(context, args): the gateway's per-call
 * context (a proxied call or a workflow step), else tenant_id / user_id on a
 * direct call, else the session context, else TS_TENANT_ID for the tenant.
 * With no user, or no gateway configured, nothing is written and the answer
 * says why. The store's refusals (a replace that would delete sections, a
 * stale base revision, a protected section, a calibration without evidence)
 * come back with their outcome. A discarded merge is reported as such, never
 * as success.
 *
 * @param {object} args
 * @param {object|null} [context]
 * @returns {Promise<{ content: object[], isError?: true }>}
 */
export async function handlePersonalityWrite(args, context = null) {
  const a = args && typeof args === 'object' ? args : {};
  const legacy = typeof a.observation === 'string' && typeof a.observation_label === 'string' && a.mode === undefined && a.content === undefined;
  if (typeof a.observation === 'string' && a.mode === 'replace_entry') {
    return personalityAnswer({ written: false, outcome: 'refused_invalid_request', error: 'replace_entry_retired',
      note: 'mode replace_entry edited a PERSONALITY.md entry in place, and the file is retired. To change an existing section of the profile, read it and send mode "replace" with base_revision; to add one, send mode "append_section". Nothing was written.' }, true);
  }
  const mode = legacy ? 'append_section' : String(a.mode || 'merge').trim();
  const content = legacy ? a.observation.trim() : (typeof a.content === 'string' ? a.content : undefined);
  const section = legacy ? a.observation_label.trim() : (typeof a.section === 'string' ? a.section.trim() : '');
  const reason = typeof a.reason === 'string' && a.reason.trim() ? a.reason.trim() : (legacy ? `personality_write observation: ${section}`.slice(0, 200) : '');
  const hasBase = a.base_revision !== undefined && a.base_revision !== null;
  const refuse = (error, outcome, note) => personalityAnswer({ written: false, error, outcome, note }, true);

  if (!reason) return refuse('reason_required', 'refused_reason_required', 'A one-line reason is required so the revision history stays meaningful. Nothing was written.');
  if (!PERSONALITY_MODES.includes(mode)) return refuse('invalid_mode', 'refused_invalid_mode', `mode must be ${PERSONALITY_MODES.join(', ')}. Nothing was written.`);
  if (mode === 'append_section' && !section) return refuse('section_required', 'refused_section_required', 'section (heading) is required for mode=append_section. Nothing was written.');
  if ((mode === 'replace' || mode === 'merge') && typeof content !== 'string') return refuse('content_required', 'refused_content_required', 'content is required for mode=replace|merge. Nothing was written.');
  if (mode === 'calibration' && !(a.calibration && typeof a.calibration === 'object' && !Array.isArray(a.calibration))) {
    return refuse('calibration_required', 'refused_calibration_required', 'calibration { outcome, what, evidence, repair?, demonstration? } is required for mode=calibration. Nothing was written.');
  }
  if (hasBase && !(Number.isInteger(a.base_revision) && a.base_revision >= 0)) {
    return refuse('invalid_base_revision', 'refused_invalid_request', 'base_revision must be a non-negative integer (0 when there was no profile). Nothing was written.');
  }
  if (mode === 'replace' && !hasBase) {
    return refuse('base_revision_required', 'refused_base_revision_required', 'A replace overwrites the whole profile, so it must name the revision it was composed from (base_revision). Nothing was written.');
  }

  const { tenantId, userId } = resolveSessionIdentity(context, a);
  if (!gatewayConfigured() || !tenantId || !userId) {
    const missing = [!tenantId ? 'tenant_id' : null, !userId ? 'user_id' : null].filter(Boolean).join(' and ');
    const why = !gatewayConfigured() ? 'gateway_not_configured' : `identity_unresolved: no ${missing} for this call`;
    log('warn', `personality_write: not written (${why}); no file is written in its place`);
    return personalityAnswer({ written: false, error: !gatewayConfigured() ? 'gateway_not_configured' : 'user_scope_required',
      outcome: !gatewayConfigured() ? 'refused_gateway_not_configured' : 'refused_user_scope_required', store: 'gateway_postgres',
      note: `NOT WRITTEN (${why}). The profile is the gateway's per-user Postgres row and PERSONALITY.md is retired, so there is nowhere else to write it. Call from a Tenax session, or pass tenant_id and user_id.` }, true);
  }

  try {
    const res = await profileWriteRemote({
      tenantId, userId, mode, content: mode === 'remove_duplicate' ? undefined : content, section: mode === 'append_section' ? section : undefined,
      reason, source: 'ai_auto', writer: 'connector:personality_write',
      baseRevision: hasBase ? a.base_revision : undefined,
      removeSections: Array.isArray(a.remove_sections) ? a.remove_sections : undefined,
      calibration: mode === 'calibration' ? a.calibration : undefined,
    });
    const discarded = Array.isArray(res.discarded) ? res.discarded : [];
    const written = res.changed === true;
    log('info', `personality_write: gateway row (tenant=${tenantId}, user=${userId}) outcome=${res.outcome || 'unknown'} rev=${res.revision}${legacy ? ' (legacy observation form)' : ''}`);
    return personalityAnswer({
      written, outcome: res.outcome || null, store: 'gateway_postgres', mode, revision: res.revision ?? null,
      updated_at: res.updated_at ?? null, added: Array.isArray(res.added) ? res.added : [], discarded,
      ...(res.removed ? { removed: res.removed } : {}),
      ...(res.calibration_line ? { calibration_line: res.calibration_line } : {}),
      ...(Array.isArray(res.removed_copies) && res.removed_copies.length ? { removed_copies: res.removed_copies, kept_copy: res.kept_copy } : {}),
      ...(legacy ? { legacy_form: 'observation and observation_label were written as append_section' } : {}),
      note: res.outcome === 'no_change_superseded_by_merge'
        ? `DISCARDED: ${discarded.map((h) => `"${h}"`).join(', ') || 'the payload'} already exist with different text, and ${mode} never overwrites a heading. To change them, read the profile and send mode "replace" with base_revision.`
        : res.outcome === 'no_change_no_duplicate' ? 'The profile holds no section twice, so there was nothing to remove.'
          : mode === 'remove_duplicate' && written ? 'The extra copy was removed by its position and every other character was kept. removed_copies holds its exact text; the profile before this is in the revision history.'
            : written ? 'Written to the gateway\'s per-user profile row.' : 'No change: the row already holds this text.',
    }, false);
  } catch (err) {
    const body = err && err.body && typeof err.body === 'object' ? err.body : null;
    const outcome = (body && (body.outcome || body.error)) || (err && err.status ? 'error' : 'unreachable');
    log('warn', `personality_write: gateway row not written (${outcome}): ${err && err.message}`);
    const out = { written: false, outcome, store: 'gateway_postgres', status: (err && err.status) || null, error: err && err.message };
    if (body && body.message) out.message = body.message;
    for (const k of ['missing_sections', 'extra_sections', 'protected_sections', 'duplicate_sections']) if (body && Array.isArray(body[k])) out[k] = body[k];
    if (body && typeof body.next_step === 'string' && body.next_step) out.next_step = body.next_step;
    for (const k of ['base_revision', 'current_revision', 'revision']) if (body && body[k] !== undefined) out[k] = body[k];
    out.note = 'NOT WRITTEN. The gateway did not take this write, and no file is written in its place.';
    return personalityAnswer(out, true);
  }
}

export async function handleDispatchRuleAdd(args, context = null) {
  const paths = getModularPaths();
  ensureModularDirs(paths);

  const triggerDescription = typeof args.trigger_description === 'string' ? args.trigger_description.trim() : '';
  const triggerPatterns = Array.isArray(args.trigger_patterns) ? args.trigger_patterns : [];
  const moduleToAdd = typeof args.module_to_add === 'string' ? args.module_to_add.trim() : '';
  const sessionDate = typeof args.session_date === 'string' ? args.session_date : new Date().toISOString().slice(0, 10);
  const notes = typeof args.notes === 'string' ? args.notes : '';

  if (!triggerDescription || !moduleToAdd || triggerPatterns.length === 0) {
    return {
      content: [{ type: 'text', text: JSON.stringify({ error: 'trigger_description, trigger_patterns (array), and module_to_add are required' }, null, 2) }],
      isError: true,
    };
  }

  // Verify module exists
  const manifest = readJsonFile(paths.manifestFile, { modules: [] });
  const moduleExists = (manifest.modules || []).some(m => m.id === moduleToAdd);
  if (!moduleExists) {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          error: `Module '${moduleToAdd}' not found in MANIFEST.json. Check the module ID.`,
          available_modules: (manifest.modules || []).map(m => m.id),
        }, null, 2),
      }],
      isError: true,
    };
  }

  const dispatchRules = readJsonFile(paths.dispatchRulesFile, {
    learned_linkages: { schema: {}, rules: [] },
  });

  if (!dispatchRules.learned_linkages) dispatchRules.learned_linkages = { schema: {}, rules: [] };
  if (!dispatchRules.learned_linkages.rules) dispatchRules.learned_linkages.rules = [];

  // Generate ID
  const ruleId = `rule_${sessionDate.replace(/-/g, '')}_${moduleToAdd.replace(/[^a-z0-9]/g, '_').slice(0, 20)}`;

  // Check for existing rule with same ID
  const existingIdx = dispatchRules.learned_linkages.rules.findIndex(r => r.id === ruleId);
  const newRule = {
    id: ruleId,
    trigger_description: triggerDescription,
    trigger_patterns: triggerPatterns,
    module_to_add: moduleToAdd,
    confidence: 0.7,
    added_session: sessionDate,
    fire_count: 0,
    notes,
  };

  if (existingIdx >= 0) {
    dispatchRules.learned_linkages.rules[existingIdx] = {
      ...dispatchRules.learned_linkages.rules[existingIdx],
      ...newRule,
      confidence: dispatchRules.learned_linkages.rules[existingIdx].confidence, // preserve existing confidence
    };
  } else {
    dispatchRules.learned_linkages.rules.push(newRule);
  }

  // v13.39.0 (H-3): DISPATCH_RULES.json is a dispatch-layer input; its mutation is ledgered.
  const rulesBefore = fileDigest(paths.dispatchRulesFile);
  const rulesText = JSON.stringify(dispatchRules, null, 2);
  writeFileSync(paths.dispatchRulesFile, rulesText, 'utf8');
  appendLedgerEntry({
    file: paths.dispatchRulesFile, kind: 'skill_file', action: 'write', actor: actorFrom(context),
    reason: `dispatch_rule_add ${ruleId} -> ${moduleToAdd}: ${triggerDescription}`.slice(0, 1000), tool: 'dispatch_rule_add',
    before: rulesBefore, after: contentDigest(rulesText),
  });
  invalidateSkillFile(paths.dispatchRulesFile);
  log('info', `dispatch_rule_add: ${existingIdx >= 0 ? 'updated' : 'added'} rule ${ruleId} -> ${moduleToAdd}`);

  return {
    content: [{
      type: 'text',
      text: JSON.stringify({
        success: true,
        rule_id: ruleId,
        module_to_add: moduleToAdd,
        trigger_patterns: triggerPatterns,
        confidence: 0.7,
        operation: existingIdx >= 0 ? 'updated' : 'added',
        total_rules: dispatchRules.learned_linkages.rules.length,
        note: 'Rule added at confidence 0.7. Confidence rises to 1.0 after 3 successful fires. Rules below 0.3 are flagged for removal.',
      }, null, 2),
    }],
  };
}

// ---------------------------------------------------------------------------
// skill_recompile - mid-session delta recompile (v12.4.0)
//
// Recompiles the skill dispatcher for a new topic context and returns ONLY
// the delta: modules needed for the new topic that are not already loaded.
//
// The context window is append-only so prior skill content cannot be removed.
// skill_recompile returns only the new modules; the caller appends them to the
// active session context and treats them as superseding any conflicting guidance
// from earlier-loaded modules for the new topic.
//
// Differs from skill_load_specialist (single explicit module) and
// skill_compile (full CORE + all modules at session start):
//   - Runs the full 6-layer dispatcher for the new query
//   - Returns only the modules NOT already in current_modules
//   - Never returns CORE.md (already in context from session-start compile)
//   - Always available when modular mode is active (no SKILL_MODULAR_ENABLED guard)
// ---------------------------------------------------------------------------

export const skillRecompileToolDefinition = {
  name: 'skill_recompile',
  description:
    'Recompile the session skill for a new topic context. Use mid-session when the ' +
    'conversation has shifted to territory the initial skill_compile did not anticipate. ' +
    'Unlike skill_compile (which loads CORE + all selected modules at session start), ' +
    'skill_recompile returns ONLY the delta: modules selected for the new topic that were ' +
    'not loaded in the initial compile. Pass current_modules (the modules_loaded list from ' +
    'skill_compile) to exclude already-loaded content. The returned content should be appended ' +
    'to your active session context; it supersedes any conflicting guidance from modules loaded ' +
    'earlier this session for the new topic. Returns empty content when all selected modules are ' +
    'already loaded.',
  inputSchema: {
    type: 'object',
    properties: {
      new_query: {
        type: 'string',
        description: 'The new topic, question, or task that triggered the context shift. Used for trigger detection and lexical scoring.',
      },
      context_hint: {
        type: 'string',
        description: 'Additional context hint for module selection (e.g. keywords describing the new domain).',
      },
      person_name: {
        type: 'string',
        description: 'Person name from profile_read. Activates Layer 0 person-prior dispatch for the recompile.',
      },
      current_modules: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Module IDs already loaded in this session (the modules_loaded array from the initial skill_compile ' +
          'response). These are excluded from the recompile output to avoid duplicating content already in context.',
      },
      // v13.66.0 (WORK-ORDER-2026-12-14-05 R2): skill_compile's argument, same name and enum.
      module_access_level: {
        type: 'string',
        enum: ['full', 'standard', 'restricted'],
        description: 'Access tier for the requesting user, as for skill_compile. On a call through the Tenax gateway the gateway supplies it and any value given here is ignored; a gateway call without it is refused. Modules the level excludes are not selected. ' + MODULE_ACCESS_DIRECTION,
      },
    },
    required: ['new_query'],
  },
};

export async function handleSkillRecompile(args, context = null) {
  const paths = getModularPaths();

  if (!existsSync(paths.coreFile) || !existsSync(paths.manifestFile)) {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          error: 'CORE.md or MANIFEST.json not found. skill_compile must run successfully before skill_recompile can be used.',
          hint: 'skill_recompile is a mid-session tool. Run skill_compile at session start first.',
        }, null, 2),
      }],
      isError: true,
    };
  }

  const newQuery       = typeof args.new_query    === 'string' ? args.new_query.trim()    : '';
  const contextHint    = typeof args.context_hint === 'string' ? args.context_hint.trim() : '';
  const personName     = typeof args.person_name  === 'string' ? args.person_name.trim()  : '';
  const currentModules = Array.isArray(args.current_modules) ? args.current_modules.filter(m => typeof m === 'string') : [];

  if (!newQuery) {
    return {
      content: [{ type: 'text', text: JSON.stringify({ error: 'new_query is required.' }, null, 2) }],
      isError: true,
    };
  }

  // v13.66.0 (WORK-ORDER-2026-12-14-05 R2, R3, R10): the access level this
  // call runs at; a proxied call without one is refused. Until 13.65.0 the
  // recompile always compiled at full.
  const access = explicitLoadAccessLevel(args, context, 'skill_recompile');
  if (access.refusal) {
    return { content: [{ type: 'text', text: JSON.stringify(access.refusal, null, 2) }], isError: true };
  }
  const accessLevel = access.level;
  // v13.66.0 (O3 "Unavailable to the model, named in the log"): below full,
  // the answer carries no diagnostics that name modules the level excludes
  // (the occupancy's filtered list, the summary's ids); they go to the log.
  const forLevel = (answer) => {
    if (accessLevel === 'full') return answer;
    const { occupancy, summary, ...rest } = answer;
    return { ...rest, diagnostics: 'not returned at this access level; the connector log carries them' };
  };

  // Layer 0: person prior (same as skill_compile; v13.59.0 Part E).
  const personPrior = await layerZeroFor(paths, args, context);

  let result;
  try {
    result = compileSkill(newQuery, contextHint, paths, personPrior, accessLevel);
    if (result.access_filter && result.access_filter.removed.length) {
      log('warn', `skill_recompile: withheld at access level ${accessLevel}: `
        + result.access_filter.removed.map((r) => `${r.id} (${r.reason})`).join(', '));
    }
  } catch (err) {
    log('error', `skill_recompile: compile error: ${err.message}`);
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({ error: err.message, hint: 'Check CORE.md and MANIFEST.json in ' + paths.avaDir }, null, 2),
      }],
      isError: true,
    };
  }

  // v13.59.0 (C10, R33, R37, R30): the same Layer 0 line, report lines and
  // fire record as a compile.
  log('info', personPriorLine(personPrior, personName, { overridden: result.person_prior_overridden, loaded: result.person_prior_modules, cut: result.person_prior_cut }));
  const fullOccupancy = buildOccupancy({
    parts: result.assembly, tokenCap: result.token_cap, lineCount: result.line_count,
    demoted: result.demoted_by_budget, filtered: result.filtered_by_access, path: 'recompile',
    ceiling: { allowance: result.token_ceiling.specialist_allowance_tokens, fixed: result.token_ceiling.fixed_tokens },
  });
  const report = compileReportLines(result, fullOccupancy, personPrior, 'recompile');
  log('info', report.admitted);
  log('info', report.summary);
  log('info', report.protected);
  recordLinkageFires(paths, result.linkages_fired, { actor: actorFrom(context) });

  // Compute delta: modules selected by dispatcher that are NOT already loaded
  const currentSet = new Set(currentModules);
  const newModules = result.modules_loaded.filter(id => !currentSet.has(id));
  // v13.67.0 (WO-2026-12-14-05 Amendment 1): modules_loaded names only
  // assembled modules, so an id the compile selected and could not load is
  // not in newModules; it is named here instead of being skipped silently.
  for (const missing of result.selected_without_file || []) {
    if (currentSet.has(missing.id)) continue;
    log('warn', `skill_recompile: selected module ${missing.id} has no registered module file in the merged manifest; not loaded (${missing.reason})`);
  }

  // v13.39.0 (H-8): the recompile's selection is recorded like a compile's:
  // the dispatcher's full selection for the new query in `modules`, and the
  // subset this call actually returned (not already loaded) in `delta`.
  // Never allowed to cost the call.
  recordSelection(paths.avaDir, {
    path: 'recompile', sessionId: typeof args.session_id === 'string' ? args.session_id : null,
    person: personName || null, conditions: result.conditions_detected,
    modules: result.selection, alwaysLoad: result.always_load,
    prior: priorOutcomeFor(personPrior, result, personName),
    delta: newModules,
  });

  if (newModules.length === 0) {
    log('info', `skill_recompile: no new modules for query "${newQuery.slice(0, 60)}..." — all ${result.modules_loaded.length} selected modules already loaded`);
    return {
      content: [{
        type: 'text',
        text: JSON.stringify(forLevel({
          new_modules:          [],
          content:              '',
          modules_count:        0,
          all_selected_modules: result.modules_loaded,
          conditions_detected:  result.conditions_detected,
          // v13.39.0 (H-7): an empty delta still reports its occupancy.
          occupancy:            buildOccupancy({ parts: [], tokenCap: result.token_cap, lineCount: 0, demoted: result.demoted_by_budget, filtered: result.filtered_by_access, path: 'recompile',
            ceiling: { allowance: result.token_ceiling.specialist_allowance_tokens, fixed: result.token_ceiling.fixed_tokens } }),
          summary:              report.summaryObject,
          note: 'All modules selected by the dispatcher for this topic are already loaded in the current session context. No additional content needed. Proceed with the current skill context.',
        }), null, 2),
      }],
    };
  }

  // Load content for delta modules only (never CORE — already in context)
  //
  // v13.51.0 (WORK-ORDER-2026-12-02-04 F1): the module list is the merged one,
  // the same call compileSkill selects from. It was MANIFEST.json alone, so a
  // module registered by MANIFEST_APPEND.json or a references/manifest fragment
  // could be selected and then skipped here with no log while the response
  // reported success.
  const manifest  = loadMergedManifest(paths, readJsonFile).manifest;
  const moduleMap = {};
  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;

  const parts = [];
  // v13.39.0 (H-7): the delta's parts, measured as they are appended.
  const deltaAssembly = [];
  for (const id of newModules) {
    const module = moduleMap[id];
    if (!module || !module.path) {
      // v13.51.0 (F1): a selected id with no registered module file is reported, not skipped silently.
      log('warn', `skill_recompile: selected module ${id} has no registered module file in the merged manifest; not loaded`);
      continue;
    }
    // Use shared modules dir for tenant mode if the per-client path is missing
    let modulePath = paths.avaDir + module.path;
    if (!existsSync(modulePath) && paths.isTenantMode) {
      modulePath = paths.ownerAvaDir + module.path;
    }
    if (existsSync(modulePath)) {
      const deltaText = '\n\n' + readFileSync(modulePath, 'utf8');
      parts.push(deltaText);
      deltaAssembly.push(measurePart(id, id === 'meta-self-check' ? 'self_check' : 'module', deltaText, module.path));
    } else {
      log('warn', `skill_recompile: module file not found: ${modulePath}`);
    }
  }

  const deltaContent = parts.join('');
  log('info', `skill_recompile: ${newModules.length} new modules for query "${newQuery.slice(0, 60)}...": ${newModules.join(', ')}`);

  return {
    content: [{
      type: 'text',
      text: JSON.stringify(forLevel({
        new_modules:          newModules,
        content:              deltaContent,
        modules_count:        newModules.length,
        all_selected_modules: result.modules_loaded,
        conditions_detected:  result.conditions_detected,
        line_count:           countLines(deltaContent),
        // v13.39.0 (H-7): the delta's size against the cap, per module.
        occupancy:            buildOccupancy({ parts: deltaAssembly, tokenCap: result.token_cap, lineCount: countLines(deltaContent), demoted: result.demoted_by_budget, filtered: result.filtered_by_access, path: 'recompile',
          ceiling: { allowance: result.token_ceiling.specialist_allowance_tokens, fixed: result.token_ceiling.fixed_tokens } }),
        summary:              report.summaryObject,
        note: `Recompile delta: ${newModules.length} new module(s) loaded for the new topic. Append this content to your active session context. These modules supersede any conflicting guidance from modules loaded earlier this session.`,
      }), null, 2),
    }],
  };
}

// ---------------------------------------------------------------------------
// Mid-session scope check  (POST /ti-skill-check-scope)
//
// v13.64.0 (WORK-ORDER-2026-12-14-03, ruling of 2026-12-14 15:39, the repair
// of the scope check's manifest structure and list position). The selection
// moved here from src/server-http.js so that it reads the manifest the compile
// reads. Until 13.63.0 the route:
//   - read dirname(SKILL_FILE_PATH)/MANIFEST.json, not the ava/ directory the
//     compile reads (getModularPaths), and not merged with MANIFEST_APPEND.json
//     or the references/manifest fragments;
//   - walked `modules` with Object.entries although it is a list, so each
//     module was named by its list position ("11", not its id), the loaded
//     list never matched, and the file it looked for (modules/11.md) did not
//     exist;
//   - took `triggers` only when it was a list, and 97 of the 115 entries in
//     the MANIFEST.json uploaded on 2026-12-14 carry an object.
// With that manifest it could add nothing. v13.65.0 (WORK-ORDER-2026-12-14-04):
// a hit is now an invalidation, never module text (computeScopeCheck). The
// matcher itself is unchanged:
// the same score, the 0.3 threshold, at most three per check, the same six
// always-loaded ids. Replacing it with the layer-1 scorer is rev 3's trigger,
// not this repair (ruling of 15:39: the trigger ships off and is not built).
// The module file is the one the compile assembles (resolveModulePath, the
// compile's form), so a module this check adds is the same bytes a compile
// would load.
// ---------------------------------------------------------------------------

/** The ids the scope check never offers, as hard-coded in the route until 13.63.0. */
export const SCOPE_CHECK_ALWAYS_LOADED = Object.freeze([
  'meta-trigger-recognition', 'meta-dispatcher-routing', 'meta-self-check',
  'meta-llm-environment', 'meta-deepseek-counterpull', 'meta-perplexity-counterpull',
]);
/** The score at or above which a module is offered (unchanged from 12.9.0). */
export const SCOPE_CHECK_SCORE_THRESHOLD = 0.3;
/** The most modules one check adds (unchanged from 12.9.0). */
export const SCOPE_CHECK_MAX_NEW = 3;
/** The trigger lists of an object-shaped `triggers` that layer 1 reads. */
const SCOPE_TRIGGER_LISTS = Object.freeze(['keywords', 'phrases', 'subjects']);

/**
 * The trigger terms of one manifest entry, in either registered shape: a list
 * of strings, or an object whose keywords, phrases and subjects lists are the
 * ones layer 1 reads. `dispatch_triggers`, read first by the route since
 * 12.9.0, still wins when it is a non-empty list. Anything that is not a
 * non-empty string is not a term.
 *
 * @param {object} entry  One merged manifest entry.
 * @returns {string[]}
 */
export function scopeTriggerTerms(entry) {
  if (!entry || typeof entry !== 'object') return [];
  const source = (Array.isArray(entry.dispatch_triggers) && entry.dispatch_triggers.length > 0)
    ? entry.dispatch_triggers
    : entry.triggers;
  let terms = [];
  if (Array.isArray(source)) {
    terms = source;
  } else if (source && typeof source === 'object') {
    for (const list of SCOPE_TRIGGER_LISTS) {
      if (Array.isArray(source[list])) terms = terms.concat(source[list]);
    }
  }
  return terms.filter((t) => typeof t === 'string' && t.trim() !== '');
}

/**
 * Score every registered module that is not loaded against the conversation
 * text, with the scope check's matcher. One candidate per id: the LAST merged
 * entry carrying it, the compile's moduleMap rule.
 *
 * @param {object} manifest  The merged manifest.
 * @param {string} conversationText
 * @param {string[]} loadedModules  Module ids already in the session's prompt.
 * @returns {Array<{ id: string, score: number, terms: string[] }>} Highest score first.
 */
export function selectScopeModules(manifest, conversationText, loadedModules) {
  const loaded = new Set((Array.isArray(loadedModules) ? loadedModules : []).filter((x) => typeof x === 'string'));
  const lower = String(conversationText || '').toLowerCase();
  const byId = new Map();
  for (const entry of (manifest && Array.isArray(manifest.modules) ? manifest.modules : [])) {
    if (entry && typeof entry.id === 'string' && entry.id) byId.set(entry.id, entry);
  }

  const candidates = [];
  for (const [id, entry] of byId) {
    if (loaded.has(id) || SCOPE_CHECK_ALWAYS_LOADED.includes(id)) continue;
    const terms = scopeTriggerTerms(entry);
    if (terms.length === 0) continue;
    let matchCount = 0;
    for (const t of terms) {
      const tl = t.toLowerCase().trim();
      if (lower.includes(tl)) { matchCount += 1.0; continue; }
      const words = tl.split(/\s+/).filter((w) => w.length > 3);
      if (words.length) {
        const matched = words.filter((w) => lower.includes(w)).length;
        if (matched > 0) matchCount += (matched / words.length) * 0.7;
      }
    }
    const score = Math.min(matchCount / Math.max(terms.length, 1), 1.0);
    if (score >= SCOPE_CHECK_SCORE_THRESHOLD) candidates.push({ id, score, terms });
  }
  // Array.prototype.sort is stable: equal scores keep manifest order.
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

/**
 * The scope check's whole answer for POST /ti-skill-check-scope.
 *
 * v13.65.0 (WORK-ORDER-2026-12-14-04 R1): an INVALIDATION, never module
 * text. When registered modules that are not loaded match the text, the
 * answer names them (triggered_by) and asks the gateway to drop the session's
 * cached skill; the gateway's next compile selects from its own turn's
 * message, inside the access filter and layer5Budget, and loads them only if
 * that compile selects them. Until 13.64.0 this returned the modules' text
 * (delta_content), which the gateway appended to one turn's prompt outside the
 * budget and with no access filter, and the extended loaded list. No module
 * file is read here: a selected module whose file does not exist is not a
 * reason to invalidate, because no compile could load it.
 *
 * @param {object} args
 * @param {string} args.conversationText
 * @param {string[]} [args.loadedModules]
 * @param {string|null} [args.sessionId]  For the log line only.
 * @param {object} [args.paths]  getModularPaths() unless given.
 * @returns {{ invalidate: boolean, triggered_by: string[], trigger_matches?: object, checked_at: string }}
 */
export function computeScopeCheck({ conversationText, loadedModules = [], sessionId = null, paths = getModularPaths() } = {}) {
  const loaded = (Array.isArray(loadedModules) ? loadedModules : []).filter((x) => typeof x === 'string');
  const checkedAt = new Date().toISOString();
  const none = { invalidate: false, triggered_by: [], checked_at: checkedAt };
  if (!existsSync(paths.manifestFile)) {
    log('warn', `[ti-skill-check-scope] session=${sessionId || '?'} no manifest at ${paths.manifestFile}; nothing checked`);
    return none;
  }

  const manifest = loadMergedManifest(paths, readJsonFile, { quiet: true }).manifest;
  const selected = selectScopeModules(manifest, conversationText, loaded).slice(0, SCOPE_CHECK_MAX_NEW);

  const triggeredBy = [];
  const triggerMatches = {};
  for (const { id, score, terms } of selected) {
    const file = resolveModulePath(id, { paths, manifest }).resolved_path_absolute;
    if (!file || !existsSync(file)) {
      log('warn', `[ti-skill-check-scope] module ${id} has no module file at ${file || '(no registered path)'}; not a reason to invalidate`);
      continue;
    }
    triggeredBy.push(id);
    triggerMatches[id] = { score: Math.round(score * 100) / 100, triggers: terms.slice(0, 5) };
  }

  if (triggeredBy.length === 0) {
    log('info', `[ti-skill-check-scope] session=${sessionId || '?'} no invalidation`);
    return none;
  }
  log('info', `[ti-skill-check-scope] session=${sessionId || '?'} invalidate: not loaded and matching [${triggeredBy.join(',')}]; `
    + 'no module text returned; the next compile selects from its own message inside the budget');
  return { invalidate: true, triggered_by: triggeredBy, trigger_matches: triggerMatches, checked_at: checkedAt };
}

// ---------------------------------------------------------------------------
// WordPress push handler for modular files
// Called by POST /restore-modules in server-http.js
// ---------------------------------------------------------------------------

export async function handleModulesRestoreFromWp(body) {
  const paths = getModularPaths();
  ensureModularDirs(paths);

  // Diagnostic: log exactly where files will be written so any path
  // mismatch is immediately visible in Railway logs.
  log('info', `restore-modules: ava_dir=${paths.avaDir} tenant_mode=${paths.isTenantMode} tenant_id=${paths.tenantId || 'none'} shared_modules=${paths.sharedModulesDir}`);

  const files = body.files || {};
  const results = {};

  // R15: a path in the event log's own form ("modules/<...>": forward slashes,
  // no doubled separators, no leading "./" or "/"), so a spelling variant such
  // as "//modules/x.md" cannot slip past the quarantine check or the claim.
  const logFormOf = (s) => s.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');

  // v13.39.0 (WO-2026-11-21-01 R15): a mirror push must not undo a quarantine.
  // Before restoring any path under modules/, read the module file event log
  // and skip a path whose most recent event is 'quarantined' with no later
  // 'restored' (or 'purged', the permanent form of a quarantine). Skipped paths
  // are reported, with the reason, never silently dropped. If the log exists
  // but cannot be read, every modules/ path is skipped: a push that cannot
  // tell which files were quarantined fails closed for module files only.
  const skipped = [];
  let quarantined = null;
  let logError = null;
  try {
    quarantined = quarantinedPathIndex(paths);
  } catch (err) {
    logError = err.message;
    log('error', `restore-modules: the module file event log could not be read (${err.message}); modules/ paths will be skipped`);
  }

  // TENAX-2026-10-15-01 H-2: a WordPress push rewrites the stores it touches,
  // so it claims each of them (modules/, references/, archive/, scripts/) for
  // its duration, exactly as the content restores do (skill-content.js
  // buildRestoreHandler). A path in no store family, such as CORE.md, claims
  // nothing. If another holder has claimed a family, nothing is written: the
  // payload is captured to forensics and the refusal names the holder.
  // Restored: this claim and its release were lost when the WO-2026-11-21-01
  // patch was merged into this branch.
  const pushed = Object.entries(files).filter(([, c]) => typeof c === 'string');
  // The same normalisation the loop below compares in (logFormOf), so a path
  // claims the family it is actually written into.
  const familyOf = (rel) => {
    const top = logFormOf(rel.replace(/\.\./g, '').replace(/^[\/\\]/, '')).split('/')[0];
    return CONNECTOR_STORE_FAMILIES.includes(top) ? top : null;
  };
  const bulk = beginBulkRewrite({
    families: pushed.map(([rel]) => familyOf(rel)).filter(Boolean),
    kind:     'restore',
    label:    'wordpress-restore',
    purpose:  `restore-modules from ${String(body.source || 'wordpress-push').slice(0, 60)} (${pushed.length} files)`,
    payload:  pushed.filter(([rel]) => familyOf(rel)).map(([rel, c]) => ({ family: familyOf(rel), rel, content: c })),
    tool:     'restore-modules',
    actor:    String(body.source || 'wordpress-push').slice(0, 60),
  });
  if (!bulk.ok) {
    log('warn', `restore-modules: REFUSED, ${bulk.refusal.message}`);
    return { success: false, error: bulk.refusal.message, refusal: bulk.refusal, files_restored: 0, files_failed: pushed.length, files_skipped: 0, skipped: [], ava_dir: paths.avaDir, tenant_mode: paths.isTenantMode, results };
  }
  try {
  for (const [relativePath, fileContent] of Object.entries(files)) {
    if (typeof fileContent !== 'string') continue;
    // Sanitise path - no .. traversal, no leading slash
    const safe = relativePath.replace(/\.\./g, '').replace(/^[\/\\]/, '');
    const fullPath = paths.avaDir + safe;

    // R15: compare in the event log's own form ("modules/<...>", no "./", no
    // doubled separators), so a spelling variant cannot slip past the check.
    const logForm = logFormOf(safe);
    // D15 / R11: the record and the quarantine are not mirror targets. A push
    // that wrote module-history/ could rewrite the record of a purge; one that
    // wrote quarantine/ could plant a file a later restore would move back.
    // v13.69.0 (WORK-ORDER-2026-12-15-01 R4): PERSONALITY.md is retired; a
    // push that names it at the root of the ava directory is skipped, so a
    // WordPress mirror cannot recreate a file nothing reads.
    if (logForm.toLowerCase() === 'personality.md') {
      skipped.push({ path: relativePath, reason: PERSONALITY_FILE_RETIRED.error, code: PERSONALITY_FILE_RETIRED.code });
      log('warn', `restore-modules: SKIPPED ${logForm} (${PERSONALITY_FILE_RETIRED.code})`);
      continue;
    }
    if (logForm.startsWith('module-history/') || logForm.startsWith('quarantine/')) {
      skipped.push({ path: relativePath, reason: 'module-history/ and quarantine/ are written only by module_delete and module_restore, never by a mirror push' });
      log('warn', `restore-modules: SKIPPED ${logForm} (protected: event record or quarantine)`);
      continue;
    }
    if (logForm.startsWith('modules/')) {
      if (logError !== null) {
        skipped.push({ path: relativePath, reason: `the module file event log could not be read (${logError}); a quarantined file cannot be ruled out` });
        continue;
      }
      const q = quarantined.get(logForm);
      if (q) {
        skipped.push({ path: relativePath, reason: q.action === 'purged'
          ? 'purged: its most recent module file event is a purge, so the mirror does not re-create it'
          : 'quarantined: its most recent module file event is a quarantine with no later restore; restore it with module_restore, not a mirror push',
        last_event: q });
        log('warn', `restore-modules: SKIPPED ${logForm} (${q.action} ${q.at || ''}, event ${q.event_id || '?'})`);
        continue;
      }
    }

    // Ensure parent directory exists
    const dir = fullPath.split('/').slice(0, -1).join('/');
    if (dir) mkdirSync(dir, { recursive: true });

    try {
      const restoreBefore = fileDigest(fullPath);
      writeFileSync(fullPath, fileContent, 'utf8');
      // v13.39.0 (H-3): a WordPress push is a mutation of every file it writes.
      appendLedgerEntry({
        file: fullPath, kind: safe.startsWith('modules/') ? 'module' : 'skill_file', action: 'restore',
        actor: `wordpress-restore:${String(body.source || 'wordpress-push').slice(0, 60)}`,
        reason: String(body.change_summary || 'WordPress push').slice(0, 200), tool: 'restore-modules',
        before: restoreBefore, after: contentDigest(fileContent),
      });
      invalidateSkillFile(fullPath);
      // Post-write verification: confirm file is actually on disk
      const verified = existsSync(fullPath);
      const lines    = countLines(fileContent);
      results[relativePath] = { success: true, lines, path: fullPath, verified };
      if (!verified) {
        log('warn', `restore-modules: WRITE SUCCEEDED but existsSync=false for ${fullPath} — volume mount issue?`);
      } else {
        log('info', `restore-modules: wrote ${fullPath} (${lines} lines)`);
      }
    } catch (err) {
      results[relativePath] = { success: false, error: err.message, path: fullPath };
      log('error', `restore-modules: FAILED to write ${fullPath}: ${err.message}`);
    }
  }
  } finally {
    bulk.release();
  }

  const successCount = Object.values(results).filter(r => r.success).length;
  const failCount    = Object.values(results).filter(r => !r.success).length;
  log('info', `restore-modules: complete: ${successCount} written, ${failCount} failed, ${skipped.length} skipped, ava_dir=${paths.avaDir}`);

  return {
    success:       failCount === 0,
    files_restored: successCount,
    files_failed:   failCount,
    files_skipped:  skipped.length,
    skipped,
    ava_dir:        paths.avaDir,
    tenant_mode:    paths.isTenantMode,
    results,
  };
}
