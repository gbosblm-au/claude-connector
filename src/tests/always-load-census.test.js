// src/tests/always-load-census.test.js  (claude-connector v13.50.0, WORK-ORDER-2026-12-02-03 items A and C)
// ---------------------------------------------------------------------------
// The always-load reconciliation (A4), the floor (A5) and the restated
// criterion 8 judge, driven through the real skill_compile handler on
// throwaway volumes. getModularPaths() reads SKILL_FILE_PATH at call time, so
// each volume is a fresh directory and the handler runs unmodified.
// ---------------------------------------------------------------------------

import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SM = await import( '../tools/skill-modular.js' );
const AL = await import( '../tools/always-load-census.js' );
const C8 = await import( '../../scripts/criterion8-check.mjs' );

const fm = ( always ) => `---\nid: x\nalways_load: ${ always }\n---\n`;
const FILES = {
  'CORE.md': '# Core\nAva is careful and direct.\nShe checks her work.\n',
  'PERSONALITY.md': '# Personality\nNotices pauses.\n',
  'modules/meta/meta-trigger.md': '# Trigger\nRecognise the prefix.\n',
  'modules/meta/meta-em-dash.md': `${ fm( true ) }# Em dash\nNever use one.\n`,
  'modules/meta/meta-self-check.md': '# Self check\nDid I answer the question asked?\n',
  'modules/meta/meta-intent.md': `${ fm( true ) }# Intent\nDeclared always in its frontmatter only.\n`,
  'modules/garden/garden.md': '# Garden\nWater deeply and rarely.\n',
  'modules/cooking/cooking.md': '# Cooking\n' + Array.from( { length: 399 }, ( _, i ) => `Step ${ i }: taste.` ).join( '\n' ) + '\n',
};

const volumes = [];
afterEach( () => { while ( volumes.length ) volumes.pop()(); } );

/**
 * A volume in one of the states the order describes.
 * @param {object} o
 * @param {string[]} [o.metaArray]       MANIFEST.json meta_always_load
 * @param {boolean} [o.emDashRegistered] meta-em-dash registered always_load: true in the meta fragment
 * @param {object|null} [o.intentReconciliation] always_load_reconciliation on meta-intent's registration
 * @param {boolean} [o.deleteTriggerFile]
 * @param {object} [o.budget]
 */
function volume( { metaArray = [], emDashRegistered = false, intentReconciliation = null, deleteTriggerFile = false, budget = {} } = {} ) {
  const root = mkdtempSync( join( tmpdir(), 'always-load-vol-' ) );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( join( full, '..' ), { recursive: true } ); writeFileSync( full, text ); };
  for ( const [ rel, text ] of Object.entries( FILES ) ) if ( ! ( deleteTriggerFile && rel === 'modules/meta/meta-trigger.md' ) ) write( rel, text );
  write( 'MANIFEST.json', JSON.stringify( {
    budget,
    ...( metaArray.length ? { meta_always_load: metaArray } : {} ),
    modules: [
      { id: 'meta-trigger', path: 'modules/meta/meta-trigger.md', always_load: true, line_count_estimate: 2, triggers: {} },
      { id: 'garden', path: 'modules/garden/garden.md', line_count_estimate: 2, triggers: { keywords: [ 'garden' ] } },
      { id: 'cooking', path: 'modules/cooking/cooking.md', line_count_estimate: 400, triggers: { keywords: [ 'cooking' ] } },
    ],
  }, null, 2 ) );
  write( 'references/manifest/10-meta.json', JSON.stringify( { source: 'meta', modules: [
    { id: 'meta-self-check', path: 'modules/meta/meta-self-check.md', always_load: true, line_count_estimate: 2 },
    { id: 'meta-em-dash', path: 'modules/meta/meta-em-dash.md', always_load: emDashRegistered, line_count_estimate: 5 },
    { id: 'meta-intent', path: 'modules/meta/meta-intent.md', always_load: false, line_count_estimate: 5,
      ...( intentReconciliation ? { always_load_reconciliation: intentReconciliation } : {} ) },
  ] }, null, 2 ) );
  write( 'DISPATCH_RULES.json', JSON.stringify( { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } } ) );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
  volumes.push( () => rmSync( root, { recursive: true, force: true } ) );
  return { ava, paths: SM.getModularPaths() };
}

const RECORDED = { frontmatter_always_load: true, registered_always_load: false, reason: 'reconciled to the registration (A3): not wanted every turn', recorded: '2026-12-02' };
const run = ( paths ) => AL.runAlwaysLoadCheck( { paths, compile: SM.handleSkillCompile } );

describe( 'A4: the reconciliation, both directions, by a derived walk', () => {
  test( 'the state the order found: the array names a module nothing registers; it is declared, not loaded, and the check fails', async () => {
    const { paths } = volume( { metaArray: [ 'modules/meta/meta-self-check.md', 'modules/meta/meta-trigger.md', 'modules/meta/meta-em-dash.md' ], intentReconciliation: RECORDED } );
    const r = await run( paths );
    assert.equal( r.ok, false );
    assert.deepEqual( r.reconciliation.declared, [ 'meta-em-dash', 'meta-self-check', 'meta-trigger' ] );
    assert.deepEqual( r.reconciliation.registered, [ 'meta-self-check', 'meta-trigger' ] );
    assert.deepEqual( r.reconciliation.loaded, [ 'meta-self-check', 'meta-trigger' ] );
    assert.ok( r.reconciliation.problems.includes( 'declared but not registered (the compile will not load these): meta-em-dash' ) );
    assert.ok( r.reconciliation.problems.includes( 'declared but not loaded: meta-em-dash' ) );
    assert.ok( r.reconciliation.problems.some( ( p ) => /^MANIFEST\.json meta_always_load is present and no code reads it/.test( p ) ) );
    assert.match( r.text, /^\[always-load\] DOES NOT RECONCILE/ );
  } );

  test( 'repaired as ruled (A2 a): no array, the module registered; the frontmatter disagreement recorded; the three sets agree', async () => {
    const { paths } = volume( { emDashRegistered: true, intentReconciliation: RECORDED } );
    const r = await run( paths );
    assert.deepEqual( r.reconciliation.problems, [] );
    assert.equal( r.ok, true );
    const all = [ 'meta-em-dash', 'meta-self-check', 'meta-trigger' ];
    assert.deepEqual( [ r.reconciliation.declared, r.reconciliation.registered, r.reconciliation.loaded ], [ all, all, all ] );
    assert.deepEqual( r.reconciliation.frontmatter_reconciled, [ 'meta-intent' ] );
    assert.match( r.text, /^\[always-load\] RECONCILED\n  declared   \(3\): meta-em-dash, meta-self-check, meta-trigger\n  registered \(3\)/ );
  } );

  test( 'a frontmatter disagreement with no record, or an incomplete record, fails and names the module', async () => {
    for ( const rec of [ null, { ...RECORDED, recorded: 'today' }, { ...RECORDED, reason: 'ok' }, { ...RECORDED, registered_always_load: true } ] ) {
      const { paths } = volume( { emDashRegistered: true, intentReconciliation: rec } );
      const r = await run( paths );
      assert.equal( r.ok, false, JSON.stringify( rec ) );
      assert.deepEqual( r.reconciliation.frontmatter_unrecorded, [ 'meta-intent' ] );
      assert.ok( r.reconciliation.problems.includes( 'frontmatter always_load disagrees with the registration and no reconciliation is recorded on it: meta-intent' ) );
    }
  } );

  test( 'registered but not loaded fails: the file is missing, so the compile skips it', async () => {
    const { paths } = volume( { emDashRegistered: true, intentReconciliation: RECORDED, deleteTriggerFile: true } );
    const r = await run( paths );
    assert.equal( r.ok, false );
    assert.ok( r.reconciliation.problems.includes( 'registered but not loaded: meta-trigger' ) );
    assert.ok( r.reconciliation.problems.includes( 'declared but not loaded: meta-trigger' ) );
    assert.ok( r.reconciliation.problems.includes( 'selected by the compile but not assembled (no file at the resolved path): meta-trigger' ) );
  } );

  test( 'loaded but not registered fails (pure): the comparison is symmetric', () => {
    const r = AL.reconcileAlwaysLoad( { declared: [ 'a' ], registered: [ 'a' ], loaded: [ 'a', 'b' ] } );
    assert.equal( r.ok, false );
    assert.deepEqual( r.problems, [ 'loaded but not registered: b', 'loaded but not declared: b' ] );
    assert.equal( AL.reconcileAlwaysLoad( { declared: [ 'a' ], registered: [ 'a' ], loaded: [ 'a' ] } ).ok, true );
  } );

  test( 'the declared set is walked, not written: a fragment registration nobody listed is found', async () => {
    const { paths } = volume( { emDashRegistered: true, intentReconciliation: RECORDED } );
    const s = AL.walkAlwaysLoadSurfaces( paths );
    assert.deepEqual( s.registrations.filter( ( x ) => x.always_load ).map( ( x ) => `${ x.source }:${ x.id }` ).sort(),
      [ 'MANIFEST.json:meta-trigger', 'references/manifest/10-meta.json:meta-em-dash', 'references/manifest/10-meta.json:meta-self-check' ] );
    assert.equal( s.frontmatter.find( ( f ) => 'meta-intent' === f.id ).frontmatter_always_load, true );
    assert.equal( s.frontmatter.find( ( f ) => 'garden' === f.id ).frontmatter_always_load, null, 'no frontmatter is no claim' );
  } );
} );

describe( 'A5: the floor is the union over what loaded, CORE included, in lines and tokens', () => {
  test( 'every loaded file and CORE.md, summed per file by the compile\'s counters', async () => {
    const { paths } = volume( { emDashRegistered: true, intentReconciliation: RECORDED } );
    const r = await run( paths );
    const files = [ 'modules/meta/meta-em-dash.md', 'modules/meta/meta-self-check.md', 'modules/meta/meta-trigger.md' ];
    const lines = files.reduce( ( n, f ) => n + FILES[ f ].split( '\n' ).length, 0 );
    const tokens = files.reduce( ( n, f ) => n + Math.ceil( FILES[ f ].length / 4 ), 0 );
    assert.deepEqual( [ r.floor.modules.count, r.floor.modules.lines, r.floor.modules.tokens_est ], [ 3, lines, tokens ] );
    assert.deepEqual( [ r.floor.with_core.count, r.floor.with_core.lines, r.floor.with_core.tokens_est ],
      [ 4, lines + FILES[ 'CORE.md' ].split( '\n' ).length, tokens + Math.ceil( FILES[ 'CORE.md' ].length / 4 ) ] );
    assert.equal( r.floor.with_core.bytes, [ 'CORE.md', ...files ].reduce( ( n, f ) => n + Buffer.byteLength( FILES[ f ] ), 0 ) );
    assert.match( r.text, new RegExp( `\\[always-load\\] floor: 3 module\\(s\\): ${ lines } lines, ~${ tokens } est\\. tokens` ) );
    assert.match( r.text, /with CORE\.md: 4 file\(s\)/ );
  } );
} );

describe( 'criterion 8 restated (item C): the three-part property, per query', () => {
  test( 'a small token budget demotes a specialist and the criterion still passes; the demotion is reported per module', async () => {
    // CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R11): the budget is the token ceiling. The ceiling is set
    // from a first compile's own charges: the floor and garden fit, cooking (400 lines) does not, which is
    // the property the test is about. A line budget no longer demotes anything.
    volume( { emDashRegistered: true, intentReconciliation: RECORDED, budget: { max_compiled_tokens: 100000 } } );
    const first = JSON.parse( ( await SM.handleSkillCompile( { query: 'garden and cooking', module_access_level: 'full' } ) ).content[ 0 ].text );
    const charge = ( id ) => first.occupancy.modules.find( ( m ) => m.id === id ).tokens_charged;
    const cap = first.occupancy.modules.filter( ( m ) => m.id !== 'cooking' ).reduce( ( n, m ) => n + m.tokens_charged, 0 ) + Math.floor( charge( 'cooking' ) / 2 );
    volume( { emDashRegistered: true, intentReconciliation: RECORDED, budget: { max_compiled_tokens: cap } } );
    const res = await SM.handleSkillCompile( { query: 'garden and cooking', module_access_level: 'full' } );
    const body = JSON.parse( res.content[ 0 ].text );
    const always = [ 'meta-em-dash', 'meta-self-check', 'meta-trigger' ];
    const ok = C8.judgeCriterion8( { id: 'q1', query: 'garden and cooking', expected: 'garden' }, body, always );
    assert.equal( ok.pass, true, JSON.stringify( ok ) );
    assert.deepEqual( ok.demoted, [ 'cooking' ] );
    assert.deepEqual( body.demotions.map( ( d ) => d.id ), [ 'cooking' ], 'the demotion is reported per module, with its data' );
    const miss = C8.judgeCriterion8( { id: 'q2', query: 'garden and cooking', expected: 'cooking' }, body, always );
    assert.equal( miss.pass, false );
    assert.equal( miss.expected_present, false );
  } );

  test( 'over the token cap fails it; an always_load module demoted or absent fails it', async () => {
    volume( { emDashRegistered: true, intentReconciliation: RECORDED, budget: { max_compiled_tokens: 10 } } );
    const body = JSON.parse( ( await SM.handleSkillCompile( { query: 'garden', module_access_level: 'full' } ) ).content[ 0 ].text );
    const r = C8.judgeCriterion8( { id: 'q', query: 'garden', expected: 'garden' }, body, [ 'meta-trigger' ] );
    assert.deepEqual( [ r.pass, r.over_cap ], [ false, true ] );
    const fake = { modules_loaded: [ 'garden' ], occupancy: { over_cap: false, truncation: { demoted: [ 'meta-trigger' ] } } };
    const d = C8.judgeCriterion8( { id: 'q', query: 'x', expected: 'garden' }, fake, [ 'meta-trigger' ] );
    assert.deepEqual( [ d.pass, d.always_load_demoted, d.always_load_not_loaded ], [ false, [ 'meta-trigger' ], [ 'meta-trigger' ] ] );
    assert.equal( C8.judgeCriterion8( { id: 'q', query: 'x', expected: 'garden' }, { modules_loaded: [ 'garden' ] }, [] ).pass, false, 'no occupancy is not a pass' );
  } );

  test( 'the queries file is checked before anything runs', () => {
    assert.deepEqual( C8.queryFileProblems( [ { id: 'a', query: 'q', expected: 'm' } ] ), [] );
    assert.ok( C8.queryFileProblems( [] ).length );
    assert.ok( C8.queryFileProblems( [ { id: 'a', query: 'q' } ] ).some( ( p ) => /expected/.test( p ) ) );
    assert.ok( C8.queryFileProblems( [ { id: 'a', query: 'q', expected: 'm' }, { id: 'a', query: 'r', expected: 'm' } ] ).some( ( p ) => /repeats/.test( p ) ) );
  } );
} );

describe( 'scope: the compile files are the ones this release says they are', () => {
  // v13.51.0: WORK-ORDER-2026-12-02-04 changes skill-modular.js by Brian's instruction (D1, D2, F1, F2);
  // the pin now names that file as changed in 13.51.0. skill-occupancy.js is still 13.49.0's.
  // CHANGED (13.56.0, WORK-ORDER-2026-12-12-06 R6, R7; Brian's ruling A1 "Honour it."): skill-modular.js
  // changes again (layer0Mandatory reads mandatory: true; the protected-set report), so the pin names
  // 13.56.0's hash. skill-occupancy.js is untouched and keeps 13.49.0's.
  // CHANGED (13.57.0, WORK-ORDER-2026-12-13-01 R5, R7, R8; Brian: "Honour it. The budget is not as critical as
  // originally written"): skill-modular.js changes again (budgetLines charges the measured line count;
  // hydrateLineCounts measures every module; the protected-set report states its population), so the pin
  // names 13.57.0's hash. skill-occupancy.js is untouched and keeps 13.49.0's.
  // CHANGED (13.58.0, WORK-ORDER-2026-12-13-02 R4, R6): skill-modular.js changes again (budget_fallbacks
  // names every charge that did not come from a measured file; the protected-set notes state the whole
  // figure), so the pin names 13.58.0's hash. skill-occupancy.js is untouched and keeps 13.49.0's.
  // CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 Parts C, D, E, G and Amendment 2 R39): both files change.
  // skill-modular.js loses the line ceiling, ranks demotion by earned then total score, reads Layer 0 from
  // the gateway, and records the selection; skill-occupancy.js charges on DeepSeek's 0.3 tokens per
  // character against the 700,000 ceiling. The pin names 13.59.0's hash for both.
  // CHANGED (13.60.0, WORK-ORDER-2026-12-14-01): both files change. skill-modular.js carries the
  // admission gate (R1, R2), the condition evidence (R4) and the protected-by-rule line (R6);
  // skill-occupancy.js changes only in its header prose (R10: the always-load figure is removed).
  // The pin names 13.60.0's hash for both.
  // CHANGED (13.61.0, WORK-ORDER-2026-12-14-01 R3, R5): skill-modular.js changes (keywords at token
  // boundaries; book_reading needs a reading object and a reading act). skill-occupancy.js is untouched
  // and keeps 13.60.0's hash.
  // CHANGED (13.62.0, WORK-ORDER-2026-12-14-02 D-R3): skill-modular.js carries the compile timing on
  // its result and summary line (measurement only). skill-occupancy.js is unchanged.
  // CHANGED (13.63.0, WORK-ORDER-2026-12-14-02 C-R4): skill-modular.js matches phrases and subjects at
  // token boundaries. skill-occupancy.js is unchanged.
  // CHANGED (13.64.0, WORK-ORDER-2026-12-14-03): skill-modular.js gains computeScopeCheck, the scope
  // check's selection moved from server-http.js. The compile is untouched. skill-occupancy.js is unchanged.
  // CHANGED (13.65.0, WORK-ORDER-2026-12-14-04 R1): computeScopeCheck answers with an invalidation, never
  // module text. The compile is untouched. skill-occupancy.js is unchanged.
  // CHANGED (13.66.0, WORK-ORDER-2026-12-14-05): the access filter is one function (filterModuleAccess),
  // called by the compile and both explicit-load tools. skill-occupancy.js is unchanged.
  // CHANGED (13.67.0, WO-2026-12-14-05 Amendment 1): the filter decides on the loader's resolved path; the
  // loaded lists name only assembled modules; the restricted allowlist's frontier and selfgov prefixes.
  // CHANGED (13.69.0, WORK-ORDER-2026-12-15-01): the compile no longer reads PERSONALITY.md, the startup
  // sync is deleted and personality_write writes only the gateway's Postgres row. skill-occupancy.js is unchanged.
  // CHANGED (13.73.0, WORK-ORDER-2026-12-20-01 C5): personality_write gains mode remove_duplicate, names itself as
  // the writer and passes on the gateway's next step. The compile is untouched. skill-occupancy.js is unchanged.
  // CHANGED (13.74.0, WORK-ORDER-2026-12-21-01 Part E item 5): the compile orders the modules it selected by a
  // stable key (every-compile first, then the rest, each by id) and reports module_order. Selection is
  // untouched (wo-2026-12-02-04's 13.50.0 pins still hold, put back in their order). skill-occupancy.js is unchanged.
  test( 'skill-modular.js and skill-occupancy.js carry the 13.74.0 hashes', async () => {
    const { createHash } = await import( 'node:crypto' );
    const sha = ( rel ) => createHash( 'sha256' ).update( readFileSync( new URL( `../tools/${ rel }`, import.meta.url ) ) ).digest( 'hex' );
    assert.equal( sha( 'skill-modular.js' ), 'ceb25a542367e194eb1fc9222fe1324b50ab97b4e34a8c49ee2aedba8afef30b' );
    assert.equal( sha( 'skill-occupancy.js' ), '7c8a82e15365094bca57bfef984e22a7129559c060e3f9c4b79e25cd1bc2f370' );
  } );
} );
