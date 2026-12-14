// src/tests/wo-2026-12-14-01-pass2.test.js  (claude-connector v13.61.0; CHANGED 13.63.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-14-01, revision 2, second pass (R9): R3 (keywords match
// at token boundaries, C5) and R5 (book_reading needs a reading object and a
// reading act, C7). Shipped apart from R1 so each is measured alone (P7).
//
// Drives the real skill_compile handler against throwaway volumes and the
// exported pure functions. Volumes are temp directories.
// ---------------------------------------------------------------------------

import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

process.env.TS_CLIENT_MODE = 'owner';
process.env.SELF_MODEL_ENABLED = 'false';
process.env.WP_SKILL_URL = '';
process.env.LOG_LEVEL = 'info';

const SM = await import( '../tools/skill-modular.js' );
const body = ( r ) => JSON.parse( r.content[ 0 ].text );

const roots = [];
afterEach( () => { while ( roots.length ) rmSync( roots.pop(), { recursive: true, force: true } ); } );

function volume( { modules = [], mandatoryForTriggers = {} } ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-121401b-' ) );
  roots.push( root );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  write( 'CORE.md', '# Core\n' );
  const entries = modules.map( ( e ) => { const path = `modules/x/${ e.id }.md`; write( path, `# ${ e.id }\n` ); return { path, ...e }; } );
  write( 'MANIFEST.json', JSON.stringify( { budget: {}, mandatory_for_triggers: mandatoryForTriggers, modules: entries } ) );
  write( 'DISPATCH_RULES.json', JSON.stringify( { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } } ) );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
  return ava;
}

async function captured( fn ) {
  const real = process.stderr.write.bind( process.stderr );
  const out = [];
  process.stderr.write = ( chunk ) => { out.push( String( chunk ) ); return true; };
  try { return [ await fn(), out.join( '' ).split( '\n' ).filter( Boolean ) ]; }
  finally { process.stderr.write = real; }
}

describe( 'R3, C5: a keyword matches a whole token, never a substring of a longer word', () => {
  test( 'C5 both directions: "art" does not score on "start" and does on "art"; "read" does not score on "already" or "thread" and does on "read"', async () => {
    volume( { modules: [
      { id: 'art-mod', triggers: { keywords: [ 'art' ] } },
      { id: 'read-mod', triggers: { keywords: [ 'read' ] } },
    ] } );
    const ids = async ( q ) => body( await SM.handleSkillCompile( { query: q } ) ).selection_record.admitted.map( ( a ) => a.module_id );
    assert.ok( ! ( await ids( 'start the build' ) ).includes( 'art-mod' ) );
    assert.ok( ( await ids( 'the art of the deal' ) ).includes( 'art-mod' ) );
    assert.ok( ! ( await ids( 'already done' ) ).includes( 'read-mod' ) );
    assert.ok( ! ( await ids( 'reply in the thread' ) ).includes( 'read-mod' ) );
    assert.ok( ( await ids( 'read this' ) ).includes( 'read-mod' ) );
    assert.ok( ( await ids( 'can you read, then reply' ) ).includes( 'read-mod' ) );
  } );

  test( 'R3: multi-word and punctuated keywords still match where they stand whole; the hint is scored too', () => {
    const K = SM.keywordAtTokenBoundary;
    assert.equal( K( 'a follow-up note', 'follow-up' ), true );
    assert.equal( K( 'machine learning now', 'machine learning' ), true );
    assert.equal( K( 'c++ code review', 'c++' ), true );
    assert.equal( K( 'plan c', 'c++' ), false );
    assert.equal( K( 'the café opens', 'café' ), true );
    assert.equal( K( 'the café opens', 'caf' ), false, 'a letter outside ASCII is still part of the word' );
    assert.equal( K( 'cart', 'art' ), false );
    assert.equal( K( 'art.', 'art' ), true );
    assert.equal( K( '', 'art' ), false );
    assert.equal( K( 'art', '' ), false );
    assert.equal( K( 'a (x) b', '(x)' ), true, 'regular-expression characters are literal' );
  } );

  test( 'R3: an earned score from an accidental substring no longer reaches protection', async () => {
    // On 13.60.0 "artist", "start" and "party" each scored "art" as a substring.
    volume( { modules: [ { id: 'gallery', triggers: { keywords: [ 'art', 'painting', 'canvas' ] } } ] } );
    const r = body( await SM.handleSkillCompile( { query: 'start the party, artist' } ) );
    assert.ok( ! r.selection_record.admitted.some( ( a ) => a.module_id === 'gallery' ) );
    const r2 = body( await SM.handleSkillCompile( { query: 'art on canvas' } ) );
    const g = r2.selection_record.admitted.find( ( a ) => a.module_id === 'gallery' );
    assert.deepEqual( [ g.score_earned, g.protected ], [ 4, false ] );
  } );

  test( 'R3: a keyword that is not a string scores nothing and does not fail the compile', async () => {
    volume( { modules: [ { id: 'odd', triggers: { keywords: [ null, 7, 'null', 'odd' ] } } ] } );
    const r = await SM.handleSkillCompile( { query: 'null odd 7' } );
    assert.ok( ! r.isError );
    assert.equal( body( r ).selection_record.admitted.find( ( a ) => a.module_id === 'odd' ).score_earned, 4, 'the two string keywords only' );
  } );

  // CHANGED 13.63.0 (WORK-ORDER-2026-12-14-02 C-R4): on 13.61.0 and 13.62.0 a
  // phrase was a substring, so "quarterly report" scored 3 on "quarterly
  // reports". Phrases now match at token boundaries too
  // (wo-2026-12-14-02-pass2.test.js); a whole phrase still scores 3.
  test( 'R3 (CHANGED 13.63.0): a phrase scores where it stands whole, and not inside a longer word', async () => {
    volume( { modules: [ { id: 'phr', triggers: { phrases: [ 'quarterly report' ] } } ] } );
    const r = body( await SM.handleSkillCompile( { query: 'the quarterly report is late' } ) );
    assert.equal( r.selection_record.admitted.find( ( a ) => a.module_id === 'phr' ).score_earned, 3 );
    const r2 = body( await SM.handleSkillCompile( { query: 'the quarterly reports are late' } ) );
    assert.equal( r2.selection_record.admitted.find( ( a ) => a.module_id === 'phr' ), undefined );
  } );
} );

describe( 'R5, C7: book_reading needs a reading object and a reading act', () => {
  const D = ( q ) => SM.detectTriggerConditions( q ).filter( ( c ) => c.condition === 'book_reading' );

  test( 'C7: the five witnessed strings do not fire, and promote no reading module', async () => {
    volume( { modules: [ { id: 'reader-a', triggers: {} }, { id: 'reader-b', triggers: {} }, { id: 'other', triggers: { keywords: [ 'file' ] } } ],
      mandatoryForTriggers: { book_reading: [ 'reader-a', 'reader-b' ] } } );
    for ( const q of [ 'read the file', 'read this', 'I have read the draft', 'the author of the change', 'already done' ] ) {
      assert.deepEqual( D( q ), [], q );
      const [ res, out ] = await captured( () => SM.handleSkillCompile( { query: q } ) );
      const r = body( res );
      const mand = out.find( ( l ) => l.includes( 'skill-modular: layer1 mandatory: ' ) );
      assert.ok( ! /reader-a|reader-b/.test( mand ), `${ q }: ${ mand }` );
      assert.ok( ! r.modules_loaded.includes( 'reader-a' ) && ! r.modules_loaded.includes( 'reader-b' ), q );
      assert.ok( ! r.conditions_detected.includes( 'book_reading' ), q );
    }
  } );

  test( 'R5: an object and an act fire it, matched [ object, act ], and the reading modules are promoted', async () => {
    assert.deepEqual( D( 'I finished reading the novel' ), [ { condition: 'book_reading', matched: [ 'novel', 'finished' ] } ] );
    assert.deepEqual( D( 'listening to the audiobook' ), [ { condition: 'book_reading', matched: [ 'audiobook', 'listening to' ] } ] );
    assert.deepEqual( D( 'Let me re-read chapter 3' ), [ { condition: 'book_reading', matched: [ 'chapter', 're-read' ] } ] );
    assert.deepEqual( D( 'studying the manuscript' ), [ { condition: 'book_reading', matched: [ 'manuscript', 'studying' ] } ] );
    assert.deepEqual( D( 'reread  the memoir' ), [ { condition: 'book_reading', matched: [ 'memoir', 'reread' ] } ] );
    volume( { modules: [ { id: 'reader-a', triggers: {} } ], mandatoryForTriggers: { book_reading: [ 'reader-a' ] } } );
    const r = body( await SM.handleSkillCompile( { query: 'I am reading a book on Rome' } ) );
    assert.ok( r.modules_loaded.includes( 'reader-a' ) );
    assert.deepEqual( r.selection_record.condition_evidence.find( ( c ) => c.condition === 'book_reading' ), { condition: 'book_reading', matched: [ 'book', 'reading' ] } );
  } );

  test( 'R5: neither list alone fires; "author" is not a term; a title without an act does not fire', () => {
    for ( const q of [ 'the book', 'a novel idea', 'chapters', 'volume control', 'read it', 'reading', 'finished the report', 'listening to music',
      'the author', 'who is the author of the book', 'reading the author\'s notes', 'War and Peace by Tolstoy', 'bookkeeping and reading', 'books' ] ) {
      assert.deepEqual( D( q ), [], q );
    }
    assert.ok( ! SM.BOOK_READING_OBJECT_TERMS.includes( 'author' ) && ! SM.BOOK_READING_ACT_TERMS.includes( 'author' ) );
  } );

  test( 'R5: the term lists are the agreed wording, and frozen', () => {
    assert.deepEqual( [ ...SM.BOOK_READING_OBJECT_TERMS ], [ 'book', 'books', 'chapter', 'chapters', 'novel', 'novels', 'volume', 'memoir', 'manuscript', 'novella', 'audiobook' ] );
    assert.deepEqual( [ ...SM.BOOK_READING_ACT_TERMS ], [ 'read', 'reading', 'reread', 're-read', 'listening to', 'finished', 'finishing', 'studying' ] );
    assert.ok( Object.isFrozen( SM.BOOK_READING_OBJECT_TERMS ) && Object.isFrozen( SM.BOOK_READING_ACT_TERMS ) );
  } );

  test( 'R5: the other six conditions fire as before', () => {
    const names = ( q ) => SM.detectTriggerConditions( q ).map( ( c ) => c.condition );
    assert.deepEqual( names( 'Ava, write a funny story to Sam' ), [ 'real_mode', 'ava_trigger', 'writing_task_named_recipient', 'creative_fiction', 'humour_production' ] );
    assert.deepEqual( names( 'are you conscious' ), [ 'ava_self_reference' ] );
    assert.deepEqual( names( 'a novel about a scene' ), [ 'creative_fiction' ] );
  } );
} );

describe( 'C8, P1: no dispatch constant moves in the second pass', () => {
  test( 'DISPATCH_CONSTANTS is unchanged', () => {
    assert.deepEqual( { ...SM.DISPATCH_CONSTANTS }, { guaranteed_seed: 10, lexical_admit: 2, high_confidence: 5, tag_web_multiplier: 0.5, co_load_score: 0.7, weak_co_load_score: 0.3, person_prior_score: 3.0, learned_linkage_score: 0.5 } );
  } );
} );
