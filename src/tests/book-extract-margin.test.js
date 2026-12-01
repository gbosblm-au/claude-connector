/**
 * src/tests/book-extract-margin.test.js   (connector v13.46.0, WORK-ORDER-2026-11-30-02 A5; v13.47.0, WORK-ORDER-2026-12-01-01 R8)
 *
 * The margin, decided at extraction from the page geometry, in
 * scripts/book_extract.py, driven through the real script on PDFs built by
 * src/tests/fixtures/make_margin_books.py:
 *
 *   C-MARGIN-OUT        running heads, page numbers, a rotated arXiv stamp and
 *                       a marginal term leave the body and arrive in the
 *                       chapter's margin, each with its page, region and box
 *   C-MARGIN-SUMMARY    the payload counts the margin by kind and names what
 *                       it could not place
 *   C-MARGIN-UNCHANGED  a book with no margin writes no margin data: no
 *                       summary, no unassigned list, no chapter margin.
 *                       Superseded in part by WORK-ORDER-2026-12-01-01 R8:
 *                       margin_marking is on every payload, so "the payload
 *                       it wrote before" now differs by that one key
 *   C-MARGIN-MARKING    v13.47.0 (R8): every payload states margin_marking,
 *                       extracted for a PDF (with or without a margin item)
 *                       and not_applicable_format for text, which has no page
 *                       geometry; margin_marking_for, the shipped helper
 *   C-MARGIN-RECUR      a band line on fewer than three pages is body, not a
 *                       running head; page numbers are margin on every page
 *   C-MARGIN-UNITS      the shipped helpers: is_page_number, margin_key,
 *                       recurring_band_keys, remove_line_once, assign_margin
 *
 * The gateway's half (lib/margin.js, chapters.margin) is tested in
 * Gateway-Service tests/wo-2026-11-30-02.test.js and -db.test.js.
 *
 * Self-skips, and says so, when PyMuPDF is not installed (it is in the
 * connector image; see Dockerfile).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const SCRIPT = join( ROOT, 'scripts', 'book_extract.py' );
const MAKER = join( ROOT, 'src', 'tests', 'fixtures', 'make_margin_books.py' );
const DIR = mkdtempSync( join( tmpdir(), 'margin-books-' ) );

const HEAD = 'A Survey of Hallucination';
const STAMP = 'arXiv:2311.05232v2 [cs.CL] 19 Nov 2024';
const SPARSE = 'Notes on the Second Edition';

const made = spawnSync( 'python3', [ '-I', MAKER, DIR ], { encoding: 'utf8' } );
const SKIP = 0 === made.status ? false : `fixtures could not be built: ${ ( made.stderr || made.error || '' ).toString().trim() }`;
if ( SKIP ) console.log( `[book-extract-margin] SKIPPED: ${ SKIP }` );

test.after( () => rmSync( DIR, { recursive: true, force: true } ) );

/** Run the shipped script on a fixture; returns the parsed payload. */
function extract( file ) {
  const out = execFileSync( 'python3', [ '-I', SCRIPT, '--path', join( DIR, file ) ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: [ 'ignore', 'pipe', 'ignore' ] } );
  return JSON.parse( out );
}

/** Call a function of the shipped script with JSON arguments. */
function py( expr, input ) {
  const code = [
    'import sys, json',
    `sys.path.insert(0, ${ JSON.stringify( join( ROOT, 'scripts' ) ) })`,
    'import book_extract as b',
    'args = json.loads(sys.stdin.read())',
    `print(json.dumps(${ expr }))`,
  ].join( '\n' );
  return JSON.parse( execFileSync( 'python3', [ '-I', '-c', code ], { input: JSON.stringify( input ), encoding: 'utf8' } ) );
}

const marginOf = ( payload ) => payload.chapters.flatMap( ( c ) => c.margin || [] );

test( 'C-MARGIN-OUT: running heads, page numbers, the stamp and a marginal term leave the body for the margin', { skip: SKIP }, () => {
  const p = extract( 'margins.pdf' );
  const body = [ p.raw_text, ...p.chapters.map( ( c ) => c.content ) ].join( '\n' );
  assert.ok( ! body.includes( HEAD ), 'no running head in the body' );
  assert.ok( ! body.includes( 'arXiv' ), 'no stamp in the body' );
  assert.ok( ! /\btoken\b/.test( body ), 'no marginal term in the body' );
  assert.ok( ! /^\s*[1-5]\s*$/m.test( body ), 'no bare page number line in the body' );
  assert.ok( body.includes( 'Page 1.' ) && body.includes( 'Page 5.' ), 'the body itself is all there' );
  const m = marginOf( p );
  assert.deepEqual( m.filter( ( x ) => 'running_head' === x.kind ).map( ( x ) => x.position.page ), [ 1, 2, 3, 4, 5 ] );
  assert.deepEqual( m.filter( ( x ) => 'page_number' === x.kind ).map( ( x ) => x.text ), [ '1', '2', '3', '4', '5' ] );
  const stamp = m.find( ( x ) => 'rotated' === x.kind );
  assert.equal( stamp.text, STAMP );
  assert.equal( stamp.position.region, 'left' );
  assert.equal( stamp.position.page, 1 );
  assert.equal( m.filter( ( x ) => 'marginal_term' === x.kind && 'right' === x.position.region ).length, 5 );
  for ( const x of m ) {
    assert.ok( Array.isArray( x.position.bbox ) && 4 === x.position.bbox.length, `${ x.text }: a box` );
    assert.ok( [ 'top', 'bottom', 'left', 'right' ].includes( x.position.region ) );
    assert.equal( 'anchors' in x, false, 'the working anchors are not shipped' );
  }
} );

test( 'C-MARGIN-SUMMARY: the payload counts the margin by kind and names what it could not place', { skip: SKIP }, () => {
  const p = extract( 'margins.pdf' );
  assert.deepEqual( p.margin_summary, { items: 16, by_kind: { marginal_term: 5, page_number: 5, rotated: 1, running_head: 5 }, unassigned: 0 } );
  assert.deepEqual( p.margin_unassigned, [] );
  assert.equal( 'margin_items' in p.source_meta, false, 'the working list is taken out of source_meta, not shipped twice' );
  assert.equal( marginOf( p ).length + p.margin_unassigned.length, p.margin_summary.items, 'every item is placed or named' );
} );

test( 'C-MARGIN-UNCHANGED: a book with no margin writes no margin data keys (margin_marking aside, R8)', { skip: SKIP }, () => {
  const p = extract( 'plain.pdf' );
  assert.equal( p.margin_marking, 'extracted', 'R8: the margin was looked for, and none was found' );
  assert.equal( 'margin_summary' in p, false );
  assert.equal( 'margin_unassigned' in p, false );
  assert.equal( 'margin_items' in p.source_meta, false, 'the working list never reaches the payload' );
  assert.ok( p.chapters.every( ( c ) => ! ( 'margin' in c ) ) );
  assert.ok( p.raw_text.includes( 'Page 1.' ) && p.raw_text.includes( 'Page 3.' ) );
} );

test( 'C-MARGIN-MARKING (R8): every payload says whether the margin was looked for', { skip: SKIP }, () => {
  assert.equal( extract( 'margins.pdf' ).margin_marking, 'extracted', 'a PDF with a margin' );
  assert.equal( extract( 'plain.pdf' ).margin_marking, 'extracted', 'a PDF with none: looked for, none found' );
  writeFileSync( join( DIR, 'plain.txt' ), 'Chapter One\n\nA plain text has no page geometry, so it has no margin to mark.\n'.repeat( 20 ) );
  assert.equal( extract( 'plain.txt' ).margin_marking, 'not_applicable_format', 'text: no page geometry' );
  assert.deepEqual( py( '[b.margin_marking_for(f) for f in args]', [ 'pdf', 'epub', 'txt', 'paste', 'other' ] ),
    [ 'extracted', 'not_applicable_format', 'not_applicable_format', 'not_applicable_format', 'not_applicable_format' ] );
} );

test( 'C-MARGIN-RECUR: a band line on two pages stays body; page numbers are margin on every page', { skip: SKIP }, () => {
  const p = extract( 'sparse_head.pdf' );
  assert.ok( [ p.raw_text, ...p.chapters.map( ( c ) => c.title || '' ) ].join( '\n' ).includes( SPARSE ), 'below the recurrence floor: not removed' );
  const m = marginOf( p );
  assert.equal( m.filter( ( x ) => 'running_head' === x.kind ).length, 0 );
  assert.deepEqual( m.filter( ( x ) => 'page_number' === x.kind ).map( ( x ) => x.position.page ).sort(), [ 1, 2, 3, 4 ] );
  assert.equal( p.margin_summary.unassigned, 0, 'a page opening with a heading is placed by its middle' );
} );

test( 'C-MARGIN-UNITS: the shipped helpers', { skip: SKIP }, () => {
  assert.deepEqual( py( '[b.is_page_number(t) for t in args]', [ '12', 'xiv', 'XIV', '12a', 'Chapter 3', '' ] ), [ true, true, false, false, false, false ] );
  assert.equal( py( 'b.margin_key(args)', 'A Survey of  Hallucination 12' ), 'a survey of hallucination' );
  const band = ( t ) => ( { band: [ { text: t, position: { region: 'top' } } ], side: [] } );
  assert.deepEqual( py( 'sorted(b.recurring_band_keys(args))', [ band( 'Head 1' ), band( 'Head 2' ), band( 'Head 3' ), band( 'Other' ), band( '12' ) ] ), [ 'head' ] );
  assert.deepEqual( py( 'sorted(b.recurring_band_keys(args))', [ band( 'Head 1' ), band( 'Head 2' ) ] ), [], 'two pages are not a running head' );
  assert.equal( py( 'b.remove_line_once(args[0], args[1])', [ 'a\n  Head \nb\nHead', 'Head' ] ), 'a\nb\nHead', 'the first equal line only' );
  const placed = py( '[b.assign_margin(args[0], args[1]), args[1]]', [
    [ { text: '7', kind: 'page_number', position: { page: 7 }, anchors: [ 'missing opening', 'held in the middle' ] },
      { text: '8', kind: 'page_number', position: { page: 8 }, anchors: [ 'nowhere', 'also nowhere' ] } ],
    [ { title: 'One', content: 'text held in the middle of it' } ] ] );
  assert.deepEqual( placed[ 0 ], [ { text: '8', kind: 'page_number', position: { page: 8 } } ], 'unplaced, named, and its anchors removed' );
  assert.deepEqual( placed[ 1 ][ 0 ].margin, [ { text: '7', kind: 'page_number', position: { page: 7 } } ] );
} );
