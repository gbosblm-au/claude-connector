// src/tests/wo-2026-12-02-04.test.js  (claude-connector v13.51.0, WORK-ORDER-2026-12-02-04; CHANGED 13.60.0, 13.74.0)
// ---------------------------------------------------------------------------
// skill-modular.js: D1 (the access-filter crash), D2 (demotion_order and the
// comments describing a sort), F1 (the recompile delta from the unmerged
// manifest) and F2 (tag-web scores), each driven through the shipped handlers
// on a throwaway volume. getModularPaths() reads SKILL_FILE_PATH at call time.
//
// The 13.50.0 reference values below (FULL_13_50_0) were produced by running
// 13.50.0's handleSkillCompile on this same volume; the D1 hoist and the F2
// repair must reproduce them exactly (criterion 3).
// ---------------------------------------------------------------------------

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const SM = await import( '../tools/skill-modular.js' );

let root;
const body = ( title, n ) => `# ${ title }\n` + Array.from( { length: n }, ( _, i ) => `${ title } line ${ i }.` ).join( '\n' ) + '\n';

/** The volume: MANIFEST.json modules, one fragment-registered specialist, a tag_web link, two access tiers, a tight budget. */
function buildVolume() {
  root = mkdtempSync( join( tmpdir(), 'wo-120204-vol-' ) );
  const ava = join( root, 'skill', 'ava' );
  const w = ( rel, t ) => { const f = join( ava, rel ); mkdirSync( join( f, '..' ), { recursive: true } ); writeFileSync( f, t ); };
  w( 'CORE.md', body( 'Core', 5 ) );
  w( 'PERSONALITY.md', body( 'Personality', 2 ) );
  const files = { 'modules/meta/meta-trigger.md': 3, 'modules/meta/meta-self-check.md': 3, 'modules/garden/garden.md': 30, 'modules/garden/soil.md': 40,
    'modules/cooking/cooking.md': 400, 'modules/philosophy/mind.md': 50, 'modules/code-integrity/review.md': 60, 'modules/garden/compost.md': 20 };
  for ( const [ rel, n ] of Object.entries( files ) ) w( rel, body( rel, n ) );
  w( 'MANIFEST.json', JSON.stringify( {
    budget: { max_compiled_lines: 400, core_reserve_lines: 250, max_compiled_tokens: 100000, specialist_budget_lines: 650,
      demotion_order: [ 'weak_co_load', 'co_load_low_weight', 'co_load_high_weight', 'primary_low_weight' ] },
    tag_web: { garden: [ 'garden', 'soil' ] },
    modules: [
      { id: 'meta-trigger', path: 'modules/meta/meta-trigger.md', always_load: true, line_count_estimate: 4 },
      { id: 'meta-self-check', path: 'modules/meta/meta-self-check.md', always_load: true, line_count_estimate: 4 },
      { id: 'garden', path: 'modules/garden/garden.md', line_count_estimate: 31, triggers: { keywords: [ 'garden' ] } },
      { id: 'soil', path: 'modules/garden/soil.md', line_count_estimate: 41, triggers: { keywords: [ 'soil' ] } },
      { id: 'cooking', path: 'modules/cooking/cooking.md', line_count_estimate: 401, triggers: { keywords: [ 'cooking' ] } },
      { id: 'mind', path: 'modules/philosophy/mind.md', line_count_estimate: 51, triggers: { keywords: [ 'philosophy', 'mind' ] } },
      { id: 'review', path: 'modules/code-integrity/review.md', line_count_estimate: 61, triggers: { keywords: [ 'code', 'debug' ] } },
    ],
  }, null, 2 ) );
  w( 'references/manifest/20-garden.json', JSON.stringify( { source: 'garden', modules: [
    { id: 'compost', path: 'modules/garden/compost.md', line_count_estimate: 21, triggers: { keywords: [ 'compost' ] } } ] }, null, 2 ) );
  w( 'DISPATCH_RULES.json', JSON.stringify( { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [
    { id: 'll-ghost', confidence: 0.9, trigger_patterns: [ 'compost' ], module_to_add: 'ghost-module' } ] } } ) );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
  return ava;
}

before( () => { buildVolume(); } );
after( () => { rmSync( root, { recursive: true, force: true } ); } );

const compile = async ( query, level ) => {
  const res = await SM.handleSkillCompile( { query, module_access_level: level, session_id: 'wo-120204' } );
  return { isError: !! res.isError, body: JSON.parse( res.content[ 0 ].text ) };
};
const sha16 = ( s ) => createHash( 'sha256' ).update( s ).digest( 'hex' ).slice( 0, 16 );

/** Captured from 13.50.0 on this volume: [ modules_loaded, demoted, sha256(content) first 16 hex ]. */
const FULL_13_50_0 = {
  'garden': [ [ 'garden', 'meta-trigger', 'soil', 'meta-self-check' ], [], 'f0a25e9ec52dcd2e' ],
  'soil compost': [ [ 'soil', 'compost', 'meta-trigger', 'garden', 'ghost-module', 'meta-self-check' ], [], 'c9c79d71d6018590' ],
  'philosophy of mind': [ [ 'mind', 'meta-trigger', 'meta-self-check' ], [], 'ebbd06d7b5dd8392' ],
  'debug this code': [ [ 'review', 'meta-trigger', 'meta-self-check' ], [], 'f6f392d27c2a6947' ],
  '.': [ [ 'meta-trigger', 'meta-self-check' ], [], 'd97c0ec6f3941396' ],
};

/**
 * CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R2 route (b), R11): on 13.50.0 to
 * 13.58.0 the volume's 400 / 250 line budget demoted cooking for this query
 * ([ 'meta-trigger', 'garden', 'soil', 'meta-self-check' ], [ 'cooking' ],
 * 64b544b9f3400485). No line figure is a ceiling now, and the volume's
 * 100,000-token ceiling holds all of it, so cooking loads, in candidate order.
 * The other five queries are byte-identical to 13.50.0 still.
 */
const FULL_13_59_0_CHANGED = {
  'garden and cooking': [ [ 'garden', 'cooking', 'meta-trigger', 'soil', 'meta-self-check' ], [], '3ed6752b61cd0cc5' ],
};

/**
 * CHANGED (13.60.0, WORK-ORDER-2026-12-14-01 R1): tag web no longer creates a
 * candidate. On this volume the only tag_web link is garden <-> soil, so the
 * three queries where one of them arrived by tag web alone lose exactly that
 * module, and it is reported as dropped association_only: 'garden' and
 * 'garden and cooking' lose soil, 'soil compost' loses garden. Every other
 * module, the order and the demotions are unchanged, and the three queries with
 * no tag web arrival are byte-identical to 13.50.0 still. Measured by running
 * 13.59.0 and 13.60.0 on this volume side by side.
 */
const FULL_13_60_0_CHANGED = {
  'garden': [ [ 'garden', 'meta-trigger', 'meta-self-check' ], [], '98ac4d832f7cc96a', [ 'soil' ] ],
  // CHANGED 13.67.0 (WO-2026-12-14-05 Amendment 1, Brian's ruling "Stop
  // listing phantoms anywhere"): ghost-module, which nothing registers and
  // which loads no text, is no longer listed; the compiled text is unchanged.
  'soil compost': [ [ 'soil', 'compost', 'meta-trigger', 'meta-self-check' ], [], '857b617d88270eed', [ 'garden' ] ],
  'garden and cooking': [ [ 'garden', 'cooking', 'meta-trigger', 'meta-self-check' ], [], '7619ba64e9e0ed7e', [ 'soil' ] ],
};
const EXPECTED = { ...FULL_13_50_0, ...FULL_13_59_0_CHANGED, ...FULL_13_60_0_CHANGED };

/**
 * CHANGED (13.74.0, WORK-ORDER-2026-12-21-01 Part E item 5): the compile
 * orders what it selected by a stable key (every-compile modules first, then
 * the rest, each by id; meta-self-check still last), not in candidate order.
 * Selection, demotion and every module's bytes are unchanged, so the pins
 * above stay as they were measured: the lists are compared in the stable
 * key's order, and the compiled text is put back into the order each pin
 * listed (module by module, from the files on the volume) before it is
 * hashed against the pin. Nothing is re-measured on the code under test.
 */
const EVERY_COMPILE = new Set( [ 'meta-trigger', 'meta-self-check' ] );
const PATHS = { 'meta-trigger': 'modules/meta/meta-trigger.md', garden: 'modules/garden/garden.md', soil: 'modules/garden/soil.md',
  cooking: 'modules/cooking/cooking.md', mind: 'modules/philosophy/mind.md', review: 'modules/code-integrity/review.md', compost: 'modules/garden/compost.md' };
const stableOrder = ( listed ) => [ ...SM.cacheOrder( listed.filter( ( id ) => id !== 'meta-self-check' ), EVERY_COMPILE ), ...( listed.includes( 'meta-self-check' ) ? [ 'meta-self-check' ] : [] ) ];
const part = ( id ) => '\n\n' + readFileSync( join( root, 'skill', 'ava', PATHS[ id ] ), 'utf8' );
/** The compiled text with its modules put back in the order `listed` gives; throws if the text is not CORE, the modules in the stable order, then the rest. */
function inListedOrder( content, core, listed ) {
  const mods = listed.filter( ( id ) => id !== 'meta-self-check' );
  const now = core + stableOrder( mods ).map( part ).join( '' );
  assert.ok( content.startsWith( now ), 'CORE, then the modules in the stable order, each the bytes of its file' );
  return { modules: mods.map( part ).join( '' ), rest: content.slice( now.length ) };
}

describe( 'D1: standard and restricted compiles no longer throw', () => {
  test( 'criterion 1: a restricted compile returns a skill, filtered to the restricted prefixes', async () => {
    for ( const q of [ 'garden', 'philosophy of mind', 'debug this code', '.' ] ) {
      const r = await compile( q, 'restricted' );
      assert.equal( r.isError, false, `${ q }: ${ r.body.error }` );
      assert.ok( r.body.content && r.body.content.startsWith( '# Core' ), q );
    }
    // CHANGED 13.74.0 (WO-2026-12-21-01 E5): the stable order; the same three modules.
    assert.deepEqual( ( await compile( 'philosophy of mind', 'restricted' ) ).body.modules_loaded, [ 'meta-trigger', 'mind', 'meta-self-check' ] );
    assert.deepEqual( ( await compile( 'garden', 'restricted' ) ).body.modules_loaded, [ 'meta-trigger', 'meta-self-check' ], 'modules/garden/ is not a restricted prefix' );
  } );

  test( 'criterion 2: a standard compile returns a skill, without the developer modules', async () => {
    const debug = await compile( 'debug this code', 'standard' );
    assert.equal( debug.isError, false, debug.body.error );
    assert.deepEqual( debug.body.modules_loaded, [ 'meta-trigger', 'meta-self-check' ], 'modules/code-integrity/ is blocked for standard' );
    const garden = await compile( 'garden', 'standard' );
    // CHANGED 13.60.0 (R1): the 13.60.0 expectation (soil is a tag-web arrival only).
    // CHANGED 13.74.0 (WO-2026-12-21-01 E5): compared in the stable order.
    assert.deepEqual( garden.body.modules_loaded, stableOrder( EXPECTED.garden[ 0 ] ), 'nothing else is blocked' );
  } );

  test( 'criterion 3: a full compile is byte-identical to 13.50.0 for every query: modules, demotions and the compiled text', async () => {
    // CHANGED 13.60.0 (R1): EXPECTED; each query also names the tag-web
    // arrivals the admission gate dropped (none where the 4th slot is absent).
    for ( const [ q, [ modules, demoted, sha, dropped = [] ] ] of Object.entries( EXPECTED ) ) {
      const r = await compile( q, 'full' );
      assert.equal( r.isError, false );
      // CHANGED 13.74.0 (WO-2026-12-21-01 E5): the same modules, in the stable order.
      assert.deepEqual( r.body.modules_loaded, stableOrder( modules ), `${ q }: modules_loaded` );
      assert.deepEqual( r.body.occupancy.truncation.demoted, demoted, `${ q }: demoted` );
      // CHANGED 13.69.0 (WORK-ORDER-2026-12-15-01 R3): the compile no longer
      // reads PERSONALITY.md, which this volume still carries. The 13.50.0
      // pins are kept: putting the personality block back where 13.50.0 put
      // it (after CORE) must give the pinned text exactly, so the block is
      // the only difference.
      const core = body( 'Core', 5 );
      assert.ok( r.body.content.startsWith( core ), `${ q }: CORE first` );
      assert.ok( ! r.body.content.includes( 'Personality line' ), `${ q }: no personality text` );
      // CHANGED 13.74.0 (WO-2026-12-21-01 E5): the modules are put back in the pin's order first.
      const back = inListedOrder( r.body.content, core, modules );
      const as1350 = core + '\n\n' + body( 'Personality', 2 ).trim() + back.modules + back.rest;
      assert.equal( sha16( as1350 ), sha, `${ q }: compiled text` );
      assert.deepEqual( r.body.selection_record.admission_gate.dropped.ids, dropped, `${ q }: dropped association_only` );
    }
  } );
} );

describe( 'D2: demotion_order is not claimed, and no comment describes a sort that does not exist', () => {
  const layer5 = () => {
    const src = readFileSync( new URL( '../tools/skill-modular.js', import.meta.url ), 'utf8' ).replace( /\r\n/g, '\n' );
    const start = src.indexOf( 'function layer5Budget(' );
    return src.slice( start, src.indexOf( '\n}\n', start ) );
  };

  test( 'criterion 4: layer5Budget reads no demotion_order and assigns no demotionOrder', () => {
    const code = layer5().replace( /\/\/.*$/gm, '' );
    assert.doesNotMatch( code, /demotion_order|demotionOrder/ );
  } );

  test( 'criterion 5: its comments describe the order it implements: ranked by own score, then total (R6)', () => {
    // CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 R6; Brian, 2026-12-13: "Earned,
    // then total"): there is now a ranking, and it is rankForAdmission's. The
    // comments must still not claim a sort the code does not perform.
    const fn = layer5();
    assert.doesNotMatch( fn, /sort by score ascending|demote cheapest first|put lower-scored ones first/i );
    assert.match( fn.replace( /\/\/.*$/gm, '' ), /rankForAdmission\(rest, earned, total\)/ );
    assert.doesNotMatch( fn.replace( /\/\/.*$/gm, '' ), /\.sort\(/, 'layer5Budget itself sorts nothing' );
    assert.deepEqual( SM.rankForAdmission( [ 'tagweb5', 'lex2', 'lex4', 'lex4b' ], { lex2: 2, lex4: 4, lex4b: 4 }, { tagweb5: 5, lex2: 2, lex4: 4, lex4b: 9 } ),
      [ 'lex4b', 'lex4', 'lex2', 'tagweb5' ], 'own score first, then total, then candidate order; an inherited 5 ranks below an earned 2' );
  } );
} );

describe( 'F1: the recompile delta comes from the merged manifest', () => {
  const recompile = async () => {
    const lines = [];
    const orig = process.stderr.write.bind( process.stderr );
    process.stderr.write = ( chunk, ...rest ) => { lines.push( String( chunk ) ); return orig( chunk, ...rest ); };
    try {
      const res = await SM.handleSkillRecompile( { new_query: 'soil compost', current_modules: [ 'meta-trigger', 'meta-self-check' ], session_id: 'wo-120204' } );
      return { body: JSON.parse( res.content[ 0 ].text ), lines };
    } finally {
      process.stderr.write = orig;
    }
  };

  test( 'criterion 8: a recompile selecting a fragment-registered module returns its content', async () => {
    const { body } = await recompile();
    assert.ok( body.new_modules.includes( 'compost' ), 'the compile selects it' );
    assert.match( body.content, /modules\/garden\/compost\.md line 19\./, 'and the delta carries it' );
    assert.ok( body.occupancy.modules.some( ( m ) => 'compost' === m.id ), 'measured as a delta part' );
  } );

  test( 'criterion 9: a selected id with no registered module file logs a warning instead of a silent skip', async () => {
    const { body, lines } = await recompile();
    // CHANGED 13.67.0 (Amendment 1): the id is selected but no longer listed
    // as loaded; the warning still names it.
    assert.ok( ! body.new_modules.includes( 'ghost-module' ), 'a learned linkage selects an id nothing registers, and it is not listed' );
    assert.ok( lines.some( ( l ) => l.includes( 'skill_recompile: selected module ghost-module has no registered module file in the merged manifest; not loaded' ) ), lines.join( '' ) );
  } );
} );

describe( 'F2: tag-web carries numbers, and which modules it adds is unchanged', () => {
  test( 'criterion 10, confirmed before the repair: with a numeric map, an added module scores half its source', () => {
    const manifest = { tag_web: { garden: [ 'garden' ] }, modules: [
      { id: 'a', triggers: { keywords: [ 'garden' ] } }, { id: 'b', triggers: { keywords: [ 'garden', 'soil' ] } }, { id: 'c', always_load: true, triggers: { keywords: [ 'garden' ] } } ] };
    // 13.50.0 returned { b: NaN } for this input (evidence: f2-confirmation-13.50.0.txt).
    assert.deepEqual( SM.layer2TagWeb( manifest, { a: 4 } ), { b: 2 } );
    assert.deepEqual( SM.layer2TagWeb( manifest, { a: 4, b: 1 } ), {}, 'an existing candidate is never overwritten' );
    const out = SM.layer2TagWeb( manifest, { a: 4, x: 10 } );
    assert.ok( Object.values( out ).every( Number.isFinite ) );
  } );
} );
