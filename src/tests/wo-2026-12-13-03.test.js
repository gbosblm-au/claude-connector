// src/tests/wo-2026-12-13-03.test.js  (claude-connector v13.59.0; CHANGED 13.60.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-13-03, "the ceilings, the store, and selection", with
// Amendment 2 (Part F, measured not changed). Parts C, D, E, G and F4.
//
// Drives the real skill_compile handler against throwaway volumes and the
// exported pure functions. The gateway is a fetch double where one is needed.
// Volumes are temp directories; nothing outside them is written.
// ---------------------------------------------------------------------------

import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

process.env.TS_CLIENT_MODE = 'owner';
process.env.SELF_MODEL_ENABLED = 'false';
process.env.WP_SKILL_URL = '';
process.env.LOG_LEVEL = 'info';
// The gateway client reads these at import: configured, so Layer 0 reaches the fetch double.
process.env.GATEWAY_URL = 'http://gateway.test.local';
process.env.GATEWAY_ADMIN_KEY = 'test-admin-key';

const SM = await import( '../tools/skill-modular.js' );
const OCC = await import( '../tools/skill-occupancy.js' );

const HERE = dirname( fileURLToPath( import.meta.url ) );
const SRC = join( HERE, '..' );
const body = ( r ) => JSON.parse( r.content[ 0 ].text );
const lines = ( n, word ) => Array.from( { length: n }, ( _, i ) => `${ word } ${ i }.` ).join( '\n' ) + '\n';

const roots = [];
afterEach( () => { while ( roots.length ) rmSync( roots.pop(), { recursive: true, force: true } ); } );

/** A volume from manifest entries; each entry carries its body. */
function volume( { budget = {}, modules = [], tagWeb = {}, rules = { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } } } ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-1303-' ) );
  roots.push( root );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  write( 'CORE.md', '# Core\nCareful.\n' );
  const entries = modules.map( ( { body: b, ...entry } ) => {
    write( entry.path || `modules/x/${ entry.id }.md`, b );
    return { path: `modules/x/${ entry.id }.md`, ...entry };
  } );
  write( 'MANIFEST.json', JSON.stringify( { budget, tag_web: tagWeb, modules: entries }, null, 2 ) );
  write( 'DISPATCH_RULES.json', JSON.stringify( rules, null, 2 ) );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
  return { root, ava };
}

/** Run fn with stderr captured; returns [ result, lines ]. */
async function captured( fn ) {
  const real = process.stderr.write.bind( process.stderr );
  const out = [];
  process.stderr.write = ( chunk, ...rest ) => { out.push( String( chunk ) ); return true; };
  try { return [ await fn(), out.join( '' ).split( '\n' ).filter( Boolean ) ]; }
  finally { process.stderr.write = real; }
}

// ===========================================================================
// Part C and D: one ceiling, tokens, ranked (R2, R4, R6, R7, R8, R9, R11)
// ===========================================================================

describe( 'Parts C and D: the token ceiling is the only ceiling', () => {
  test( 'C2, R2, R11: a one-line line budget demotes nothing; only the token ceiling can', async () => {
    volume( { budget: { max_compiled_lines: 1, core_reserve_lines: 1 }, modules: [
      { id: 'garden', body: lines( 200, 'Water' ), triggers: { keywords: [ 'garden' ] } },
    ] } );
    const r = body( await SM.handleSkillCompile( { query: 'garden' } ) );
    assert.ok( r.modules_loaded.includes( 'garden' ) );
    assert.deepEqual( r.demotions, [] );
    assert.equal( r.summary.ceiling_bound, 'none' );
    assert.deepEqual( r.summary.lines, { returned: r.line_count, enforced: false } );
  } );

  test( 'R6, C7: the unprotected are ranked by own score, then total; a later, stronger lexical match survives a ceiling that holds one', async () => {
    // weak matches once (2), strong matches twice (4) and is registered later, so in candidate
    // order weak comes first. The ceiling holds one of them.
    const mods = [
      { id: 'weak', body: lines( 60, 'Weak' ), triggers: { keywords: [ 'soil' ] } },
      { id: 'strong', body: lines( 60, 'Strong' ), triggers: { keywords: [ 'soil', 'compost' ] } },
    ];
    volume( { modules: mods } );
    const full = body( await SM.handleSkillCompile( { query: 'soil compost' } ) );
    const charge = ( id ) => full.occupancy.modules.find( ( m ) => m.id === id ).tokens_charged;
    const cap = full.token_ceiling.fixed_tokens + charge( 'strong' ) + 5;
    volume( { budget: { max_compiled_tokens: cap }, modules: mods } );
    const r = body( await SM.handleSkillCompile( { query: 'soil compost' } ) );
    assert.ok( r.modules_loaded.includes( 'strong' ), JSON.stringify( r.modules_loaded ) );
    assert.deepEqual( r.demotions.map( ( d ) => [ d.id, d.score_earned, d.score_total ] ), [ [ 'weak', 2, 2 ] ] );
  } );

  // CHANGED 13.60.0 (WORK-ORDER-2026-12-14-01 R1): on 13.59.0 the tag-web
  // neighbour entered the pool at 5 and was demoted before the lexical match
  // (demotions [ 'neighbour' ]). Tag web no longer creates a candidate, so the
  // neighbour never reaches the ceiling: it is recorded as dropped
  // association_only, the lexical match loads, and nothing is demoted. Ranking
  // by own score is still pinned by 'R6, C7' above.
  test( 'R6 (CHANGED 13.60.0): a guaranteed module\'s tag-web neighbour never reaches the ceiling; the lexical match loads', async () => {
    const mods = [
      { id: 'anchor', body: '# Anchor\n', always_load: true, triggers: { keywords: [ 'fern' ] } },
      // The neighbour is the smaller of the two, so a ranking by total would admit it first and the
      // lexical match would then not fit; ranked by own score, the lexical match goes first.
      { id: 'neighbour', body: lines( 20, 'Neighbour' ), triggers: { keywords: [ 'fern' ] } },
      { id: 'lexical', body: lines( 60, 'Lexical' ), triggers: { keywords: [ 'moss' ] } },
    ];
    volume( { modules: mods, tagWeb: { plants: [ 'fern' ] } } );
    const full = body( await SM.handleSkillCompile( { query: 'moss' } ) );
    const rec = ( id ) => full.selection_record.admitted.find( ( a ) => a.module_id === id );
    assert.deepEqual( [ rec( 'neighbour' ).score_total, rec( 'neighbour' ).score_earned, rec( 'neighbour' ).dropped_as, rec( 'neighbour' ).loaded ], [ 5, 0, 'association_only', false ] );
    const charge = ( id ) => full.occupancy.modules.find( ( m ) => m.id === id ).tokens_charged;
    const cap = full.token_ceiling.fixed_tokens + charge( 'anchor' ) + charge( 'lexical' ) + 5;
    volume( { budget: { max_compiled_tokens: cap }, modules: mods, tagWeb: { plants: [ 'fern' ] } } );
    const r = body( await SM.handleSkillCompile( { query: 'moss' } ) );
    assert.ok( r.modules_loaded.includes( 'lexical' ) );
    assert.ok( ! r.modules_loaded.includes( 'neighbour' ) );
    assert.deepEqual( r.demotions.map( ( d ) => d.id ), [] );
  } );

  test( 'R36, R35: each demotion is one log line with its data; the aggregate marker carries the count and no ids', async () => {
    const mods = [ { id: 'big', body: lines( 400, 'Big' ), triggers: { keywords: [ 'oak' ] } } ];
    volume( { budget: { max_compiled_tokens: 50 }, modules: mods } );
    const [ res, out ] = await captured( () => SM.handleSkillCompile( { query: 'oak' } ) );
    const r = body( res );
    const line = out.find( ( l ) => l.includes( 'skill-modular: demoted big ' ) );
    assert.ok( line, out.join( '\n' ) );
    const data = JSON.parse( line.slice( line.indexOf( '{' ) ) );
    assert.deepEqual( Object.keys( data ), [ 'id', 'ceiling', 'score_earned', 'score_total', 'charge_tokens', 'used_tokens', 'allowance_tokens' ] );
    assert.equal( data.ceiling, 'tokens' );
    const marker = r.occupancy.truncation.markers.find( ( m ) => /demoted by the token ceiling/.test( m ) );
    assert.match( marker, /^\[compile\] 1 module\(s\) demoted by the token ceiling/ );
    assert.ok( ! marker.includes( 'big' ) );
  } );

  test( 'C4, R8, R9: the occupancy line names the estimator, its ratio and both bases', async () => {
    volume( { modules: [ { id: 'garden', body: '# Garden\n', triggers: { keywords: [ 'garden' ] } } ] } );
    const [ res, out ] = await captured( () => SM.handleSkillCompile( { query: 'garden' } ) );
    const r = body( res );
    const line = out.find( ( l ) => l.includes( 'skill_compile: occupancy ' ) );
    assert.match( line, /occupancy \d+\/700000 tokens \([\d.]+%\) charged as ceil\(chars × 0\.3\), DeepSeek's published 0\.3 tokens per character; \d+ \([\d.]+%\) on ceil\(chars \/ 4\), which counts about a fifth fewer/ );
    assert.ok( r.occupancy.tokens_used >= r.occupancy.tokens_quarter );
    assert.equal( r.occupancy.basis, OCC.TOKEN_ESTIMATOR );
  } );

  test( 'C5, R7: the default ceiling is 700,000 with its arithmetic; a manifest figure is read with its note', () => {
    assert.equal( OCC.COMPILE_TOKEN_CAP_DEFAULT, 700000 );
    const d = OCC.compileTokenCap( { budget: {} } );
    assert.equal( d.cap, 700000 );
    assert.match( d.arithmetic, /700,000 = the DeepSeek V4 context window of 1,000,000 tokens less 300,000/ );
    const m = OCC.compileTokenCap( { budget: { max_compiled_tokens: 650000, max_compiled_tokens_note: 'chosen' } } );
    assert.deepEqual( [ m.cap, m.arithmetic ], [ 650000, 'chosen' ] );
    assert.equal( OCC.chargeTokens( 1000 ), 300 );
    assert.equal( OCC.quarterTokens( 1000 ), 250 );
  } );

  test( 'R5, C6: no admission path reads core_reserve_lines (comment-free source)', () => {
    const code = readFileSync( join( SRC, 'tools', 'skill-modular.js' ), 'utf8' ).replace( /^\s*(\/\/|\*|\/\*).*$/gm, '' );
    assert.doesNotMatch( code, /core_reserve_lines|max_compiled_lines|frame_lane_lines/ );
  } );
} );

// ===========================================================================
// Part G and F4: the per-compile record (R25, R27, R33 as amended, R37, R39)
// ===========================================================================

describe( 'Part G and Amendment 2 F4: what the compile says about itself', () => {
  const mods = [
    { id: 'anchor', body: '# Anchor\n', always_load: true, triggers: { keywords: [ 'fern' ] }, adjacency: { co_load: [ 'companion' ] } },
    { id: 'neighbour', body: '# Neighbour\n', triggers: { keywords: [ 'fern' ] } },
    { id: 'companion', body: '# Companion\n', triggers: {} },
    { id: 'lexical', body: '# Lexical\n', triggers: { keywords: [ 'moss', 'lichen', 'bark' ] } },
  ];

  test( 'C19, R39: every candidate carries the seven fields, and the Part F4 query is answerable from the record alone', async () => {
    volume( { modules: mods, tagWeb: { plants: [ 'fern' ] } } );
    const r = body( await SM.handleSkillCompile( { query: 'moss lichen bark' } ) );
    const rec = Object.fromEntries( r.selection_record.admitted.map( ( a ) => [ a.module_id, a ] ) );
    for ( const a of r.selection_record.admitted ) {
      for ( const k of [ 'module_id', 'score_total', 'score_earned', 'score_inherited', 'admitting_layer', 'protected', 'protection_rule', 'reachable_via_co_load', 'tag_web_sources' ] ) assert.ok( k in a, `${ a.module_id } ${ k }` );
    }
    assert.deepEqual( [ rec.anchor.admitting_layer, rec.anchor.protected, rec.anchor.protection_rule, rec.anchor.score_total ], [ 'layer0', true, 'always_load', 10 ] );
    // CHANGED 13.60.0 (R1, R2): on 13.59.0 the neighbour was admitted at
    // layer2. Tag web is not an admitting route: it is recorded, not admitted.
    assert.deepEqual( [ rec.neighbour.admitting_layer, rec.neighbour.score_earned, rec.neighbour.score_total, rec.neighbour.protected, rec.neighbour.dropped_as, rec.neighbour.loaded ], [ null, 0, 5, false, 'association_only', false ] );
    assert.deepEqual( rec.neighbour.tag_web_sources, [ { id: 'anchor', contribution: 5 } ] );
    assert.deepEqual( rec.neighbour.score_inherited, { amount: 5, contributors: [ { from: 'anchor', layer: 'layer2', contribution: 5 } ] } );
    assert.deepEqual( [ rec.companion.admitting_layer, rec.companion.score_total, rec.companion.reachable_via_co_load ], [ 'layer3', 0.7, true ] );
    assert.deepEqual( [ rec.lexical.admitting_layer, rec.lexical.score_earned, rec.lexical.protected, rec.lexical.protection_rule ], [ 'layer1', 6, true, 'high_confidence' ] );
    // The query, run on the record: layer2, nothing earned, total at or above 5.
    // CHANGED 13.60.0 (WORK-ORDER-2026-12-14-01 C1): on 13.59.0 it returned
    // [ 'neighbour' ] (count 1). After R1 nothing is admitted at layer2.
    const q = r.selection_record.admitted.filter( ( a ) => a.admitting_layer === 'layer2' && a.score_earned === 0 && a.score_total >= 5 );
    assert.deepEqual( q.map( ( a ) => a.module_id ), [] );
    assert.deepEqual( r.selection_record.f4_query, { rule: 'admitting_layer layer2, score_earned 0, score_total >= 5', count: 0, protected_among_them: 0, protected_total: 2, ids: [] } );
  } );

  test( 'C20: the seed is reported as read, and it is the score a guaranteed module enters at', async () => {
    volume( { modules: mods, tagWeb: { plants: [ 'fern' ] } } );
    const r = body( await SM.handleSkillCompile( { query: 'moss' } ) );
    assert.equal( r.selection_record.constants_as_read.guaranteed_seed, SM.DISPATCH_CONSTANTS.guaranteed_seed );
    assert.equal( r.summary.seed_as_read, 10 );
    assert.equal( r.selection_record.admitted.find( ( a ) => a.module_id === 'anchor' ).score_total, r.summary.seed_as_read );
  } );

  test( 'C13, R25: the scored text is the query and the hint joined by one space, by length and sha256', async () => {
    volume( { modules: mods } );
    const q = 'moss on the north side';
    const hint = 'moss on the';
    const r = body( await SM.handleSkillCompile( { query: q, context_hint: hint } ) );
    const text = `${ q } ${ hint }`;
    assert.deepEqual( r.selection_record.scored_text, { chars: text.length, sha256: createHash( 'sha256' ).update( text ).digest( 'hex' ), query_chars: q.length, context_hint_chars: hint.length } );
  } );

  test( 'C17, C18, R27, R37: one admitted line and one summary line per compile, machine-readable', async () => {
    volume( { modules: mods, tagWeb: { plants: [ 'fern' ] } } );
    const [ , out ] = await captured( () => SM.handleSkillCompile( { query: 'moss lichen bark' } ) );
    const admitted = out.filter( ( l ) => l.includes( '[compile] admitted ' ) );
    const summary = out.filter( ( l ) => l.includes( '[compile] summary ' ) );
    assert.equal( admitted.length, 1 );
    assert.equal( summary.length, 1 );
    const a = JSON.parse( admitted[ 0 ].slice( admitted[ 0 ].indexOf( '{' ) ) );
    assert.deepEqual( a.modules.map( ( m ) => [ m.module_id, m.score_total ] ).sort(), [ [ 'anchor', 10 ], [ 'companion', 0.7 ], [ 'lexical', 6 ], [ 'neighbour', 5 ] ] );
    const s = JSON.parse( summary[ 0 ].slice( summary[ 0 ].indexOf( '{' ) ) );
    // CHANGED 13.60.0 (WORK-ORDER-2026-12-14-01 R1, R4, R6, C4): four keys
    // appended (arrived, dropped_association_only, protected_by_rule,
    // conditions); admitted_pool is the pool past the gate, 3 (it was 4 on
    // 13.59.0, with the tag-web neighbour in it), and the dropped id is named.
    assert.deepEqual( Object.keys( s ), [ 'path', 'ceiling_bound', 'tokens', 'lines', 'admitted_pool', 'loaded', 'demoted', 'protected', 'guaranteed', 'high_confidence',
      'scored_text', 'seed_as_read', 'f4_query', 'person_prior', 'dispatch_rules_unread', 'arrived', 'dropped_association_only', 'protected_by_rule', 'conditions',
      // CHANGED 13.62.0 (WORK-ORDER-2026-12-14-02 D-R3): the compile's timing, appended.
      // CHANGED 13.66.0 (WORK-ORDER-2026-12-14-05 R8, O2): the access block, appended.
      // CHANGED 13.67.0 (Amendment 1): what was selected and not assembled, before it.
      'timing', 'selected_without_file', 'access' ] );
    assert.deepEqual( [ s.admitted_pool, s.arrived, s.protected, s.guaranteed, s.high_confidence, s.lines.enforced, s.tokens.cap ], [ 3, 4, 2, 1, 1, false, 700000 ] );
    assert.deepEqual( [ s.dropped_association_only.count, s.dropped_association_only.ids ], [ 1, [ 'neighbour' ] ] );
  } );

  test( 'R31, R32, R38: the conditions line names what it tested; unread DISPATCH_RULES keys are named', async () => {
    volume( { modules: mods, rules: { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] },
      session_type_profiles: {}, mid_session_auto_expansion: {}, layer1_scoring: { threshold_enter: 2 }, layer2_tag_web: {}, person_prior_config: {} } } );
    const [ res, out ] = await captured( () => SM.handleSkillCompile( { query: 'moss' } ) );
    const line = out.find( ( l ) => l.includes( 'skill-modular: conditions detected: ' ) );
    // CHANGED 13.60.0 (WORK-ORDER-2026-12-14-01 R4, C6): "none" is "none fired".
    assert.match( line, /conditions detected: none fired \(tested against the query, 4 characters: real_mode, ava_trigger, writing_task_named_recipient, creative_fiction, book_reading, ava_self_reference, humour_production; no session-type detector exists/ );
    assert.deepEqual( body( res ).selection_record.dispatch_rules_unread, [ 'layer1_scoring', 'layer2_tag_web', 'mid_session_auto_expansion', 'session_type_profiles' ] );
  } );
} );

// ===========================================================================
// R30: a learned-linkage fire is written
// ===========================================================================

describe( 'R30, C16: fire_count is written on a fire', () => {
  test( 'a fire increments fire_count and sets last_fired_at in DISPATCH_RULES.json; a rule that does not fire is untouched', async () => {
    const v = volume( { modules: [ { id: 'tea', body: '# Tea\n', triggers: {} }, { id: 'coffee', body: '# Coffee\n', triggers: {} } ], rules: {
      layer0_mandatory: { rules: [] },
      learned_linkages: { rules: [
        { id: 'r-tea', trigger_patterns: [ 'oolong' ], module_to_add: 'tea', confidence: 0.7, fire_count: 0 },
        { id: 'r-coffee', trigger_patterns: [ 'espresso' ], module_to_add: 'coffee', confidence: 0.7, fire_count: 4 },
      ] },
    } } );
    const r = body( await SM.handleSkillCompile( { query: 'brew oolong' } ) );
    assert.ok( r.modules_loaded.includes( 'tea' ) );
    assert.deepEqual( r.linkage_fires_recorded, { written: 1, ids: [ 'r-tea' ] } );
    const rules = JSON.parse( readFileSync( join( v.ava, 'DISPATCH_RULES.json' ), 'utf8' ) ).learned_linkages.rules;
    assert.equal( rules[ 0 ].fire_count, 1 );
    assert.match( rules[ 0 ].last_fired_at, /^\d{4}-\d{2}-\d{2}T/ );
    assert.deepEqual( [ rules[ 1 ].fire_count, rules[ 1 ].last_fired_at ], [ 4, undefined ] );
    await SM.handleSkillCompile( { query: 'oolong again' } );
    assert.equal( JSON.parse( readFileSync( join( v.ava, 'DISPATCH_RULES.json' ), 'utf8' ) ).learned_linkages.rules[ 0 ].fire_count, 2 );
  } );

  test( 'a fragment rule is not written to the file, and a write failure is reported, never thrown', () => {
    const v = volume( { modules: [] } );
    const paths = SM.getModularPaths();
    assert.deepEqual( SM.recordLinkageFires( paths, [ { id: 'frag', module: 'x', source: 'fragment' } ] ), { written: 0, ids: [] } );
    writeFileSync( join( v.ava, 'DISPATCH_RULES.json' ), '{not json' );
    const r = SM.recordLinkageFires( paths, [ { id: 'r', module: 'x', source: 'file' } ] );
    assert.equal( r.written, 0 );
    assert.ok( r.error );
  } );
} );

// ===========================================================================
// Part E: Layer 0 from Postgres, one line; PROFILES.md not read
// ===========================================================================

describe( 'Part E: Layer 0', () => {
  const S = SM.PERSON_PRIOR_STATES;
  const id = { tenantId: 't1', userId: '8' };
  const read = ( rows ) => async () => rows;

  test( 'C10, C11, R18: each state is named, and an empty read is "no activations recorded"', async () => {
    const cases = [
      [ { priorEnvEnabled: false, identity: id }, S.DISABLED_BY_ENV, /disabled by AVA_PERSON_PRIOR_ENABLED=false; weighting data was not read/ ],
      [ { priorEnvEnabled: true, priorConfig: { enabled: false }, identity: id }, S.DISABLED_BY_CONFIG, /person_prior_config\.enabled=false/ ],
      [ { priorEnvEnabled: true, identity: id, configured: false }, S.GATEWAY_UNCONFIGURED, /the gateway is not configured/ ],
      [ { priorEnvEnabled: true, identity: { tenantId: null, userId: null }, configured: true }, S.NO_IDENTITY, /carries no tenant and user/ ],
      [ { priorEnvEnabled: true, identity: id, configured: true, readFrequency: read( [] ) }, S.NO_ACTIVATIONS, /no activations recorded for tenant t1 user 8: .*nothing to weight by/ ],
      [ { priorEnvEnabled: true, identity: id, configured: true, readFrequency: read( [ { module_id: 'a', frequency: 0.9, sessions_total: 2 } ] ) }, S.BELOW_MIN_SESSIONS, /weighting data exists .* below the minimum: 1 module row\(s\) over 2 recorded session\(s\), minimum 3/ ],
      [ { priorEnvEnabled: true, identity: id, configured: true, readFrequency: read( [ { module_id: 'a', frequency: 0.2, sessions_total: 5 } ] ) }, S.NONE_OVER_THRESHOLD, /no module reaches frequency 0\.6/ ],
      [ { priorEnvEnabled: true, identity: id, configured: true, readFrequency: async () => { throw new Error( 'boom' ); } }, S.READ_FAILED, /module-frequency read failed .*\(boom\)/ ],
      [ { priorEnvEnabled: true, identity: id, configured: true, readFrequency: read( [ { module_id: 'a', frequency: 0.9, sessions_total: 5 } ] ) }, S.ACTIVE, /active for tenant t1 user 8: 1 module\(s\) at frequency >= 0\.6 over 5 recorded session\(s\)/ ],
    ];
    for ( const [ o, state, line ] of cases ) {
      const p = await SM.resolvePersonPrior( o );
      assert.equal( p.state, state );
      const text = SM.personPriorLine( p, '' );
      assert.match( text, line, state );
      if ( state !== S.ACTIVE ) assert.match( text, /selection proceeds on score alone$/, state );
    }
  } );

  test( 'C10, R15: a compile writes one Layer 0 line and no PROFILES.md or "inactive" line', async () => {
    volume( { modules: [ { id: 'garden', body: '# Garden\n', triggers: { keywords: [ 'garden' ] } } ] } );
    const [ , out ] = await captured( () => SM.handleSkillCompile( { query: 'garden', person_name: 'Brian' } ) );
    assert.equal( out.filter( ( l ) => l.includes( 'layer0 person prior:' ) ).length, 1 );
    assert.ok( ! out.some( ( l ) => /PROFILES\.md|Person prior: inactive|prior injected/.test( l ) ), out.join( '\n' ) );
  } );

  test( 'C9, R13, R17: with tenant and user the compile reads module frequency from the gateway and the prior acts', async () => {
    volume( { modules: [ { id: 'garden', body: '# Garden\n', triggers: { keywords: [ 'garden' ] } }, { id: 'habit', body: '# Habit\n', triggers: {} } ] } );
    const real = globalThis.fetch;
    const seen = [];
    globalThis.fetch = async ( url, init ) => {
      seen.push( { url: String( url ), body: init && init.body ? JSON.parse( init.body ) : null } );
      return new Response( JSON.stringify( { modules: [ { module_id: 'habit', frequency: 0.9, sessions_active: 9, sessions_total: 10 } ] } ), { status: 200 } );
    };
    try {
      const r = body( await SM.handleSkillCompile( { query: 'garden', tenant_id: 't1', user_id: '8' } ) );
      assert.ok( seen.some( ( s ) => s.url.endsWith( '/ti-tools/module-frequency' ) && s.body.tenant_id === 't1' && String( s.body.user_id ) === '8' ), JSON.stringify( seen ) );
      assert.equal( r.person_prior_state, S.ACTIVE );
      assert.ok( r.modules_loaded.includes( 'habit' ) );
      assert.equal( r.selection_record.admitted.find( ( a ) => a.module_id === 'habit' ).admitting_layer, 'person_prior' );
    } finally {
      globalThis.fetch = real;
    }
  } );

  test( 'C8, C12, R22: a derived census of PROFILES.md in the connector source; every hit outside comments is a declared export, a write, a test or a mention', () => {
    const { readdirSync, statSync } = await_fs();
    const files = [];
    const walk = ( d ) => { for ( const f of readdirSync( d ) ) { const p = join( d, f ); if ( statSync( p ).isDirectory() ) { if ( f !== 'tests' && f !== 'node_modules' ) walk( p ); } else if ( /\.(m?js)$/.test( f ) ) files.push( p ); } };
    walk( SRC );
    const hits = {};
    for ( const f of files ) {
      const code = readFileSync( f, 'utf8' ).split( '\n' ).filter( ( l ) => ! /^\s*(\/\/|\*|\/\*)/.test( l ) ).join( '\n' );
      if ( code.includes( 'PROFILES.md' ) ) hits[ f.slice( SRC.length + 1 ) ] = true;
    }
    // The declared set (R22): profiles.js (the export written after a Postgres
    // write, and its path); server-http.js (the export pushed to the gateway as a
    // backup, and the WordPress push receiver that writes it); skillExport.js and
    // volume-snapshot.js (personal files excluded from exports); derivedIndexes.js
    // (the list of canonical files); profiles.js / skill-modular.js user-facing
    // text that says the file is not read.
    assert.deepEqual( Object.keys( hits ).sort(), [ 'server-http.js', 'tools/profiles.js', 'tools/skill-modular.js', 'utils/derivedIndexes.js', 'utils/skillExport.js' ] );
    const sm = readFileSync( join( SRC, 'tools', 'skill-modular.js' ), 'utf8' ).split( '\n' ).filter( ( l ) => ! /^\s*(\/\/|\*|\/\*)/.test( l ) && l.includes( 'PROFILES.md' ) );
    assert.ok( sm.every( ( l ) => /is not read|not from PROFILES\.md|PROFILES\.md is not read/.test( l ) ), sm.join( '\n' ) );
    assert.doesNotMatch( readFileSync( join( SRC, 'tools', 'skill-modular.js' ), 'utf8' ), /profilesFile|readFileSync\(profilesFile|parseModuleFrequency/ );
  } );
} );

function await_fs() {
  // Synchronous fs functions for the census walk.
  return { readdirSync: ( d ) => readdirSyncImpl( d ), statSync: ( p ) => statSyncImpl( p ) };
}
import { readdirSync as readdirSyncImpl, statSync as statSyncImpl } from 'node:fs';

// ===========================================================================
// R1, C1, C5, P4, Part J: the live budget script
// ===========================================================================

describe( 'R1, C1, C5: scripts/wo-2026-12-13-03-budget-update.mjs', () => {
  const B = await_budget();
  const ORDER_BUDGET = { max_compiled_lines: 9200, max_compiled_tokens: 400000, core_reserve_lines: 250, specialist_budget_lines: 650, demotion_order: [ 'weak_co_load' ] };

  test( 'C1: the block is described key by key with what reads it; Part J compares the order\'s figures', async () => {
    const M = await B;
    const d = M.describeBudgetBlock( ORDER_BUDGET, '2026-12-13T00:00:00.000Z' );
    assert.equal( d.read_at, '2026-12-13T00:00:00.000Z' );
    assert.deepEqual( d.keys.map( ( k ) => [ k.key, k.read_by_13_59_0 ] ), [
      [ 'max_compiled_lines', 'no (retired by this order)' ], [ 'max_compiled_tokens', 'yes' ], [ 'core_reserve_lines', 'no (retired by this order)' ],
      [ 'specialist_budget_lines', 'no (retired by this order)' ], [ 'demotion_order', 'no (retired by this order)' ] ] );
    assert.ok( M.compareWithOrder( ORDER_BUDGET ).every( ( c ) => c.agrees ) );
    assert.deepEqual( M.compareWithOrder( { ...ORDER_BUDGET, max_compiled_lines: 12000 } ).filter( ( c ) => ! c.agrees ).map( ( c ) => [ c.key, c.read ] ), [ [ 'max_compiled_lines', 12000 ] ] );
  } );

  test( 'C5, P4: the plan sets two keys and removes none; the diff refuses anything else', async () => {
    const M = await B;
    const before = { budget: { ...ORDER_BUDGET }, modules: [ { id: 'a' } ] };
    const next = M.planBudget( before, 700000, 'arith' );
    assert.deepEqual( next.budget, { ...ORDER_BUDGET, max_compiled_tokens: 700000, max_compiled_tokens_note: 'arith' } );
    assert.deepEqual( M.diffBudget( before, next ), { ok: true, changed_budget_keys: [ 'max_compiled_tokens', 'max_compiled_tokens_note' ], problems: [] } );
    const removed = structuredClone( next ); delete removed.budget.max_compiled_lines;
    assert.deepEqual( M.diffBudget( before, removed ).problems, [ 'budget.max_compiled_lines changed', 'budget.max_compiled_lines was removed' ] );
    const other = structuredClone( next ); other.modules = [];
    assert.deepEqual( M.diffBudget( before, other ).problems, [ 'top-level modules changed' ] );
  } );

  test( 'on a volume: dry run writes nothing; a differing block stops --apply; --apply sets 700,000 with its arithmetic, backs up, and a second run is done', async () => {
    const { spawn } = await import( 'node:child_process' );
    const run = ( args ) => new Promise( ( done ) => {
      const p = spawn( process.execPath, [ join( SRC, '..', 'scripts', 'wo-2026-12-13-03-budget-update.mjs' ), ...args ] );
      let out = '';
      p.stdout.on( 'data', ( c ) => { out += c; } );
      p.stderr.on( 'data', ( c ) => { out += c; } );
      p.on( 'close', ( code ) => done( { code, out } ) );
    } );
    const v = volume( { budget: { ...ORDER_BUDGET } } );
    const path = join( v.ava, 'MANIFEST.json' );
    const before = readFileSync( path, 'utf8' );
    const dry = await run( [ '--volume', v.ava ] );
    assert.equal( dry.code, 0, dry.out );
    assert.match( dry.out, /"max_compiled_lines": 9200/ );
    assert.equal( readFileSync( path, 'utf8' ), before, 'the dry run wrote nothing' );
    const applied = await run( [ '--volume', v.ava, '--apply' ] );
    assert.equal( applied.code, 0, applied.out );
    const after = JSON.parse( readFileSync( path, 'utf8' ) );
    assert.deepEqual( after.budget, { ...ORDER_BUDGET, max_compiled_tokens: 700000, max_compiled_tokens_note: OCC.COMPILE_TOKEN_CAP_ARITHMETIC } );
    assert.match( applied.out, /Backup at .*MANIFEST\.json\.bak-work-order-2026-12-13-03-/ );
    assert.match( ( await run( [ '--volume', v.ava, '--apply' ] ) ).out, /Already done/ );
    // Part J: a block that is not the order's stops --apply.
    const w = volume( { budget: { ...ORDER_BUDGET, max_compiled_lines: 12000 } } );
    const stopped = await run( [ '--volume', w.ava, '--apply' ] );
    assert.equal( stopped.code, 4, stopped.out );
    assert.match( stopped.out, /Part J: the budget read differs from the order's figures on max_compiled_lines \(order 9200, read 12000\)/ );
    assert.equal( JSON.parse( readFileSync( join( w.ava, 'MANIFEST.json' ), 'utf8' ) ).budget.max_compiled_tokens, 400000 );
  } );
} );

function await_budget() {
  return import( '../../scripts/wo-2026-12-13-03-budget-update.mjs' );
}
