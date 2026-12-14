// src/tests/wo-2026-12-14-01.test.js  (claude-connector v13.60.0; CHANGED 13.61.0, 13.62.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-14-01, "the admission gate and what selection is actually
// doing", revision 2, first pass (R9): R1, R2, R4, R6, R7 and Part L (R10,
// R11, R12). R3 and R5 land in a separate release and are not tested here.
//
// Drives the real skill_compile handler and the consistency audit against
// throwaway volumes, and the exported pure functions. Volumes are temp
// directories; nothing outside them is written.
// ---------------------------------------------------------------------------

import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.TS_CLIENT_MODE = 'owner';
process.env.SELF_MODEL_ENABLED = 'false';
process.env.WP_SKILL_URL = '';
process.env.LOG_LEVEL = 'info';

const SM = await import( '../tools/skill-modular.js' );
const MC = await import( '../tools/module-consistency.js' );
const CS = await import( '../../scripts/wo-2026-12-14-01-ceiling-search.mjs' );

const HERE = dirname( fileURLToPath( import.meta.url ) );
const SRC = join( HERE, '..' );
const body = ( r ) => JSON.parse( r.content[ 0 ].text );

const roots = [];
afterEach( () => { while ( roots.length ) rmSync( roots.pop(), { recursive: true, force: true } ); } );

/** A volume from manifest entries; each entry carries its body. */
function volume( { modules = [], tagWeb = {}, mandatoryForTriggers = {}, rules = { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } }, core = '# Core\nCareful.\n', extra = {} } ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-121401-' ) );
  roots.push( root );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  write( 'CORE.md', core );
  const entries = modules.map( ( { body: b, ...entry } ) => {
    const path = entry.path || `modules/x/${ entry.id }.md`;
    write( path, b || `# ${ entry.id }\n` );
    return { path, ...entry };
  } );
  write( 'MANIFEST.json', JSON.stringify( { budget: {}, tag_web: tagWeb, mandatory_for_triggers: mandatoryForTriggers, modules: entries }, null, 2 ) );
  write( 'DISPATCH_RULES.json', JSON.stringify( rules, null, 2 ) );
  for ( const [ rel, text ] of Object.entries( extra ) ) write( rel, text );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
  return { root, ava };
}

/** Run fn with stderr captured; returns [ result, lines ]. */
async function captured( fn ) {
  const real = process.stderr.write.bind( process.stderr );
  const out = [];
  process.stderr.write = ( chunk ) => { out.push( String( chunk ) ); return true; };
  try { return [ await fn(), out.join( '' ).split( '\n' ).filter( Boolean ) ]; }
  finally { process.stderr.write = real; }
}

/**
 * The Part B shape: a guaranteed anchor whose tag web reaches a neighbour at
 * exactly 5.0, the neighbour declaring a co_load and a requires of its own
 * (the closure), and modules reached by tag web AND by an admitting route.
 */
const B_MODULES = [
  { id: 'anchor', always_load: true, triggers: { keywords: [ 'fern' ] }, adjacency: { co_load: [ 'companion', 'both-co' ] }, requires: [ 'both-req' ] },
  { id: 'neighbour', triggers: { keywords: [ 'fern' ] }, adjacency: { co_load: [ 'neighbour-co' ] }, requires: [ 'neighbour-req' ] },
  { id: 'neighbour-co', triggers: {} },
  { id: 'neighbour-req', triggers: {} },
  { id: 'companion', triggers: {} },
  // Reached by tag web from anchor AND declared co_load by anchor.
  { id: 'both-co', triggers: { keywords: [ 'fern' ] } },
  // Reached by tag web from anchor AND required by anchor.
  { id: 'both-req', triggers: { keywords: [ 'fern' ] } },
  // Reached by tag web from anchor AND matching the query itself.
  { id: 'both-lex', triggers: { keywords: [ 'fern', 'moss' ] } },
  { id: 'lexical', triggers: { keywords: [ 'moss', 'lichen', 'bark' ] } },
];
const B_TAGWEB = { plants: [ 'fern' ] };

describe( 'R1, R2: association does not admit', () => {
  test( 'C2, C4: a tag-web-only arrival is not a candidate; it is recorded as dropped association_only with its contributions', async () => {
    volume( { modules: B_MODULES, tagWeb: B_TAGWEB } );
    const r = body( await SM.handleSkillCompile( { query: 'lichen bark' } ) );
    const rec = Object.fromEntries( r.selection_record.admitted.map( ( a ) => [ a.module_id, a ] ) );
    assert.deepEqual( rec.neighbour, {
      module_id: 'neighbour', score_total: 5, score_earned: 0,
      score_inherited: { amount: 5, contributors: [ { from: 'anchor', layer: 'layer2', contribution: 5 } ] },
      admitting_layer: null, protected: false, protection_rule: null, reachable_via_co_load: false,
      tag_web_sources: [ { id: 'anchor', contribution: 5 } ], demoted: false, loaded: false, dropped_as: 'association_only',
    } );
    assert.ok( ! r.modules_loaded.includes( 'neighbour' ) );
    // both-lex matches 'moss', not this query, so here it too is tag web alone.
    assert.deepEqual( r.selection_record.admission_gate.dropped, { as: 'association_only', count: 2, ids: [ 'neighbour', 'both-lex' ] } );
    assert.ok( ! r.modules_loaded.includes( 'both-lex' ) );
    // C2 over every record: nothing admitted carries tag web as its only contribution.
    for ( const a of r.selection_record.admitted.filter( ( x ) => ! x.dropped_as ) ) {
      const layers = new Set( a.score_inherited.contributors.map( ( c ) => c.layer ) );
      assert.ok( a.score_earned > 0 || [ ...layers ].some( ( l ) => l !== 'layer2' ), `${ a.module_id } is admitted on tag web alone` );
      assert.notEqual( a.admitting_layer, null, a.module_id );
    }
    // C4: the summary names the pool, the arrivals and the dropped ids.
    assert.deepEqual( [ r.summary.admitted_pool, r.summary.arrived, r.summary.dropped_association_only.count, r.summary.dropped_association_only.ids ],
      [ r.selection_record.admitted.length - 2, r.selection_record.admitted.length, 2, [ 'neighbour', 'both-lex' ] ] );
    assert.match( r.summary.dropped_association_only.why, /third module's vocabulary/ );
  } );

  test( 'R1: a dropped arrival seeds nothing: its co_load and requires are not candidates (the closure is cut)', async () => {
    volume( { modules: B_MODULES, tagWeb: B_TAGWEB } );
    const r = body( await SM.handleSkillCompile( { query: 'lichen bark' } ) );
    const ids = r.selection_record.admitted.map( ( a ) => a.module_id );
    assert.ok( ! ids.includes( 'neighbour-co' ), 'a co_load of a dropped arrival is not reached' );
    assert.ok( ! ids.includes( 'neighbour-req' ), 'a requires of a dropped arrival is not reached' );
    assert.ok( ! r.modules_loaded.includes( 'neighbour-co' ) && ! r.modules_loaded.includes( 'neighbour-req' ) );
    // P6, C4: what the dropped arrivals would have pulled in is named, with its source.
    assert.deepEqual( r.selection_record.admission_gate.not_reached_via_dropped, [ { id: 'neighbour-co', via: [ 'neighbour' ] }, { id: 'neighbour-req', via: [ 'neighbour' ] } ] );
    assert.deepEqual( r.summary.dropped_association_only.not_reached_via_dropped, [ 'neighbour-co', 'neighbour-req' ] );
  } );

  test( 'C3: a module reached by layer 1 and tag web is admitted at layer1 and not dropped', async () => {
    volume( { modules: B_MODULES, tagWeb: B_TAGWEB } );
    const r = body( await SM.handleSkillCompile( { query: 'moss' } ) );
    const rec = r.selection_record.admitted.find( ( a ) => a.module_id === 'both-lex' );
    assert.deepEqual( [ rec.admitting_layer, rec.dropped_as, rec.loaded, rec.score_earned ], [ 'layer1', null, true, 2 ] );
    assert.ok( ! r.selection_record.admission_gate.dropped.ids.includes( 'both-lex' ) );
  } );

  test( 'C3 (F4, the premise read in the code): reached by tag web AND by co_load or requires, a module is admitted at layer3 or layer4 and its total is raised', async () => {
    volume( { modules: B_MODULES, tagWeb: B_TAGWEB } );
    const r = body( await SM.handleSkillCompile( { query: 'lichen bark' } ) );
    const rec = Object.fromEntries( r.selection_record.admitted.map( ( a ) => [ a.module_id, a ] ) );
    // On 13.59.0 layer 3 skipped a module tag web had already added, so a
    // post-hoc filter on admitting_layer layer2 would have dropped both.
    assert.deepEqual( [ rec[ 'both-co' ].admitting_layer, rec[ 'both-co' ].dropped_as, rec[ 'both-co' ].score_total, rec[ 'both-co' ].loaded ], [ 'layer3', null, 5, true ] );
    assert.deepEqual( [ rec[ 'both-req' ].admitting_layer, rec[ 'both-req' ].dropped_as, rec[ 'both-req' ].score_total, rec[ 'both-req' ].loaded ], [ 'layer4', null, 10, true ] );
    assert.deepEqual( rec[ 'both-co' ].tag_web_sources, [ { id: 'anchor', contribution: 5 } ], 'tag web still appears in tag_web_sources' );
    assert.deepEqual( r.selection_record.admission_gate.raised_by_tag_web.sort(), [ 'both-co', 'both-req' ] );
    assert.ok( ! rec[ 'both-co' ].protected, 'a raised total protects nothing (protection reads the own layer-1 score)' );
  } );

  test( 'C1: the Part F4 query counts 0 after R1', async () => {
    volume( { modules: B_MODULES, tagWeb: B_TAGWEB } );
    const r = body( await SM.handleSkillCompile( { query: 'lichen bark' } ) );
    assert.equal( r.selection_record.f4_query.count, 0 );
    assert.equal( r.summary.f4_query.count, 0 );
    assert.ok( r.selection_record.admitted.every( ( a ) => a.admitting_layer !== 'layer2' ) );
  } );

  test( 'R2: ADMISSION_RULES is frozen, names six admitting routes, and lists tag web as not admitting with its reason', () => {
    const R = SM.ADMISSION_RULES;
    assert.ok( Object.isFrozen( R ) && Object.isFrozen( R.admits ) && Object.isFrozen( R.does_not_admit ) );
    assert.deepEqual( R.admits.map( ( a ) => a.layer ), [ 'layer0', 'layer1', 'person_prior', 'layer3', 'layer4', 'learned_linkage' ] );
    assert.ok( ! R.admits.some( ( a ) => a.layer === 'layer2' || a.route === 'tag_web' ) );
    assert.deepEqual( R.does_not_admit.map( ( a ) => [ a.route, a.layer ] ), [ [ 'tag_web', 'layer2' ] ] );
    assert.match( R.does_not_admit[ 0 ].reason, /third module's vocabulary/ );
    assert.equal( R.dropped_as, 'association_only' );
  } );

  test( 'R2: admittingLayerOf reads ADMISSION_RULES: a layer2 set is never returned, and precedence is the named order', () => {
    const sets = { layer2: { x: 5 }, layer3: { y: 0.7 }, layer4: { y: 1 }, layer1: { z: 2 }, layer0: new Set( [ 'z' ] ), learned_linkage: new Set( [ 'w' ] ) };
    assert.equal( SM.admittingLayerOf( 'x', sets ), null, 'tag web alone is not an admitting route' );
    assert.equal( SM.admittingLayerOf( 'y', sets ), 'layer3' );
    assert.equal( SM.admittingLayerOf( 'z', sets ), 'layer0' );
    assert.equal( SM.admittingLayerOf( 'w', sets ), 'learned_linkage' );
  } );

  test( 'R1: applyAdmissionGate raises an admitted candidate, drops a tag-web-only arrival, and does not mutate its input', () => {
    const cands = { a: 2, b: 0.7 };
    const g = SM.applyAdmissionGate( cands, { b: 5, c: 5, a: 1 } );
    assert.deepEqual( g, { scores: { a: 2, b: 5 }, dropped: [ 'c' ], raised: [ 'b', 'a' ] } );
    assert.deepEqual( cands, { a: 2, b: 0.7 } );
    assert.deepEqual( SM.applyAdmissionGate( { a: 1 }, {} ), { scores: { a: 1 }, dropped: [], raised: [] } );
  } );

  test( 'P3: one gate, one place: applyAdmissionGate is called once, in compileSkill, before layer5Budget (comment-free source)', () => {
    const code = readFileSync( join( SRC, 'tools', 'skill-modular.js' ), 'utf8' ).replace( /\r\n/g, '\n' ).replace( /^\s*(\/\/|\*|\/\*).*$/gm, '' );
    const calls = [ ...code.matchAll( /applyAdmissionGate\(/g ) ].length;
    assert.equal( calls, 2, 'the definition and one call' );
    const compile = code.slice( code.indexOf( 'function compileSkill(' ) );
    assert.ok( compile.indexOf( 'applyAdmissionGate(' ) < compile.indexOf( 'layer5Budget(' ) );
    assert.ok( compile.indexOf( 'applyLearnedLinkages(' ) < compile.indexOf( 'applyAdmissionGate(' ), 'after the map is complete' );
  } );

  test( 'C8, P1: DISPATCH_CONSTANTS is unchanged', () => {
    assert.deepEqual( { ...SM.DISPATCH_CONSTANTS }, { guaranteed_seed: 10, lexical_admit: 2, high_confidence: 5, tag_web_multiplier: 0.5, co_load_score: 0.7, weak_co_load_score: 0.3, person_prior_score: 3.0, learned_linkage_score: 0.5 } );
  } );

  test( 'C10: the compile still names the seed, the constants as read and the unread DISPATCH_RULES keys', async () => {
    volume( { modules: B_MODULES, tagWeb: B_TAGWEB, rules: { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] }, layer2_tag_web: {} } } );
    const r = body( await SM.handleSkillCompile( { query: 'moss' } ) );
    assert.equal( r.summary.seed_as_read, 10 );
    assert.deepEqual( r.selection_record.constants_as_read, { ...SM.DISPATCH_CONSTANTS } );
    assert.deepEqual( r.selection_record.dispatch_rules_unread, [ 'layer2_tag_web' ] );
  } );
} );

describe( 'R4: the condition detector returns its evidence', () => {
  test( 'each condition comes with the span that fired it; the v13.59.0 tests are unchanged in what fires', () => {
    const D = SM.detectTriggerConditions;
    assert.deepEqual( D( 'Ava, write a funny joke to Sam' ), [
      { condition: 'real_mode', matched: [ 'ava,' ] }, { condition: 'ava_trigger', matched: [ 'ava,' ] },
      { condition: 'writing_task_named_recipient', matched: [ 'write', 'to' ] },
      { condition: 'creative_fiction', matched: [ 'write a' ] },
      // The leftmost match of the v13.59.0 alternation, as .test() found it.
      { condition: 'humour_production', matched: [ 'write a funny' ] },
    ] );
    assert.deepEqual( D( 'hi ava' ), [ { condition: 'real_mode', matched: [ 'hi ava' ] }, { condition: 'ava_trigger', matched: [ 'hi ava' ] } ] );
    assert.deepEqual( D( '[REAL-MODE] go' ), [ { condition: 'real_mode', matched: [ '[real-mode]' ] }, { condition: 'ava_trigger', matched: [ '[real-mode]' ] } ] );
    assert.deepEqual( D( 'who are you, really' ), [ { condition: 'ava_self_reference', matched: [ 'who are you' ] } ] );
    assert.deepEqual( D( 'nothing here' ), [] );
    assert.deepEqual( D( '' ), [] );
    // CHANGED 13.61.0 (R5): on 13.60.0 "please read the file" fired
    // book_reading on [ 'read' ]. It now needs a reading object and a reading
    // act, and is matched [ object, act ]. (Pass 2: wo-2026-12-14-01-pass2.test.js.)
    assert.deepEqual( D( 'please read the file' ), [] );
    assert.deepEqual( D( 'please read the chapter' ), [ { condition: 'book_reading', matched: [ 'chapter', 'read' ] } ] );
  } );

  test( 'C6: the compile log names the span for every condition that fired, or says none fired', async () => {
    volume( { modules: B_MODULES } );
    const [ res, out ] = await captured( () => SM.handleSkillCompile( { query: 'read the chapter, then tell a joke' } ) );
    const line = out.find( ( l ) => l.includes( 'skill-modular: conditions detected: ' ) );
    // CHANGED 13.61.0 (R5): book_reading is matched [ object, act ].
    assert.match( line, /conditions detected: book_reading on "chapter" \+ "read"; humour_production on "joke" \(tested against the query, 34 characters/ );
    assert.deepEqual( body( res ).selection_record.condition_evidence, [ { condition: 'book_reading', matched: [ 'chapter', 'read' ] }, { condition: 'humour_production', matched: [ 'joke' ] } ] );
    assert.deepEqual( body( res ).conditions_detected, [ 'book_reading', 'humour_production' ], 'the names array keeps its shape for its consumers' );
    const [ , out2 ] = await captured( () => SM.handleSkillCompile( { query: 'moss' } ) );
    assert.ok( out2.some( ( l ) => /conditions detected: none fired \(/.test( l ) ) );
  } );

  test( 'R4: a condition still promotes its mandatory_for_triggers modules, and the evidence names the word', async () => {
    volume( { modules: [ ...B_MODULES, { id: 'reader', triggers: {} } ], mandatoryForTriggers: { book_reading: [ 'reader' ] } } );
    // CHANGED 13.61.0 (R5): on 13.60.0 the query was "read the file", which no
    // longer fires book_reading.
    const r = body( await SM.handleSkillCompile( { query: 'reading the memoir' } ) );
    assert.ok( r.modules_loaded.includes( 'reader' ) );
    assert.deepEqual( r.summary.conditions, [ { condition: 'book_reading', matched: [ 'memoir', 'reading' ] } ] );
  } );
} );

describe( 'R6, R7: the protected set by rule, and the scored text on the summary line', () => {
  test( 'R6, C9: one line gives the count by rule, with ids for high_confidence and person_prior; what protects is unchanged', async () => {
    volume( { modules: [ ...B_MODULES, { id: 'declared', mandatory: true, triggers: {} } ], tagWeb: B_TAGWEB } );
    const [ res, out ] = await captured( () => SM.handleSkillCompile( { query: 'moss lichen bark' } ) );
    const lines = out.filter( ( l ) => l.includes( '[compile] protected by rule ' ) );
    assert.equal( lines.length, 1 );
    const p = JSON.parse( lines[ 0 ].slice( lines[ 0 ].indexOf( '{' ) ) );
    assert.deepEqual( p, { total: 3, always_load: 1, mandatory: 1, high_confidence: { count: 1, ids: [ 'lexical' ] }, person_prior: { count: 0, ids: [] } } );
    const r = body( res );
    assert.deepEqual( r.summary.protected_by_rule, p );
    // Protection reads the module's own layer-1 score: the rules by id.
    const rules = Object.fromEntries( r.selection_record.admitted.filter( ( a ) => a.protected ).map( ( a ) => [ a.module_id, a.protection_rule ] ) );
    assert.deepEqual( rules, { anchor: 'always_load', declared: 'mandatory', lexical: 'high_confidence' } );
  } );

  test( 'R6: protectedByRuleOf is pure and counts from the records', () => {
    assert.deepEqual( SM.protectedByRuleOf( [
      { module_id: 'a', protected: true, protection_rule: 'person_prior' }, { module_id: 'b', protected: false, protection_rule: null },
      { module_id: 'c', protected: true, protection_rule: 'high_confidence' }, { module_id: 'd', protected: true, protection_rule: 'always_load' },
    ] ), { total: 3, always_load: 1, mandatory: 0, high_confidence: { count: 1, ids: [ 'c' ] }, person_prior: { count: 1, ids: [ 'a' ] } } );
    assert.deepEqual( SM.protectedByRuleOf( [] ), { total: 0, always_load: 0, mandatory: 0, high_confidence: { count: 0, ids: [] }, person_prior: { count: 0, ids: [] } } );
  } );

  test( 'R7: the summary line carries query_chars and context_hint_chars', async () => {
    volume( { modules: B_MODULES } );
    const [ , out ] = await captured( () => SM.handleSkillCompile( { query: 'moss on the north side', context_hint: 'moss on the' } ) );
    const line = out.find( ( l ) => l.includes( '[compile] summary ' ) );
    const s = JSON.parse( line.slice( line.indexOf( '{' ) ) );
    assert.equal( s.scored_text.query_chars, 22 );
    assert.equal( s.scored_text.context_hint_chars, 11 );
  } );
} );

describe( 'Part L: the always-load ceiling is removed, the measurement stays', () => {
  const ALWAYS = [ { id: 'a1', always_load: true, body: 'x'.repeat( 400 ) }, { id: 'm1', mandatory: true, body: 'y'.repeat( 200 ) }, { id: 'plain', body: 'z'.repeat( 50 ), triggers: { keywords: [ 'moss' ] } } ];

  test( 'C11, C12: C-E and always_load_aggregate report bytes, estimated tokens, the estimator, the count and each module, and no ceiling', async () => {
    volume( { modules: ALWAYS, core: 'c'.repeat( 100 ) } );
    const out = MC.runConsistencyAudit( { checks: [ 'C-E' ] } );
    const e = out.advisory[ 'C-E' ];
    const g = out.always_load_aggregate;
    assert.deepEqual( [ g.always_load_modules, g.always_load_module_bytes, g.core_bytes, g.aggregate_bytes, g.aggregate_estimated_tokens ], [ 2, 600, 100, 700, 175 ] );
    assert.equal( g.estimator.formula, 'ceil(bytes / 4)' );
    assert.deepEqual( g.modules.map( ( m ) => [ m.id, m.bytes, m.estimated_tokens ] ).sort(), [ [ 'a1', 400, 100 ], [ 'm1', 200, 50 ] ] );
    for ( const k of [ 'token_ceiling', 'headroom_estimated_tokens', 'over_ceiling_estimated_tokens', 'ceiling_kind', 'ceiling_basis', 'ceiling_source' ] ) {
      assert.ok( ! ( k in e ) && ! ( k in g ), k );
    }
    // C11 with the search's own patterns: the audit output asserts no figure
    // and no always-load limit.
    assert.deepEqual( CS.hitsIn( JSON.stringify( { e, g }, null, 1 ) ), [] );
    assert.equal( e.name, 'Aggregate always-load size' );
  } );

  test( 'R10: SKILL_ALWAYS_LOAD_TOKEN_CEILING is no longer read by the audit', async () => {
    volume( { modules: ALWAYS } );
    const a = MC.runConsistencyAudit( { checks: [ 'C-E' ] } ).always_load_aggregate;
    process.env.SKILL_ALWAYS_LOAD_TOKEN_CEILING = '1';
    try {
      const b = MC.runConsistencyAudit( { checks: [ 'C-E' ] } ).always_load_aggregate;
      assert.deepEqual( b, a );
    } finally { delete process.env.SKILL_ALWAYS_LOAD_TOKEN_CEILING; }
    const code = readFileSync( join( SRC, 'tools', 'module-consistency.js' ), 'utf8' ).replace( /^\s*(\/\/|\*|\/\*).*$/gm, '' );
    assert.doesNotMatch( code, /SKILL_ALWAYS_LOAD_TOKEN_CEILING|40000|headroom/ );
  } );

  test( 'C13: the figure changes nothing that loads (env set or unset, identical loaded sets; the compile does not import the audit)', async () => {
    volume( { modules: ALWAYS } );
    const before = body( await SM.handleSkillCompile( { query: 'moss' } ) ).modules_loaded;
    process.env.SKILL_ALWAYS_LOAD_TOKEN_CEILING = '1';
    let after;
    try { after = body( await SM.handleSkillCompile( { query: 'moss' } ) ).modules_loaded; } finally { delete process.env.SKILL_ALWAYS_LOAD_TOKEN_CEILING; }
    assert.deepEqual( after, before );
    const code = readFileSync( join( SRC, 'tools', 'skill-modular.js' ), 'utf8' ).replace( /^\s*(\/\/|\*|\/\*).*$/gm, '' );
    assert.doesNotMatch( code, /module-consistency|SKILL_ALWAYS_LOAD_TOKEN_CEILING/ );
  } );
} );

describe( 'Part L: the volume search and R12 (scripts/wo-2026-12-14-01-ceiling-search.mjs)', () => {
  const R12_MODULE = ( sentence ) => [
    '# meta-dispatch-immutability', '', '## Telemetry carve-out', '',
    `${ sentence } Counting is not scoring.`, '', '## Other', 'Text.', '',
  ].join( '\n' );
  const SEARCH_MODULES = ( sentence ) => [
    { id: 'meta-dispatch-immutability', path: 'modules/meta/meta-dispatch-immutability.md', body: R12_MODULE( sentence ) },
    { id: 'heavy', path: 'modules/x/heavy.md', body: '# Heavy\nThe always-load budget is 40k tokens.\nNot 400000, not 1,240,000.\n', triggers: { keywords: [ 'moss' ] } },
  ];

  test( 'hitsIn: every spelling of the figure is found whole; other numbers are not', () => {
    const h = ( t ) => CS.hitsIn( t ).map( ( x ) => x.pattern );
    assert.deepEqual( h( 'a 40,000-token budget' ), [ 'figure_40000' ] );
    assert.deepEqual( h( 'set 40000 or 40_000 or 40 000' ), [ 'figure_40000' ] );
    assert.deepEqual( h( '40k left' ), [ 'figure_40k' ] );
    assert.deepEqual( h( '400000 and 1,240,000 and 86400000 and 0o040000' ), [] );
    assert.deepEqual( h( 'no published headroom figure' ), [ 'headroom' ] );
    assert.deepEqual( h( 'the always-load budget' ), [ 'always_load_limit' ] );
    assert.deepEqual( h( 'SKILL_ALWAYS_LOAD_TOKEN_CEILING' ), [ 'env_variable' ] );
  } );

  test( 'connectorCategory: runtime, script, test, verifier and the search itself are told apart', () => {
    assert.deepEqual( [ 'src/tools/module-consistency.js', 'scripts/wo-2026-12-12-06-live-check.mjs', 'src/tests/x.test.js', 'scripts/verify-wo-2026-12-14-01-mutations.mjs', 'scripts/wo-2026-12-14-01-ceiling-search.mjs' ].map( CS.connectorCategory ),
      [ 'runtime', 'script', 'test', 'verifier', 'search_tool' ] );
  } );

  test( 'R10, C11, C13: the derived search reports every hit by scope and mark; the dry run writes nothing', async () => {
    const { ava } = volume( { modules: SEARCH_MODULES( CS.R12_SENTENCE ), core: '# Core\nKeep 40,000 tokens of headroom.\n' } );
    const before = readFileSync( join( ava, 'modules/meta/meta-dispatch-immutability.md' ), 'utf8' );
    const { code, report } = await CS.runCeilingSearch( { avaDir: ava, queries: [ 'moss' ] } );
    assert.equal( code, 0 );
    const vol = report.hits.filter( ( h ) => h.scope === 'volume' );
    assert.deepEqual( [ ...new Set( vol.map( ( h ) => h.file ) ) ].sort(), [ 'CORE.md', 'modules/meta/meta-dispatch-immutability.md', 'modules/x/heavy.md' ] );
    assert.ok( vol.filter( ( h ) => h.file === 'CORE.md' ).every( ( h ) => h.mark === 'finding' && h.category === 'core' ) );
    assert.ok( vol.filter( ( h ) => h.module_id === 'meta-dispatch-immutability' ).every( ( h ) => h.mark === 'named' ) );
    assert.ok( vol.some( ( h ) => h.file === 'modules/x/heavy.md' && h.pattern === 'figure_40k' && h.mark === 'finding' ) );
    assert.ok( ! vol.some( ( h ) => /400000|1,240,000/.test( h.match ) ) );
    assert.equal( report.hits.filter( ( h ) => h.scope === 'audit_output' ).length, 0, 'the audit output names no ceiling' );
    assert.ok( report.c13.empty, JSON.stringify( report.c13 ) );
    assert.equal( report.r12.found, 1 );
    assert.equal( report.r12.applied, false );
    // CHANGED 13.62.0 (WORK-ORDER-2026-12-14-02 B-R2): the corrected sentence.
    assert.match( report.r12.after_paragraph, /^The aggregate the loaded set costs is now reported beside those: .* never a decision\. Counting is not scoring\.$/ );
    assert.equal( report.r12.safe_to_apply, true );
    assert.equal( readFileSync( join( ava, 'modules/meta/meta-dispatch-immutability.md' ), 'utf8' ), before, 'the dry run wrote nothing' );
  } );

  test( 'R12 --apply-r12: replaces the one sentence, keeps the rest byte for byte, backs up, verifies and writes one ledger line', async () => {
    const { ava } = volume( { modules: SEARCH_MODULES( 'We are at 61 modules against a\n40,000-token budget with no published headroom figure, and that number should exist.' ) } );
    const file = join( ava, 'modules/meta/meta-dispatch-immutability.md' );
    const before = readFileSync( file, 'utf8' );
    // CHANGED 13.62.0 (P3): --apply-r12 needs Brian's ruling naming the module.
    const RULING = 'Brian, 2026-12-14: apply R12 to meta-dispatch-immutability.';
    const { code, report } = await CS.runCeilingSearch( { avaDir: ava, skipCompile: true, applyR12: true, ruling: RULING } );
    assert.equal( code, 0, JSON.stringify( report.r12 ) );
    assert.equal( report.r12.applied, true );
    const after = readFileSync( file, 'utf8' );
    const at = before.indexOf( 'We are at 61' );
    const end = before.indexOf( 'should exist.' ) + 'should exist.'.length;
    assert.equal( after, before.slice( 0, at ) + CS.R12_REPLACEMENT + before.slice( end ) );
    assert.ok( existsSync( join( ava, report.r12.backup ) ) );
    assert.equal( readFileSync( join( ava, report.r12.backup ), 'utf8' ), before );
    const ledger = readFileSync( join( ava, '.ledger', 'mutations.jsonl' ), 'utf8' ).trim().split( '\n' ).map( ( l ) => JSON.parse( l ) );
    assert.equal( ledger.length, 1 );
    assert.deepEqual( [ ledger[ 0 ].kind, ledger[ 0 ].action ], [ 'module', 'overwrite' ] );
    // Run again: the sentence is gone, so nothing is written (exit 4).
    const again = await CS.runCeilingSearch( { avaDir: ava, skipCompile: true, applyR12: true, ruling: RULING } );
    assert.deepEqual( [ again.code, again.report.r12.found, again.report.r12.applied ], [ 4, 0, false ] );
    assert.equal( readFileSync( file, 'utf8' ), after );
  } );

  test( 'R12: refused when the sentence occurs twice, or the module is not registered', async () => {
    const { ava } = volume( { modules: SEARCH_MODULES( `${ CS.R12_SENTENCE } ${ CS.R12_SENTENCE }` ) } );
    const r = await CS.runCeilingSearch( { avaDir: ava, skipCompile: true, applyR12: true } );
    assert.deepEqual( [ r.code, r.report.r12.found, r.report.r12.applied ], [ 4, 2, false ] );
    const v2 = volume( { modules: [ { id: 'other', body: '# other\n' } ] } );
    const r2 = await CS.runCeilingSearch( { avaDir: v2.ava, skipCompile: true, applyR12: true } );
    assert.equal( r2.code, 3 );
    assert.match( r2.report.r12.why, /not registered/ );
  } );

  // CHANGED 13.62.0 (B-R2, B-R4): the duplicate is now a clause of the
  // corrected sentence, and a duplicate makes the plan unsafe to apply.
  test( 'R12: a replacement sentence the paragraph already holds is named before anything is written', () => {
    const text = `Intro.\n\n${ CS.R12_SENTENCE } It is a measurement, not a score against a ceiling.\n`;
    const p = CS.planR12( text );
    assert.equal( p.found, 1 );
    assert.deepEqual( p.duplicates, [ 'it is a measurement, not a score against a ceiling.' ] );
    assert.equal( p.safe, false );
  } );
} );
