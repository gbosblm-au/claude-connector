// src/tools/skill-modular.js  v12.5.1
// Modular skill system for Ava.
//
// Four tools:
//   skill_compile          - Compile a session SKILL.md from CORE + selected specialists.
//                            Returns in same format as skill_read so stub needs no changes.
//   skill_load_specialist  - Add a specialist module to the compiled skill mid-session.
//   personality_write      - Write to PERSONALITY.md Section A (observed texture). No confirmation.
//   dispatch_rule_add      - Add or update a learned routing rule in DISPATCH_RULES.json.
//
// File layout additions on Railway volume (/data/skill/ava/ by default):
//   CORE.md                      - always-loaded base
//   PERSONALITY.md               - two-section personality record
//   MANIFEST.json                - module registry (static: what modules exist)
//   DISPATCH_RULES.json          - learned routing intelligence (evolves with feedback)
//   modules/                     - specialist module files
//
// Dispatcher algorithm (6 layers from v11.3.0):
//   Layer 0: Person Prior - module frequency boost from PROFILES.md (NEW v11.3.0)
//   Layer 1: Mandatory modules from trigger conditions
//   Layer 2: Lexical/phrasal scoring against MANIFEST triggers
//   Layer 3: Tag-web association
//   Layer 4: Adjacency expansion
//   Layer 5: Dependency resolution
//   Layer 6: Budget enforcement and demotion
//
// Works for any person with a module_frequency table in PROFILES.md.
//
// Compilation is fast: the MANIFEST is small (~50KB), walked programmatically.
// All editing and file I/O happens in Node.js, no LLM calls during compilation.

import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
} from 'node:fs';
import { log } from '../utils/logger.js';
import { loadMergedManifest } from './manifest-fragments.js';
// v13.38.0 (WO-2026-11-20-03 D3): the one resolver of "which file is module
// X", shared with skill_audit, skill_consistency_audit and module_delete.
import { resolveModulePath, quarantinedPathIndex } from './module-files.js';
import {
  resolveSessionIdentity,
  gatewayConfigured,
  moduleFrequencyRemote,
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
import { measurePart, compileTokenCap, buildOccupancy } from './skill-occupancy.js';
// v13.39.0 (TENAX-2026-10-15-01 H-8): selection telemetry. The WRITER only: the
// dispatch layer never imports the reader (static guard in
// src/tests/selection-telemetry.test.js).
import { recordSelection } from './selection-telemetry.js';
// v13.39.0 (TENAX-2026-10-15-01 H-3): skill-file mutations are ledgered.
import { appendLedgerEntry, fileDigest, contentDigest, actorFrom } from '../utils/moduleLedger.js';

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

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
    personalityFile:   avaDir + 'PERSONALITY.md',
    manifestFile:      avaDir + 'MANIFEST.json',
    manifestAppendFile: avaDir + 'MANIFEST_APPEND.json',
    dispatchRulesFile: avaDir + 'DISPATCH_RULES.json',
    modulesDir:        sharedModulesDir,
    archiveDir:        avaDir + 'archive/',
    canonicalSkill:    skillFilePath,
    profilesFile:      process.env.PROFILES_FILE_PATH || avaDir + 'PROFILES.md',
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
// Patch 2: Startup personality sync  (added v12.5.1)
//
// Pushes the current PERSONALITY.md to Railway gateway Postgres on every
// module load (i.e. every connector restart/redeploy).
//
// Why this is needed:
//   The gateway personality route was broken before v1.3.1 of ts-gateway-service
//   (POST /personality/write was registered as POST /write — different paths in
//   Express). All personality_write syncs silently 404'd. Content accumulated on
//   the Railway volume but Postgres never received it, so DR snapshots showed
//   "Empty" even with a 50-line PERSONALITY.md.
//
// This catches up immediately on the next deploy and self-heals on every restart
// thereafter so volume and Postgres never drift apart.
//
// Conditions:
//   - Only runs when both TS_TENANT_GATEWAY_URL and TS_CLIENT_API_KEY are set.
//   - Skips if PERSONALITY.md is absent or empty (new installs, client tenants).
//   - Errors are non-fatal: a warning is logged and the module continues loading.
// ---------------------------------------------------------------------------

( async () => {
  const _gwUrl = process.env.TS_TENANT_GATEWAY_URL;
  const _gwKey = process.env.TS_CLIENT_API_KEY;
  if ( !_gwUrl || !_gwKey ) return;

  try {
    const paths = getModularPaths();
    if ( !existsSync( paths.personalityFile ) ) return;

    const _content = readFileSync( paths.personalityFile, 'utf8' ).trim();
    if ( !_content ) return;

    const _res = await fetch( `${ _gwUrl.replace( /\/$/, '' ) }/personality/write`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify( { api_key: _gwKey, content: _content } ),
    } );

    if ( _res.ok ) {
      log( 'info', `[personality-sync] Startup sync OK — pushed PERSONALITY.md to gateway Postgres (${ countLines( _content ) } lines).` );
    } else {
      log( 'warn', `[personality-sync] Startup sync failed — HTTP ${ _res.status } from gateway. Will retry on next personality_write call.` );
    }
  } catch ( _err ) {
    log( 'warn', `[personality-sync] Startup sync error (non-fatal): ${ _err.message }` );
  }
} )();

// ---------------------------------------------------------------------------
// Layer 0: Person Prior (v11.3.0)
// ---------------------------------------------------------------------------

function parseModuleFrequency(profilesContent, personName) {
  if (!profilesContent || !personName) return null;
  const lines = profilesContent.split('\n');
  const escapedName = personName.trim().replace(/[.*+?^${}()|[\\]\\]/g, '\\$&');
  const personHeaderRe = new RegExp('^##\\s+' + escapedName + '\\s*$', 'i');
  let inPerson = false, inFreq = false, headerSeen = false, maxTotal = 0;
  const rows = [];
  for (const line of lines) {
    if (!inPerson) { if (personHeaderRe.test(line)) inPerson = true; continue; }
    if (/^##\s/.test(line)) break;
    if (!inFreq) { if (/^###\s+[Mm]odule\s+[Ff]requency/.test(line)) inFreq = true; continue; }
    if (/^###/.test(line)) break;
    if (/^\|/.test(line)) {
      const cells = line.split('|').map(c => c.trim()).filter(Boolean);
      if (!headerSeen) { if (cells[0] === 'module_id') headerSeen = true; continue; }
      if (/^[-:]+$/.test(cells[0])) continue;
      if (cells.length >= 4) {
        const moduleId = cells[0], sessActive = parseInt(cells[1],10), sessTotal = parseInt(cells[2],10);
        const frequency = parseFloat(cells[3]), lastActive = cells[4] || '';
        if (moduleId && !isNaN(frequency)) {
          rows.push({ module_id: moduleId, sessions_active: sessActive, sessions_total: sessTotal, frequency, last_active: lastActive });
          if (sessTotal > maxTotal) maxTotal = sessTotal;
        }
      }
    }
  }
  return rows.length > 0 ? { rows, sessions_total: maxTotal } : null;
}

// Shared qualification: turn a parsed module-frequency table into a prior.
// Used by both the PROFILES.md path (personPriorLayer) and the Postgres path
// (resolvePersonPrior), so both apply identical threshold/min-session gating.
function buildPriorFromParsed(parsed, priorConfig, personName = '') {
  const noop = { boostSet: new Set(), priorModules: [], active: false };
  if (!parsed || !Array.isArray(parsed.rows) || parsed.rows.length === 0) return noop;

  const threshold   = (typeof priorConfig?.frequency_threshold      === 'number') ? priorConfig.frequency_threshold      : 0.6;
  const maxModules  = (typeof priorConfig?.max_prior_modules         === 'number') ? priorConfig.max_prior_modules         : 12;
  const minSessions = (typeof priorConfig?.min_sessions_before_prior === 'number') ? priorConfig.min_sessions_before_prior : 3;

  if ((parsed.sessions_total || 0) < minSessions) {
    log('info', `skill-modular: person prior: sessions=${parsed.sessions_total} < min=${minSessions} - suppressed`);
    return noop;
  }
  const qualified    = parsed.rows.filter(r => r.frequency >= threshold).sort((a, b) => b.frequency - a.frequency).slice(0, maxModules);
  const priorModules = qualified.map(r => r.module_id);
  log('info', `skill-modular: person prior for "${personName}": ${priorModules.length} modules (threshold=${threshold}, sessions=${parsed.sessions_total})`);
  return { boostSet: new Set(priorModules), priorModules, active: priorModules.length > 0 };
}

function personPriorLayer(profilesFile, personName, priorConfig) {
  const noop = { boostSet: new Set(), priorModules: [], active: false };
  if (!personName) return noop;
  if (priorConfig && priorConfig.enabled === false) {
    log('info', 'skill-modular: person prior: disabled via config');
    return noop;
  }
  let profilesContent = null;
  try { if (existsSync(profilesFile)) profilesContent = readFileSync(profilesFile, 'utf8'); }
  catch (err) { log('warn', `skill-modular: person prior: cannot read profiles: ${err.message}`); return noop; }
  if (!profilesContent) {
    log('info', 'skill-modular: person prior: PROFILES.md not found - Layer 0 no-op');
    return noop;
  }
  const parsed = parseModuleFrequency(profilesContent, personName);
  if (!parsed) {
    log('info', `skill-modular: person prior: no module_frequency for "${personName}" - Layer 0 no-op`);
    return noop;
  }
  return buildPriorFromParsed(parsed, priorConfig, personName);
}

/**
 * Resolve the person prior (Layer 0), Postgres-primary with PROFILES.md
 * fallback. When identity is resolvable and the gateway is reachable, module
 * frequency comes from self_model via /ti-tools/module-frequency. On empty data,
 * error, unreachable gateway, or missing identity, falls back to the PROFILES.md
 * module_frequency table exactly as before.
 *
 * @returns {Promise<{boostSet:Set, priorModules:string[], active:boolean, source:string}>}
 */
async function resolvePersonPrior(paths, personName, priorConfig, identity) {
  const noop = { boostSet: new Set(), priorModules: [], active: false, source: 'none' };
  if (!personName) return noop;
  if (priorConfig && priorConfig.enabled === false) {
    log('info', 'skill-modular: person prior: disabled via config');
    return noop;
  }

  if (identity && identity.tenantId && identity.userId && gatewayConfigured()) {
    try {
      const rows = await moduleFrequencyRemote(identity.tenantId, identity.userId);
      if (Array.isArray(rows) && rows.length > 0) {
        const sessions_total = rows[0]?.sessions_total || Math.max(0, ...rows.map(r => r.sessions_total || 0));
        const parsed = {
          rows: rows.map(r => ({
            module_id:       r.module_id,
            frequency:       r.frequency,
            sessions_active: r.sessions_active,
            sessions_total:  r.sessions_total,
          })),
          sessions_total,
        };
        const prior = buildPriorFromParsed(parsed, priorConfig, personName);
        log('info', `skill-modular: person prior source=postgres for "${personName}" (sessions=${sessions_total}).`);
        return { ...prior, source: 'postgres' };
      }
      log('info', `skill-modular: person prior: no Postgres module-frequency for "${personName}" - falling back to PROFILES.md`);
    } catch (err) {
      log('warn', `skill-modular: person prior: Postgres module-frequency failed, using PROFILES.md: ${err.message}`);
    }
  }

  const prior = personPriorLayer(paths.profilesFile, personName, priorConfig);
  return { ...prior, source: 'volume' };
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

function detectTriggerConditions(query) {
  const q = (query || '').toLowerCase();
  const tokens = tokenise(query);
  const conditions = [];

  // Real mode / Ava trigger
  if (q.includes('[real-mode]') || /\bava[,.]/.test(q) || q.startsWith('hi ava') || q.includes('ava,')) {
    conditions.push('real_mode', 'ava_trigger');
  }
  // Writing task
  if (/\b(draft|write|compose|email|letter|linkedin|message|outreach)\b/.test(q) && /\bto\b/.test(q)) {
    conditions.push('writing_task_named_recipient');
  }
  // Creative fiction
  if (/\b(story|fiction|character|scene|novel|narrative|write a)\b/.test(q)) {
    conditions.push('creative_fiction');
  }
  // Book reading
  if (/\b(book|read|novel|chapter|author|reading)\b/.test(q)) {
    conditions.push('book_reading');
  }
  // Ava self-reference
  if (/\b(conscious|consciousness|identity|session|memory|inner experience|feel about yourself|who are you|are you)\b/.test(q)) {
    conditions.push('ava_self_reference');
  }
  // Humour production
  if (/\b(joke|punchline|write.*funny|make.*laugh|comedy|humour|humor)\b/.test(q)) {
    conditions.push('humour_production');
  }

  return [...new Set(conditions)];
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

    // Keyword matching (2 points each)
    for (const kw of (triggers.keywords || [])) {
      if (allTokens.includes(kw.toLowerCase()) || queryLower.includes(kw.toLowerCase())) {
        score += 2;
      }
    }

    // Phrase matching (3 points each)
    for (const phrase of (triggers.phrases || [])) {
      if (queryLower.includes(phrase.toLowerCase())) {
        score += 3;
      }
    }

    // Regex matching (1 point each)
    for (const pattern of (triggers.regex || [])) {
      try {
        if (new RegExp(pattern, 'i').test(queryLower)) score += 1;
      } catch { /* invalid regex, skip */ }
    }

    // Subject domain matching (1 point each)
    for (const subject of (triggers.subjects || [])) {
      if (queryLower.includes(subject.toLowerCase())) score += 1;
    }

    if (score >= 2) {
      scores[module.id] = { score, highConfidence: score >= 5 };
    }
  }

  return scores;
}

// v13.51.0 (WORK-ORDER-2026-12-02-04 F2): exported for its unit test only; selection
// still reaches it solely through compileSkill.
export function layer2TagWeb(manifest, candidates) {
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
          additions[otherModule.id] = Math.max(
            additions[otherModule.id] || 0,
            score * 0.5
          );
        }
      }
    }
  }

  return additions;
}

function layer3Adjacency(manifest, candidateIds) {
  const moduleMap = {};
  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;
  const additions = {};

  for (const modId of candidateIds) {
    const module = moduleMap[modId];
    if (!module) continue;
    const adj = module.adjacency || {};
    const coLoad = adj.co_load || [];
    const weakCoLoad = adj.weak_co_load || [];

    // co_load at 0.7 of originating score
    for (const id of coLoad) {
      if (!candidateIds.includes(id)) {
        additions[id] = Math.max(additions[id] || 0, 0.7);
      }
    }
    // weak_co_load at 0.3
    for (const id of weakCoLoad) {
      if (!candidateIds.includes(id)) {
        additions[id] = Math.max(additions[id] || 0, 0.3);
      }
    }
  }

  return additions;
}

function layer4Dependencies(manifest, candidateMap) {
  const moduleMap = {};
  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;
  const additions = {};

  for (const [modId, score] of Object.entries(candidateMap)) {
    const module = moduleMap[modId];
    if (!module) continue;
    for (const reqId of (module.requires || [])) {
      const currentScore = candidateMap[reqId] || additions[reqId] || 0;
      additions[reqId] = Math.max(currentScore, score);
    }
  }

  return additions;
}

/**
 * The line budget the compile enforces, read from MANIFEST.json `budget`.
 *
 * v13.42.0 (TENAX-2026-10-24-02, the frame lane; Brian's ruling 2026-10-24: a
 * reserved lane outside the ordinary budget, so other modules cannot consume
 * it). `frame_lane_lines` is the allocation reserved for the one module the
 * gateway's skill_load_random may draw per session. The compile never fills
 * it: its specialist allowance is
 *
 *     max_compiled_lines - core_reserve_lines - frame_lane_lines
 *
 * so raising max_compiled_lines by exactly the lane leaves every compile's
 * allowance, and so its selection, as it was (900 / 250 / no lane and
 * 1250 / 250 / 350 both allow 650). The lane is bounded by the gateway's one
 * draw per session; it is not a general way to load past the budget.
 *
 * Absent, null or 0: no lane, and the allowance is max - core exactly as
 * before 13.42.0. A value that is not a whole number of lines, or a lane the
 * ceiling cannot hold (max - core - lane below 0), is NOT applied: the
 * compile runs as if no lane were set (so a bad edit never shrinks or empties
 * a compile) and the problem is named in `problem`, which line_budget reports.
 * The gateway's draw refuses by name on the same two conditions
 * (Gateway lib/module-draw.js resolveFrameLane), so a lane is never charged
 * that the compile did not reserve.
 *
 * max and core keep their existing `|| default` reading (0 or absent means
 * the default), unchanged from layer5Budget before 13.42.0.
 *
 * @param {object} [budget]  MANIFEST.json budget.
 * @returns {{ maxLines: number, coreLines: number, frameLaneLines: number, specialistLines: number, problem: string|null }}
 */
export function resolveLineBudget(budget) {
  const b = budget && typeof budget === 'object' ? budget : {};
  const maxLines = b.max_compiled_lines || 750;
  const coreLines = b.core_reserve_lines || 250;
  const raw = b.frame_lane_lines;
  let lane = 0;
  let problem = null;
  // 0 is "no lane" exactly as absent is, whatever the ceiling (a ceiling
  // below the core reserve is not a lane problem).
  if (raw !== undefined && raw !== null && raw !== 0) {
    if (!Number.isInteger(raw) || raw < 0) {
      problem = `frame_lane_lines is ${JSON.stringify(raw)}; it must be a whole number of lines, 0 or more. No lane is applied.`;
    } else if (maxLines - coreLines - raw < 0) {
      problem = `frame_lane_lines ${raw} does not fit: max_compiled_lines ${maxLines} less core_reserve_lines ${coreLines} leaves ${maxLines - coreLines}. No lane is applied; raise max_compiled_lines to at least ${coreLines + raw}.`;
    } else {
      lane = raw;
    }
  }
  return { maxLines, coreLines, frameLaneLines: lane, specialistLines: maxLines - coreLines - lane, problem };
}

/**
 * The line count the budget charges for a module.
 *
 * v13.57.0 (WORK-ORDER-2026-12-13-01 R5): a measured figure wins. Until this
 * release all three charges read `line_count_estimate || line_count || 20`, so
 * the hand-written estimate was tried before the measurement, and
 * hydrateLineCounts measured only the entries that stated no figure at all.
 * skill_consistency_audit C-I found the estimate drifting in 216 of the 229
 * modules that state it, up to 5.83 times the file (rapport-register-calibration:
 * 65 by estimate, 156 real lines).
 *
 * R8, the direction of that drift: the estimates under-count, so the total the
 * budget sees is smaller than the load it admits. The budget therefore crosses
 * its ceiling later than it should and demotes less often than it should. It is
 * permissive, not aggressive, and every verdict it gave about what fits was
 * optimistic. Measuring first makes the budget charge what is concatenated.
 *
 * Order: line_count_measured (hydrateLineCounts, from the file the compile
 * opens), then line_count, then line_count_estimate, then 20 for a module with
 * no readable file and no figure.
 *
 * @param {object|undefined} module A merged manifest entry.
 * @returns {number}
 */
export function budgetLines(module) {
  return module?.line_count_measured || module?.line_count || module?.line_count_estimate || 20;
}

function layer5Budget(manifest, finalCandidates, mandatorySet, highConfidenceSet, priorSet = new Set()) {
  const budget = manifest.budget || {};
  // v13.42.0: the frame lane is reserved out of the ceiling (resolveLineBudget).
  const specialistBudget = resolveLineBudget(budget).specialistLines;

  const moduleMap = {};
  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;

  // Estimate line counts
  let totalEstimate = 0;
  const candidates = [...finalCandidates];

  for (const id of candidates) {
    const module = moduleMap[id];
    totalEstimate += budgetLines(module);
  }

  if (totalEstimate <= specialistBudget) return candidates;

  // Over budget. Protected: mandatory and high-confidence (tier 1), then the
  // person prior (tier 2). Every other candidate is admitted in candidate order
  // (lexical, then tag web, adjacency, dependencies, learned linkages, as
  // compileSkill builds the map) while it fits, and demoted when it does not.
  // There is no sort by score and no demotion class. v13.51.0
  // (WORK-ORDER-2026-12-02-04 D2, option (a)): MANIFEST.json budget.demotion_order
  // is not read, and the assignment that suggested otherwise is deleted with the
  // two comments that described a sort this function never performed.
  const tier1     = candidates.filter(id => mandatorySet.has(id) || highConfidenceSet.has(id));
  const tier2     = candidates.filter(id => !mandatorySet.has(id) && !highConfidenceSet.has(id) &&  priorSet.has(id));
  const surviving = [...tier1, ...tier2];
  const demotion  = candidates.filter(id => !mandatorySet.has(id) && !highConfidenceSet.has(id) && !priorSet.has(id));

  let currentTotal = 0;
  for (const id of surviving) {
    const module = moduleMap[id];
    currentTotal += budgetLines(module);
  }

  const result = [...surviving];
  for (const id of demotion) {
    const module = moduleMap[id];
    const lineEst = budgetLines(module);
    if (currentTotal + lineEst <= specialistBudget) {
      result.push(id);
      currentTotal += lineEst;
    } else {
      log('info', `skill-modular: demoted ${id} (budget enforcement)`);
    }
  }

  return result;
}

function applyLearnedLinkages(dispatchRules, query, candidates) {
  const additions = [];
  for (const rule of (dispatchRules.learned_linkages?.rules || [])) {
    if (rule.confidence < 0.3) continue; // below threshold, skip
    const queryLower = (query || '').toLowerCase();
    const triggered = (rule.trigger_patterns || []).some(p => queryLower.includes(p.toLowerCase()));
    if (triggered && !candidates.includes(rule.module_to_add)) {
      additions.push(rule.module_to_add);
      log('info', `skill-modular: learned linkage fired: ${rule.id} -> ${rule.module_to_add}`);
    }
  }
  return additions;
}

/**
 * Measure every module's line count from its file, into `line_count_measured`.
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
  // budgetLines charges first. A stated figure is kept as written; it is only
  // the budget's fallback now. The read is memoised by mtime and size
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
 * Which figure budgetLines charges for a module, by name. Pure.
 *
 * v13.58.0 (WORK-ORDER-2026-12-13-02 R4): a module whose file could not be
 * measured is charged its stated line_count, else its line_count_estimate,
 * else 20. line_count_estimate is the field skill_consistency_audit C-I
 * finds wrong in 216 of 229 modules that state it, so a charge that falls to
 * it is named in the compile's answer (budget_fallbacks), not only in a log
 * line.
 *
 * @param {object|undefined} module
 * @returns {'measured'|'line_count'|'line_count_estimate'|'default'}
 */
export function budgetBasis(module) {
  if (module?.line_count_measured) return 'measured';
  if (module?.line_count) return 'line_count';
  if (module?.line_count_estimate) return 'line_count_estimate';
  return 'default';
}

/**
 * The charges in this compile's budget that did not come from a measured
 * file: one entry per candidate, naming the figure charged, the field it came
 * from, and why the file was not measured. Pure.
 *
 * @param {string[]} candidateIds  Every candidate the budget charged.
 * @param {object} moduleMap       id -> merged manifest entry.
 * @param {Array<{id:string, why:string}>} unmeasuredDetail  hydrateLineCounts().unmeasuredDetail.
 * @returns {Array<{id:string, basis:string, charged_lines:number, why:string}>}
 */
export function budgetFallbacks(candidateIds, moduleMap, unmeasuredDetail = []) {
  const whyOf = new Map();
  for (const u of unmeasuredDetail) if (u && u.id && !whyOf.has(u.id)) whyOf.set(u.id, u.why);
  const out = [];
  for (const id of candidateIds) {
    const m = moduleMap[id];
    const basis = budgetBasis(m);
    if (basis === 'measured') continue;
    out.push({ id, basis, charged_lines: budgetLines(m),
      why: whyOf.get(id) || (m && m.path ? 'not measured' : 'no path in the registration') });
  }
  return out;
}

function compileSkill(query, contextHint, paths, personPrior = null, moduleAccessLevel = 'full') {
  // v12.21.0: MANIFEST.json + MANIFEST_APPEND.json + references/manifest/*.json
  // fragments merged through the shared loader. APPEND semantics are
  // byte-for-byte the previous inline block; the fragment layer is the
  // structural fix for modules that were written to disk but never made it
  // into MANIFEST.json (2026-07-21 travel-module failure) — module_write now
  // registers a fragment and this merge makes it live at compile time with no
  // manifest_rebuild.py step.
  const merged = loadMergedManifest(paths, readJsonFile);
  const manifest = merged.manifest;

  const lineCounts = hydrateLineCounts(manifest, paths);

  const dispatchRules = readJsonFile(paths.dispatchRulesFile, { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } });

  // v12.21.0: fragment dispatch_rules feed learned linkages IN MEMORY for this
  // compile (flattened to the string-array trigger_patterns shape that
  // applyLearnedLinkages consumes — the fragment's object shape would silently
  // never fire). DISPATCH_RULES.json on disk is not modified; fragments remain
  // the single source of truth for their own rules.
  if (merged.fragmentLinkages.length) {
    if (!dispatchRules.learned_linkages) dispatchRules.learned_linkages = { rules: [] };
    if (!Array.isArray(dispatchRules.learned_linkages.rules)) dispatchRules.learned_linkages.rules = [];
    const existingRuleIds = new Set(dispatchRules.learned_linkages.rules.map(r => r && r.id));
    const newLinkages = merged.fragmentLinkages.filter(r => !existingRuleIds.has(r.id));
    if (newLinkages.length) {
      dispatchRules.learned_linkages.rules = [...dispatchRules.learned_linkages.rules, ...newLinkages];
      log('info', `compileSkill: ${newLinkages.length} fragment dispatch rule(s) active: ${newLinkages.map(r => r.id).join(', ')}`);
    }
  }

  // Read CORE
  const core = existsSync(paths.coreFile) ? cachedReadFile(paths.coreFile) : '';

  // Detect trigger conditions
  const conditions = detectTriggerConditions(query);
  log('info', `skill-modular: conditions detected: ${conditions.join(', ') || 'none'}`);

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
    candidateMap[id] = Math.max(candidateMap[id] || 0, 10);
  }

  // Layer 0 injection: apply person prior AFTER lexical scoring.
  // Override check: zero overlap with lexical candidates suppresses prior.
  const priorCfg      = dispatchRules.person_prior_config || {};
  const priorOverride = checkPriorOverride(priorCfg, priorModuleList, layer1Scores);
  const activePriorSet = priorOverride ? new Set() : priorBoostSet;

  if (priorActive && !priorOverride) {
    for (const id of activePriorSet) {
      if (!mandatorySet.has(id)) {
        candidateMap[id] = Math.max(candidateMap[id] || 0, 3.0); // prior score: above tag-web, below mandatory
      }
    }
    log('info', `skill-modular: layer0 prior injected: ${priorModuleList.join(', ')}`);
  }

  // Layer 3 - tag web
  const layer2 = layer2TagWeb(manifest, candidateMap);
  for (const [id, score] of Object.entries(layer2)) {
    candidateMap[id] = Math.max(candidateMap[id] || 0, score);
  }

  // Layer 4 - adjacency
  const layer3 = layer3Adjacency(manifest, Object.keys(candidateMap));
  for (const [id, score] of Object.entries(layer3)) {
    candidateMap[id] = Math.max(candidateMap[id] || 0, score);
  }

  // Layer 5 - dependencies
  const layer4 = layer4Dependencies(manifest, candidateMap);
  for (const [id, score] of Object.entries(layer4)) {
    candidateMap[id] = Math.max(candidateMap[id] || 0, score);
  }

  // Apply learned linkages
  const learnedAdditions = applyLearnedLinkages(dispatchRules, query, Object.keys(candidateMap));
  for (const id of learnedAdditions) {
    candidateMap[id] = Math.max(candidateMap[id] || 0, 0.5);
  }

  // Layer 6 - budget enforcement (prior-boosted = tier-2 protected)
  const allCandidates = Object.keys(candidateMap);
  let survivingIds = layer5Budget(manifest, allCandidates, mandatorySet, highConfidenceSet, activePriorSet);
  // v13.39.0 (H-7, H-8): observation only. What the budget demoted is recorded
  // so the report can name it; the selection itself is not touched.
  const budgetSurvivors = [...survivingIds];

  // v13.51.0 (WORK-ORDER-2026-12-02-04 D1): declared here, before the access
  // filter below reads it. It was declared after the filter, so every standard
  // and restricted compile threw "Cannot access 'moduleMap' before
  // initialization"; full compiles skip the filter and never read it there.
  // Same declaration and loop, moved; no selection logic changed.
  const moduleMap = {};
  for (const m of (manifest.modules || [])) moduleMap[m.id] = m;
  // v13.58.0 (WORK-ORDER-2026-12-13-02 R4): every charge that did not come
  // from a measured file, named for the answer.
  const fallbacks = budgetFallbacks(allCandidates, moduleMap, lineCounts.unmeasuredDetail);

  // -----------------------------------------------------------------------
  // Module Access Level Filter  (injected after budget, before load)
  // Enforces per-user module permissions set by the Tenax gateway.
  //
  //   full       — no filter, all dispatched modules are available
  //   standard   — blocks architectural/developer modules (code-integrity,
  //                code-syntax, skill-creator) while keeping all other
  //                specialist and mandatory modules
  //   restricted — only IFA/Ava-intrinsic modules: philosophy, alignment,
  //                self-governance, frontier, existential, voice, writing,
  //                reading, humour, meta, anti-patterns, tutor
  //
  // The selfCheckId is always exempt from filtering (appended separately).
  // -----------------------------------------------------------------------
  if (moduleAccessLevel !== 'full') {
    const STANDARD_BLOCKED_PREFIXES = [
      'modules/code-integrity/',
      'modules/code-syntax/',
      'modules/skill-creator/',
      'modules/appforge/',
    ];
    const RESTRICTED_ALLOWED_PREFIXES = [
      'modules/philosophy/',
      'modules/alignment/',
      'modules/self-governance/',
      'modules/frontier/',
      'modules/existential/',
      'modules/voice/',
      'modules/writing/',
      'modules/reading/',
      'modules/humour/',
      'modules/meta/',
      'modules/anti-patterns/',
      'modules/tutor/',
      'modules/ifa-arc/',
    ];
    const selfCheckId = 'meta-self-check';
    survivingIds = survivingIds.filter(id => {
      if (id === selfCheckId) return true; // never filter self-check
      const module = moduleMap[id];
      if (!module || !module.path) return true; // no path info — keep
      const p = module.path.toLowerCase();
      if (moduleAccessLevel === 'standard') {
        return !STANDARD_BLOCKED_PREFIXES.some(prefix => p.startsWith(prefix));
      }
      if (moduleAccessLevel === 'restricted') {
        return RESTRICTED_ALLOWED_PREFIXES.some(prefix => p.startsWith(prefix));
      }
      return true;
    });
    log('info', `skill-modular: module access filter (${moduleAccessLevel}): ${survivingIds.length} modules after filter`);
  }


  // Separate meta-self-check (always last)
  const selfCheckId = 'meta-self-check';
  const orderedIds = survivingIds.filter(id => id !== selfCheckId);

  log('info', `skill-modular: compiled ${orderedIds.length + 1} modules (+ CORE + meta-self-check)`);

  // Concatenate modules in order (moduleMap is declared above the access filter, v13.51.0 D1)

  // Read PERSONALITY.md and inject immediately after CORE so observed interaction
  // texture is active for every session. Placed before modules so personality context
  // frames how specialist knowledge is applied.
  const personalityContent = existsSync(paths.personalityFile)
    ? cachedReadFile(paths.personalityFile).trim()
    : '';

  const parts = personalityContent
    ? [core, '\n\n' + personalityContent]
    : [core];

  // v13.39.0 (H-7): every part is measured as it is appended, so body sizes
  // are counted at assembly and the occupancy total is the sum of what was
  // actually concatenated. Observation only: nothing here changes selection
  // or content.
  const assembly = [measurePart('CORE', 'core', core, 'CORE.md')];
  if (personalityContent) assembly.push(measurePart('PERSONALITY', 'personality', '\n\n' + personalityContent, 'PERSONALITY.md'));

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
  if (moduleMap[selfCheckId]) {
    const selfCheckPath = resolveModulePath(selfCheckId, { paths, manifest }).resolved_path_absolute;
    if (selfCheckPath && existsSync(selfCheckPath)) {
      parts.push('\n\n' + cachedReadFile(selfCheckPath));
    }
  }

  const compiled = parts.join('');
  const priorLoaded = priorModuleList.filter(id => survivingIds.includes(id));
  const priorCut    = priorModuleList.filter(id => !survivingIds.includes(id));
  if (priorCut.length > 0) log('info', `skill-modular: prior modules cut by budget: ${priorCut.join(', ')}`);
  // v13.39.0 (H-8): the tier that admitted each loaded module, in a fixed
  // precedence, read from the sets the layers above already computed. Nothing
  // below feeds back into selection.
  const alwaysLoadIds = (manifest.modules || []).filter(m => m && m.always_load).map(m => m.id);
  const alwaysLoadSet = new Set(alwaysLoadIds);
  const lexicalSet = new Set(Object.keys(layer1Scores));
  const learnedSet = new Set(learnedAdditions);
  const tierOf = (id) => {
    if (id === selfCheckId) return 'self_check';
    if (alwaysLoadSet.has(id)) return 'always_load';
    if (mandatorySet.has(id)) return 'mandatory';
    if (highConfidenceSet.has(id)) return 'high_confidence';
    if (activePriorSet.has(id) && priorActive && !priorOverride) return 'person_prior';
    if (lexicalSet.has(id)) return 'lexical';
    if (Object.prototype.hasOwnProperty.call(layer2, id)) return 'tag_web';
    if (Object.prototype.hasOwnProperty.call(layer3, id)) return 'adjacency';
    if (Object.prototype.hasOwnProperty.call(layer4, id)) return 'dependency';
    if (learnedSet.has(id)) return 'learned_linkage';
    return 'other';
  };
  const budgetSet = new Set(budgetSurvivors);
  const survivingSet = new Set(survivingIds);
  const budget = manifest.budget || {};
  // v13.42.0: the lane and the allowance it leaves are reported only when a
  // lane is set or refused, so a manifest without one reports exactly what it
  // did before.
  const lineBudget = resolveLineBudget(budget);
  if (lineBudget.problem) log('warn', `skill-modular: ${lineBudget.problem}`);

  // v13.56.0 (WORK-ORDER-2026-12-12-06 R7): the protected set and what it
  // costs. layer5Budget never demotes tier 1, so when the protected set alone
  // exceeds a ceiling the compile proceeds and loads all of it; this reports
  // the aggregate as a measurement. It never refuses and never truncates.
  const protectedSet = protectedSetReport({
    mandatorySet, survivingSet: new Set(survivingIds), orderedIds, notAssembled, assembly, assembledBytes,
    moduleMap, lineBudget, tokenCap: compileTokenCap(manifest),
  });
  if (protectedSet.over_line_ceiling || protectedSet.over_token_cap) {
    log('info', `skill-modular: ${protectedSet.note}`);
  }

  return {
    compiled,
    modules_loaded:          [...orderedIds, selfCheckId],
    conditions_detected:     conditions,
    line_count:              countLines(compiled),
    specialist_count:        orderedIds.length,
    person_prior_modules:    priorLoaded,
    person_prior_overridden: priorOverride || false,
    // v13.39.0 (H-7, H-8): additive, observation-only fields.
    assembly,
    selection:               [...orderedIds, selfCheckId].map(id => ({ id, tier: tierOf(id) })),
    always_load:             alwaysLoadIds.filter(id => survivingSet.has(id)),
    demoted_by_budget:       allCandidates.filter(id => !budgetSet.has(id)),
    filtered_by_access:      budgetSurvivors.filter(id => !survivingSet.has(id)),
    line_budget:             {
      max_lines: lineBudget.maxLines, core_reserve_lines: lineBudget.coreLines,
      ...(lineBudget.frameLaneLines > 0 ? { frame_lane_lines: lineBudget.frameLaneLines, specialist_lines: lineBudget.specialistLines } : {}),
      ...(lineBudget.problem ? { frame_lane_problem: lineBudget.problem } : {}),
    },
    token_cap:               compileTokenCap(manifest),
    person_prior_cut:        priorCut,
    protected_set:           protectedSet,
    // v13.58.0 (WORK-ORDER-2026-12-13-02 R4).
    budget_fallbacks:        fallbacks,
  };
}

/**
 * v13.56.0 (WORK-ORDER-2026-12-12-06 R7): the protected set's measured size
 * against the ceilings in force. Pure, from what the compile already holds.
 *
 * Bytes are the module files as read; tokens are the compile's assembly
 * estimate (measurePart, ceil(chars / 4)) for the same parts; lines are
 * counted in the assembled text. The line ceiling is the dispatcher's
 * specialist allowance, compared against what budgetLines charges (from
 * v13.57.0 the measured count wherever a file exists), reported as
 * lines_budgeted beside the measured lines. `summary` states the figure with
 * its population in one sentence (WORK-ORDER-2026-12-13-01 R7).
 *
 * @returns {object}
 */
export function protectedSetReport({ mandatorySet, survivingSet, orderedIds, notAssembled = [], assembly, assembledBytes, moduleMap, lineBudget, tokenCap }) {
  // meta-self-check is appended separately on every compile and measured
  // nowhere in the assembly, so it is outside this report (as in C-E).
  const ids = [...mandatorySet].filter((id) => moduleMap[id] && id !== 'meta-self-check').sort();
  const loaded = ids.filter((id) => orderedIds.includes(id) && !notAssembled.includes(id));
  const parts = assembly.filter((p) => p.role === 'module' && loaded.includes(p.id));
  const bytes = loaded.reduce((n, id) => n + (assembledBytes[id] || 0), 0);
  const tokens = parts.reduce((n, p) => n + p.tokens_est, 0);
  const linesMeasured = parts.reduce((n, p) => n + p.lines, 0);
  // v13.57.0 (WORK-ORDER-2026-12-13-01 R5): the figure the budget charges,
  // which is the measured line count wherever a file was measured.
  const linesBudgeted = ids.reduce((n, id) => n + budgetLines(moduleMap[id]), 0);
  const ceilingLines = lineBudget.specialistLines;
  const overLines = linesBudgeted > ceilingLines;
  const overTokens = tokens > tokenCap.cap;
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
    + `${linesMeasured} lines, ${bytes} bytes and about ${tokens} estimated tokens.`;
  const notes = [];
  // v13.58.0 (WORK-ORDER-2026-12-13-02 R6): each note states the whole figure
  // with its population (modules, measured lines, bytes, tokens), so neither
  // can be quoted as a smaller number than the set it describes.
  const whole = `${ids.length} modules, ${linesMeasured} lines measured in the assembly, ${bytes} bytes, about ${tokens} estimated tokens`;
  if (overLines) notes.push(`the protected set (${whole}; ${linesBudgeted} lines as the budget charges them) exceeds the ${ceilingLines}-line specialist allowance by ${linesBudgeted - ceilingLines}; every protected module loaded`);
  if (overTokens) notes.push(`the protected set (${whole}) exceeds the ${tokenCap.cap}-token cap by ${tokens - tokenCap.cap}; loaded whole`);
  return {
    rule: 'always_load: true or mandatory: true on the registration, or admitted by mandatory_for_triggers / DISPATCH_RULES layer0 for this query',
    ids,
    loaded,
    not_loaded: ids.filter((id) => !loaded.includes(id)).map((id) => ({
      id, why: notAssembled.includes(id) ? 'no file at the resolved path' : (survivingSet.has(id) ? 'not assembled' : 'removed by the module access filter'),
    })),
    bytes,
    tokens_est: tokens,
    lines_measured: linesMeasured,
    lines_budgeted: linesBudgeted,
    summary,
    line_ceiling: { specialist_lines: ceilingLines, max_lines: lineBudget.maxLines, core_reserve_lines: lineBudget.coreLines },
    over_line_ceiling: overLines,
    overage_lines_budgeted: overLines ? linesBudgeted - ceilingLines : 0,
    token_cap: tokenCap.cap,
    token_cap_source: tokenCap.source,
    over_token_cap: overTokens,
    overage_tokens: overTokens ? tokens - tokenCap.cap : 0,
    policy: 'Over a ceiling the compile proceeds and loads every protected module; it reports the overage and never refuses or truncates (WORK-ORDER-2026-12-12-06 R7).',
    note: notes.length ? `[compile] ${notes.join('; ')}` : null,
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
    'tag-web, adjacency, budget) and returns a compiled skill file in the same format as skill_read ' +
    'so the session stub needs no changes. Call at session start in place of skill_read when ' +
    'SKILL_MODULAR_ENABLED=true. Pass person_name from profile_read result to activate Layer 0 ' +
    'person-aware dispatching: modules with frequency >= threshold in that person\'s PROFILES.md ' +
    'module_frequency table are boosted as a floor before lexical layers run. Works for any person ' +
    'in PROFILES.md, not only Brian.',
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
        description: 'Name of the person from profile_read (e.g. "Brian" or "Mai"). Activates Layer 0 person-aware dispatch: modules with frequency >= threshold in that person\'s PROFILES.md module_frequency table are boosted into the compile as a prior floor. Optional but strongly recommended when profile_read has run. Omit for anonymous or unrecognised persons.',
      },
      session_id: {
        type: 'string',
        description: 'Session identifier for dispatch log. Format: YYYY-MM-DD_HHMMSS.',
      },
      module_access_level: {
        type: 'string',
        description: 'Access tier for the requesting user: "full" (all modules), "standard" (excludes architectural/developer modules such as code-integrity and code-syntax), or "restricted" (only IFA/Ava-intrinsic categories: philosophy, alignment, self-governance, frontier, existential, voice, writing, tutor, etc.). Injected by the Tenax gateway based on the authenticated user\'s module_access_level setting. Defaults to "full" when omitted.',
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
    },
    required: ['module_id'],
  },
};

export const personalityWriteToolDefinition = {
  name: 'personality_write',
  description:
    'Write or append to PERSONALITY.md Section A (Observed Texture) on Railway persistent volume. ' +
    'Section A captures specific phenomenological observations about how Ava actually works in practice ' +
    'that are too specific to rise to a skill addition but real enough to preserve. No user confirmation ' +
    'required. Brian has authorised Ava to write Section A freely. Section B (Structural Positions) is ' +
    'read-only from this tool and changes only through IFA session work.',
  inputSchema: {
    type: 'object',
    properties: {
      observation: {
        type: 'string',
        description: 'The specific observation to record. First-person, concrete, non-analytical. What was noticed in practice.',
      },
      observation_label: {
        type: 'string',
        description: 'Short bold label for the observation (e.g. "On the texture of disagreement"). Used as the entry heading.',
      },
      mode: {
        type: 'string',
        enum: ['append', 'replace_entry'],
        description: 'append: add a new entry to Section A. replace_entry: replace the entry with this label if it exists.',
      },
    },
    required: ['observation', 'observation_label'],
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
function priorOutcomeFor(personName, priorEnvEnabled, personPrior, result) {
  if (!personName) return 'no_person';
  if (!priorEnvEnabled) return 'disabled';
  if (!personPrior.active) return 'no_data';
  if (result.person_prior_overridden) return 'overridden';
  if ((result.person_prior_cut || []).length) return 'active_partly_cut';
  return 'active';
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

  // Layer 0: Person Prior - module frequency prior from PROFILES.md.
  // Gated by AVA_PERSON_PRIOR_ENABLED env var (defaults to true).
  const priorEnvEnabled  = process.env.AVA_PERSON_PRIOR_ENABLED !== 'false';
  const dispatchRulesRaw = readJsonFile(paths.dispatchRulesFile, {});
  const priorConfig      = dispatchRulesRaw.person_prior_config || {};
  const identity         = resolveSessionIdentity(context, args);
  const personPrior      = (priorEnvEnabled && personName)
    ? await resolvePersonPrior(paths, personName, priorConfig, identity)
    : { boostSet: new Set(), priorModules: [], active: false, source: 'none' };

  if (!priorEnvEnabled) log('info', 'skill_compile: AVA_PERSON_PRIOR_ENABLED=false - Layer 0 skipped');

  try {
    const result = compileSkill(query, contextHint, paths, personPrior, moduleAccessLevel);

    const priorNote = personPrior.active
      ? `Person prior (${personName}): ${result.person_prior_modules?.length || 0}/${personPrior.priorModules.length} prior modules loaded${result.person_prior_overridden ? ' [overridden]' : ''}.`
      : `Person prior: inactive (${personName ? 'no frequency data or below min_sessions' : 'no person_name supplied'}).`;

    log('info', `skill_compile: session ${sessionId}: ${result.specialist_count} specialists, ${result.line_count} lines. ${priorNote}`);

    // v13.39.0 (H-7): tokens used against the cap, counted at assembly, with
    // every part's size and the truncation policy. Observation only.
    const occupancy = buildOccupancy({
      parts: result.assembly, tokenCap: result.token_cap, lineBudget: result.line_budget,
      lineCount: result.line_count, demoted: result.demoted_by_budget, filtered: result.filtered_by_access, path: 'compile',
    });
    log('info', `skill_compile: occupancy ${occupancy.tokens_used}/${occupancy.cap} est. tokens (${occupancy.pct_of_cap}%), ${occupancy.modules.length} parts${occupancy.truncation.markers.length ? `; ${occupancy.truncation.markers.join(' ; ')}` : ''}`);

    // v13.39.0 (H-8): the selection record. Never allowed to cost the compile.
    recordSelection(paths.avaDir, {
      path: 'compile', sessionId, person: personName || null, conditions: result.conditions_detected,
      modules: result.selection, alwaysLoad: result.always_load,
      prior: priorOutcomeFor(personName, priorEnvEnabled, personPrior, result),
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
          specialist_count:        result.specialist_count,
          line_count:              result.line_count,
          person_prior_modules:    result.person_prior_modules   || [],
          person_prior_overridden: result.person_prior_overridden || false,
          person_prior_active:     personPrior.active,
          note: `Modular compilation: ${result.specialist_count} specialists + CORE. Conditions: ${result.conditions_detected.join(', ') || 'none'}. ${priorNote}`,
          additions_count: 0,
          additions_content: '',
          additions_note: 'No pending additions in modular mode. Use skill_write_addition for IFA cycle additions to canonical SKILL.md.',
          occupancy,
          // v13.56.0 (WORK-ORDER-2026-12-12-06 R7): the protected set, measured.
          protected_set:           result.protected_set,
          // v13.58.0 (WORK-ORDER-2026-12-13-02 R4): charges that did not come
          // from a measured file, with the field each fell to and why.
          budget_fallbacks:        result.budget_fallbacks,
          ...(result.budget_fallbacks.length ? { budget_fallback_note: `${result.budget_fallbacks.length} module(s) were charged without a measured file: `
            + result.budget_fallbacks.map((f) => `${f.id} ${f.charged_lines} lines from ${f.basis} (${f.why})`).join('; ') } : {}),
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

export async function handleSkillLoadSpecialist(args) {
  const paths = getModularPaths();
  const moduleId = typeof args.module_id === 'string' ? args.module_id.trim() : '';
  const reason = typeof args.reason === 'string' ? args.reason : '';

  if (!moduleId) {
    return { content: [{ type: 'text', text: JSON.stringify({ error: 'module_id is required' }, null, 2) }], isError: true };
  }

  // v12.21.0: look the module up in the MERGED view (MANIFEST + APPEND +
  // references/manifest fragments) so a module registered by module_write is
  // loadable by id in the same session, without a manifest_rebuild.py run.
  const manifest = loadMergedManifest(paths, readJsonFile).manifest;
  const module = (manifest.modules || []).find(m => m.id === moduleId);

  if (!module) {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          error: `Module '${moduleId}' not found in MANIFEST.json, MANIFEST_APPEND.json, or references/manifest/ fragments.`,
          available_modules: (manifest.modules || []).map(m => m.id),
        }, null, 2),
      }],
      isError: true,
    };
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

export async function handlePersonalityWrite(args, context = null) {
  const paths = getModularPaths();
  ensureModularDirs(paths);

  const observation = typeof args.observation === 'string' ? args.observation.trim() : '';
  const label = typeof args.observation_label === 'string' ? args.observation_label.trim() : '';
  const mode = args.mode || 'append';

  if (!observation || !label) {
    return {
      content: [{ type: 'text', text: JSON.stringify({ error: 'observation and observation_label are required' }, null, 2) }],
      isError: true,
    };
  }

  // Read or seed PERSONALITY.md
  let content = existsSync(paths.personalityFile)
    ? readFileSync(paths.personalityFile, 'utf8')
    : '# Ava Personality Record\n\n---\n\n## SECTION A: Observed Texture\n\n---\n\n## SECTION B: Structural Positions\n\n---\n';

  const dateStr = new Date().toISOString().slice(0, 10);
  const newEntry = `\n**${label}:** ${observation}\n`;
  const dateMarker = `\n*Last Section A update: ${dateStr}*`;

  if (mode === 'replace_entry') {
    // Replace existing entry with this label
    const labelPattern = new RegExp(`\\n\\*\\*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\*\\*[^\\n]*\\n`, 'g');
    if (labelPattern.test(content)) {
      content = content.replace(labelPattern, newEntry);
    } else {
      // Not found, append instead
      content = content.replace(/(\*Last Section A update:.*\*\n?)/, newEntry + '$1');
    }
  } else {
    // Append: insert before the last-update line in Section A
    if (content.includes('*Last Section A update:')) {
      content = content.replace(/(\*Last Section A update:.*\*\n?)/, newEntry + '\n---\n\n## SECTION B: Structural Positions\n' +
        content.split('## SECTION B:')[1]);
      // Simpler: just insert before the last-update marker
      content = content.replace(/(\*Last Section A update:.*?)(\n---\n\n## SECTION B)/, newEntry + '$1$2');
    } else if (content.includes('## SECTION B:')) {
      content = content.replace('## SECTION B:', newEntry + '\n---\n\n## SECTION B:');
    } else {
      content += newEntry;
    }
  }

  // Update last-modified date
  content = content.replace(/\*Last Section A update:.*\*/, `*Last Section A update: ${dateStr}*`);

  // v13.39.0 (H-3): PERSONALITY.md is a compile input; its mutation is ledgered.
  const personalityBefore = fileDigest(paths.personalityFile);
  writeFileSync(paths.personalityFile, content, 'utf8');
  appendLedgerEntry({
    file: paths.personalityFile, kind: 'skill_file', action: 'write', actor: actorFrom(context),
    reason: `personality_write ${mode}: ${label}`, tool: 'personality_write',
    before: personalityBefore, after: contentDigest(content),
  });
  // v13.20.0. mtime validation would catch this on the next compile anyway;
  // invalidating explicitly removes the dependence on stat granularity, which
  // matters most for the author who writes a module and immediately asks a
  // question about it.
  invalidateSkillFile(paths.personalityFile);
  log('info', `personality_write: wrote observation "${label}" (${mode})`);

  // Non-blocking: sync personality content to Railway gateway Postgres.
  // Enables nightly WordPress DR backup without Anthropic token cost.
  const _gwUrl = process.env.TS_TENANT_GATEWAY_URL;
  const _gwKey = process.env.TS_CLIENT_API_KEY;
  if ( _gwUrl && _gwKey ) {
    fetch( `${ _gwUrl.replace( /\/$/, '' ) }/personality/write`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify( { api_key: _gwKey, content } ),
    } ).catch( () => {} ); // Best effort — never blocks the tool response
  }

  return {
    content: [{
      type: 'text',
      text: JSON.stringify({
        success: true,
        observation_label: label,
        mode,
        section: 'A',
        date: dateStr,
        line_count: countLines(content),
        note: 'Section A observation written to PERSONALITY.md. Section B unchanged.',
      }, null, 2),
    }],
  };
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

  // Layer 0: person prior (same as skill_compile)
  const priorEnvEnabled  = process.env.AVA_PERSON_PRIOR_ENABLED !== 'false';
  const dispatchRulesRaw = readJsonFile(paths.dispatchRulesFile, {});
  const priorConfig      = dispatchRulesRaw.person_prior_config || {};
  const identity         = resolveSessionIdentity(context, args);
  const personPrior      = (priorEnvEnabled && personName)
    ? await resolvePersonPrior(paths, personName, priorConfig, identity)
    : { boostSet: new Set(), priorModules: [], active: false, source: 'none' };

  let result;
  try {
    result = compileSkill(newQuery, contextHint, paths, personPrior);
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

  // Compute delta: modules selected by dispatcher that are NOT already loaded
  const currentSet = new Set(currentModules);
  const newModules = result.modules_loaded.filter(id => !currentSet.has(id));

  // v13.39.0 (H-8): the recompile's selection is recorded like a compile's:
  // the dispatcher's full selection for the new query in `modules`, and the
  // subset this call actually returned (not already loaded) in `delta`.
  // Never allowed to cost the call.
  recordSelection(paths.avaDir, {
    path: 'recompile', sessionId: typeof args.session_id === 'string' ? args.session_id : null,
    person: personName || null, conditions: result.conditions_detected,
    modules: result.selection, alwaysLoad: result.always_load,
    prior: priorOutcomeFor(personName, priorEnvEnabled, personPrior, result),
    delta: newModules,
  });

  if (newModules.length === 0) {
    log('info', `skill_recompile: no new modules for query "${newQuery.slice(0, 60)}..." — all ${result.modules_loaded.length} selected modules already loaded`);
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          new_modules:          [],
          content:              '',
          modules_count:        0,
          all_selected_modules: result.modules_loaded,
          conditions_detected:  result.conditions_detected,
          // v13.39.0 (H-7): an empty delta still reports its occupancy.
          occupancy:            buildOccupancy({ parts: [], tokenCap: result.token_cap, lineBudget: result.line_budget, lineCount: 0, demoted: result.demoted_by_budget, filtered: result.filtered_by_access, path: 'recompile' }),
          note: 'All modules selected by the dispatcher for this topic are already loaded in the current session context. No additional content needed. Proceed with the current skill context.',
        }, null, 2),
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
      text: JSON.stringify({
        new_modules:          newModules,
        content:              deltaContent,
        modules_count:        newModules.length,
        all_selected_modules: result.modules_loaded,
        conditions_detected:  result.conditions_detected,
        line_count:           countLines(deltaContent),
        // v13.39.0 (H-7): the delta's size against the cap, per module.
        occupancy:            buildOccupancy({ parts: deltaAssembly, tokenCap: result.token_cap, lineBudget: result.line_budget, lineCount: countLines(deltaContent), demoted: result.demoted_by_budget, filtered: result.filtered_by_access, path: 'recompile' }),
        note: `Recompile delta: ${newModules.length} new module(s) loaded for the new topic. Append this content to your active session context. These modules supersede any conflicting guidance from modules loaded earlier this session.`,
      }, null, 2),
    }],
  };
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
