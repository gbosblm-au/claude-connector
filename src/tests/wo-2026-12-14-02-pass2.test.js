// src/tests/wo-2026-12-14-02-pass2.test.js  (claude-connector v13.63.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-14-02 Part C, C-R4 and C-R5: phrases and subjects match
// at token boundaries, with the keywords' non-string guard. The acceptance
// test is the existing false-positive set (13.61.0's C5 strings), asserted
// against all three inputs, keyword, phrase and subject, not keywords alone.
// Shipped alone (D-R1). No constant moves (P4).
// ---------------------------------------------------------------------------

import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

process.env.TS_CLIENT_MODE = 'owner';
process.env.SELF_MODEL_ENABLED = 'false';
process.env.WP_SKILL_URL = '';
process.env.LOG_LEVEL = 'error';

const SM = await import( '../tools/skill-modular.js' );
const body = ( r ) => JSON.parse( r.content[ 0 ].text );

const roots = [];
afterEach( () => { while ( roots.length ) rmSync( roots.pop(), { recursive: true, force: true } ); } );

function volume( modules ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-121402b-' ) );
  roots.push( root );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  write( 'CORE.md', '# Core\n' );
  const entries = modules.map( ( e ) => { const path = `modules/x/${ e.id }.md`; write( path, `# ${ e.id }\n` ); return { path, ...e }; } );
  write( 'MANIFEST.json', JSON.stringify( { budget: {}, modules: entries } ) );
  write( 'DISPATCH_RULES.json', JSON.stringify( { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } } ) );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
}

const earned = async ( query ) => Object.fromEntries( body( await SM.handleSkillCompile( { query } ) ).selection_record.admitted
  .filter( ( a ) => ! a.dropped_as ).map( ( a ) => [ a.module_id, a.score_earned ] ) );

// The false-positive set: a trigger, strings it must not score on, and a
// string it must score on (13.61.0 C5, extended to "artist" and "party").
const FALSE_POSITIVES = [
  { term: 'art', never: [ 'start the build', 'the artist', 'party time' ], whole: 'the art of the deal' },
  { term: 'read', never: [ 'already done', 'reply in the thread' ], whole: 'read this' },
];

describe( 'C-R4, C-R5: the false-positive set against all three inputs', () => {
  for ( const { term, never, whole } of FALSE_POSITIVES ) {
    test( `C-R5: "${ term }" as keyword, phrase and subject scores on none of the false positives and on the whole word`, async () => {
      // A keyword is 2 points and admits alone. A phrase is 3. A subject is
      // 1, below the threshold alone, so it is paired with a keyword that
      // always matches ("zz") to make its point visible in score_earned.
      volume( [
        { id: 'as-keyword', triggers: { keywords: [ term ] } },
        { id: 'as-phrase', triggers: { phrases: [ term ] } },
        { id: 'as-subject', triggers: { keywords: [ 'zz' ], subjects: [ term ] } },
      ] );
      for ( const q of never ) {
        const e = await earned( `${ q } zz` );
        assert.equal( e[ 'as-keyword' ], undefined, `keyword on "${ q }"` );
        assert.equal( e[ 'as-phrase' ], undefined, `phrase on "${ q }"` );
        assert.equal( e[ 'as-subject' ], 2, `subject on "${ q }" (the keyword's 2 only)` );
      }
      const e = await earned( `${ whole } zz` );
      assert.deepEqual( [ e[ 'as-keyword' ], e[ 'as-phrase' ], e[ 'as-subject' ] ], [ 2, 3, 3 ] );
    } );
  }

  test( 'C-R4: a multi-word phrase and subject still match where they stand whole, across case and punctuation around them', async () => {
    volume( [
      { id: 'phr', triggers: { phrases: [ 'quarterly report' ] } },
      { id: 'sub', triggers: { keywords: [ 'zz' ], subjects: [ 'machine learning' ] } },
    ] );
    const e = await earned( 'Is the Quarterly Report done? Machine learning, too. zz' );
    assert.deepEqual( [ e.phr, e.sub ], [ 3, 3 ] );
  } );

  test( 'C-R4: a phrase no longer matches inside a longer word (the stated cost: "quarterly reports" is not "quarterly report")', async () => {
    volume( [ { id: 'phr', triggers: { phrases: [ 'quarterly report' ] } } ] );
    const e = await earned( 'the quarterly reports are late' );
    assert.equal( e.phr, undefined );
  } );

  test( 'C-R4: a phrase or subject that is not a string scores nothing and does not fail the compile', async () => {
    volume( [ { id: 'odd', triggers: { keywords: [ 'odd' ], phrases: [ null, 7, 'odd one' ], subjects: [ { x: 1 }, 'odd' ] } } ] );
    const r = await SM.handleSkillCompile( { query: 'odd one 7' } );
    assert.ok( ! r.isError );
    assert.equal( body( r ).selection_record.admitted.find( ( a ) => a.module_id === 'odd' ).score_earned, 2 + 3 + 1 );
  } );

  test( 'C-R9, P4: regex is unchanged, and no constant moves', async () => {
    volume( [ { id: 'rx', triggers: { regex: [ 'colou?r' ], keywords: [ 'zz' ] } } ] );
    assert.equal( ( await earned( 'colourful zz' ) ).rx, 3, 'regex still matches inside a word, as before' );
    assert.deepEqual( { ...SM.DISPATCH_CONSTANTS }, { guaranteed_seed: 10, lexical_admit: 2, high_confidence: 5, tag_web_multiplier: 0.5, co_load_score: 0.7, weak_co_load_score: 0.3, person_prior_score: 3.0, learned_linkage_score: 0.5 } );
  } );
} );
