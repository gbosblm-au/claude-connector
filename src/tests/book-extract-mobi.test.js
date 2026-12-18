/**
 * src/tests/book-extract-mobi.test.js   (connector v13.71.0)
 *
 * MOBI in scripts/book_extract.py, driven through the real script on books
 * built from nothing by src/tests/fixtures/make_mobi_books.py (standard
 * library only, so nothing here skips for a missing package).
 *
 *   C-MOBI-PALMDOC    a PalmDOC-compressed BOOKMOBI with extra-data flags 3
 *                     reads verbatim (accents, Greek, Japanese, no U+FFFD),
 *                     split at its page breaks, a short part folded into the
 *                     part before, with the EXTH title and author in
 *                     source_meta
 *   C-MOBI-HUFF       the same text HUFF/CDIC-compressed reads to exactly the
 *                     same raw_text and chapters
 *   C-MOBI-CP1252     an uncompressed Windows-1252 book decodes as 1252
 *   C-MOBI-DRM        an encrypted MOBI is refused by name (drm_protected)
 *   C-MOBI-KF8        a KF8-only file is split where each HTML file opens,
 *                     and its <title> stays on its own line
 *   C-MOBI-TEXTREAD   a plain PalmDOC named .txt is a MOBI by its content,
 *                     and its text is split by the heading heuristic
 *   C-MOBI-DAMAGE     a record table pointing outside the file, and a broken
 *                     HUFF header, are refused as unreadable_file
 *   C-MOBI-IMAGES     recindex and kindle:embed images are counted and placed
 *                     where their tags stood; the text is unchanged by
 *                     --images
 *   C-MOBI-CONTRACT   --format mobi is accepted, and the summary written
 *                     beside the payload file names the format
 *   C-MOBI-UPLOAD     .mobi is in the upload route's record of known types
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const SCRIPT = join( ROOT, 'scripts', 'book_extract.py' );
const MAKER = join( ROOT, 'src', 'tests', 'fixtures', 'make_mobi_books.py' );
const DIR = mkdtempSync( join( tmpdir(), 'mobi-books-' ) );

const made = spawnSync( 'python3', [ '-I', MAKER, DIR ], { encoding: 'utf8' } );
if ( 0 !== made.status ) {
  throw new Error( `the MOBI fixtures could not be built: ${ ( made.stderr || made.error || '' ).toString().trim() }` );
}

test.after( () => rmSync( DIR, { recursive: true, force: true } ) );

/** Run the shipped script on a fixture; returns the parsed payload. */
function extract( file, extra = [] ) {
  const out = execFileSync( 'python3', [ '-I', SCRIPT, '--path', join( DIR, file ), ...extra ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: [ 'ignore', 'pipe', 'ignore' ] } );
  return JSON.parse( out );
}

/** Call a function of the shipped script by name with JSON arguments. */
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

test( 'C-MOBI-PALMDOC: a PalmDOC BOOKMOBI reads verbatim, split at its page breaks, the short part folded', () => {
  const p = extract( 'palmdoc.mobi' );
  assert.equal( p.ok, true );
  assert.equal( p.source_format, 'mobi' );
  assert.equal( p.source_meta.container, 'BOOKMOBI' );
  assert.equal( p.source_meta.compression, 'palmdoc' );
  assert.equal( p.source_meta.text_encoding, 'utf-8' );
  assert.equal( p.source_meta.sections_from, 'mbp_pagebreak' );
  assert.equal( p.source_meta.documents, 3, 'three page-break parts' );
  assert.ok( p.source_meta.text_records >= 3, 'several text records, each with its trailing entries' );
  assert.equal( p.source_meta.title_in_file, 'The Lamplighter' );
  assert.equal( p.source_meta.author_in_file, 'A. Harbour' );
  assert.equal( p.margin_marking, 'not_applicable_format' );
  assert.deepEqual( p.chapters.map( ( c ) => c.title ), [ 'Chapter One: The Quay', 'Chapter Two: The Tide' ] );
  assert.ok( p.chapters[ 0 ].content.includes( 'A short interlude.' ), 'the short part folds into the part before it' );
  assert.ok( p.raw_text.includes( 'Ἐν ἀρχῇ ἦν ὁ λόγος, and naïve façades \u2014 日本語のテキスト.' ), 'non-Latin and accented text verbatim' );
  assert.ok( p.raw_text.includes( 'Café owners' ) );
  assert.equal( p.raw_text.includes( '\uFFFD' ), false, 'no replacement character: every record decoded' );
  assert.equal( p.raw_text.includes( 'mbp:pagebreak' ), false );
  assert.equal( p.ingest_status, 'ok' );
} );

test( 'C-MOBI-HUFF: the same text HUFF/CDIC-compressed reads to exactly the same raw text and chapters', () => {
  const h = extract( 'huff.mobi' );
  const p = extract( 'palmdoc.mobi' );
  assert.equal( h.source_meta.compression, 'huff_cdic' );
  assert.equal( h.raw_text, p.raw_text );
  assert.deepEqual( h.chapters, p.chapters );
} );

test( 'C-MOBI-CP1252: an uncompressed Windows-1252 book decodes as 1252', () => {
  const c = extract( 'cp1252.mobi' );
  assert.equal( c.source_meta.compression, 'none' );
  assert.equal( c.source_meta.text_encoding, 'cp1252' );
  assert.equal( c.source_meta.title_in_file, 'Résumé' );
  assert.ok( c.raw_text.includes( 'Résumé of the café at the harbour, said the naïve clerk' ) );
  assert.deepEqual( c.chapters.map( ( x ) => x.title ), [ 'Chapter One', 'Chapter Two' ] );
} );

test( 'C-MOBI-DRM: an encrypted MOBI is refused by name', () => {
  const d = extract( 'drm.mobi' );
  assert.equal( d.ok, false );
  assert.equal( d.error, 'drm_protected' );
  assert.equal( d.detail.encryption, 2 );
  assert.match( d.message, /DRM-protected \(encryption type 2\)/ );
} );

test( 'C-MOBI-KF8: a KF8-only file is split where each HTML file opens, its title on its own line', () => {
  const k = extract( 'kf8.mobi' );
  assert.equal( k.source_meta.mobi_version, 8 );
  assert.equal( k.source_meta.sections_from, 'kf8_files' );
  assert.equal( k.source_meta.documents, 2 );
  assert.deepEqual( k.chapters.map( ( c ) => c.title ), [ 'Part A', 'Part B' ] );
  assert.equal( k.raw_text.includes( 'Part AThe' ), false, 'the title is not run into the first word' );
  assert.ok( k.chapters[ 1 ].content.includes( 'The second file holds the second chapter.' ) );
} );

test( 'C-MOBI-TEXTREAD: a plain PalmDOC named .txt is a MOBI by its content, split by its headings', () => {
  const t = extract( 'textread.txt' );
  assert.equal( t.source_format, 'mobi' );
  assert.equal( t.source_meta.container, 'TEXtREAd' );
  assert.equal( t.source_meta.sections_from, 'plain_text' );
  assert.deepEqual( t.chapters.map( ( c ) => c.title ), [ 'CHAPTER I', 'CHAPTER II', 'CHAPTER III' ] );
  assert.equal( t.ingest_status, 'ok' );
  const m = extract( 'textread_markup.mobi' );
  assert.equal( m.source_meta.container, 'TEXtREAd' );
  assert.equal( m.source_meta.sections_from, 'mbp_pagebreak', 'a TEXtREAd with a <body> is markup' );
  assert.equal( /<p>|<h2>/.test( m.raw_text ), false );
  assert.deepEqual( m.chapters.map( ( c ) => c.title ), [ 'Chapter One', 'Chapter Two' ] );
} );

test( 'C-MOBI-DAMAGE: a record outside the file and a broken HUFF header are unreadable_file', () => {
  const d = extract( 'damaged.mobi' );
  assert.equal( d.ok, false );
  assert.equal( d.error, 'unreadable_file' );
  assert.match( d.message, /runs outside the file/ );
  const h = extract( 'huff_bad.mobi' );
  assert.equal( h.error, 'unreadable_file' );
  assert.match( h.message, /HUFF\/CDIC tables could not be read: the HUFF record has no HUFF header/ );
} );

test( 'C-MOBI-IMAGES: recindex and kindle:embed images are placed where their tags stood; the text is unchanged', () => {
  const plain = extract( 'palmdoc.mobi' );
  const p = extract( 'palmdoc.mobi', [ '--images', 'count' ] );
  assert.equal( p.raw_text, plain.raw_text );
  assert.deepEqual( p.chapters, plain.chapters );
  assert.equal( p.images.format, 'mobi' );
  assert.equal( p.images.image_count, 1 );
  const img = p.images.placements[ 0 ];
  assert.equal( img.alt, 'A lighthouse at dusk' );
  assert.equal( img.precision, 'exact' );
  assert.equal( img.asset_problem, null );
  assert.equal( p.images.assets[ img.asset ].media_type, 'image/png' );
  const chapter = p.chapters.find( ( c ) => c.ordinal === img.chapter_ordinal );
  assert.ok( chapter.content.slice( 0, img.offset ).trimEnd().endsWith( '日本語のテキスト.' ) );
  assert.ok( chapter.content.slice( img.offset ).trimStart().startsWith( 'The lamplighter came' ) );
  assert.equal( p.raw_text.slice( img.raw_offset - 1, img.raw_offset + 15 ).trim().length > 0, true );

  const k = extract( 'kf8.mobi', [ '--images', 'describe' ] );
  assert.equal( k.images.image_count, 1 );
  assert.equal( k.images.placements[ 0 ].alt, 'A harbour chart' );
  assert.equal( k.images.placements[ 0 ].asset_problem, null );
  assert.ok( k.images.assets[ k.images.placements[ 0 ].asset ].data_base64, 'describe mode carries the bytes' );

  const none = extract( 'cp1252.mobi', [ '--images', 'count' ] );
  assert.equal( none.images.image_count, 0 );
} );

test( 'C-MOBI-IMAGES: a reference to a record that is not an image reads as asset_missing', () => {
  const out = py( '[b.mobi_image_sources(m, b.MobiImages(b"", [], None)) for m in args]',
    [ '<p><img recindex="00004" alt="x"/></p>' ] );
  assert.match( out[ 0 ], /<img src="images\/00004\.missing"/ );
  // kindle:embed numbers are base 32: 000B is image 11.
  const kf8 = py( '[b.mobi_image_sources(m, b.MobiImages(b"", [], None)) for m in args]',
    [ '<img src="kindle:embed:000B?mime=image/jpeg" alt="y"/>' ] );
  assert.match( kf8[ 0 ], /<img src="images\/00011\.missing"/ );
  assert.equal( /kindle:embed/.test( kf8[ 0 ] ), false );
} );

test( 'C-MOBI: the two decompressions and the trailing entries, unit by unit', () => {
  // 0x41 'A', 0x42 'B', 0x43 'C', then a back-reference of distance 3 and
  // length 3 (0x80 | ((3 << 3 | 0) >> 8), (3 << 3) & 0xFF), then 0xE8: a space
  // and 'h', then 0x02 and two literal bytes.
  const got = py( '[b.palmdoc_decompress(bytes(a)).decode("latin-1") for a in args]',
    [ [ 0x41, 0x42, 0x43, 0x80, 0x18, 0xE8, 0x02, 0xE9, 0x21 ] ] );
  assert.deepEqual( got, [ 'ABCABC h\u00e9!' ] );
  // Flags 3: a three-byte entry (size byte 0x83) last, a multibyte size byte
  // (0x01: two bytes) before it.
  const sizes = py( '[b.mobi_trailing_size(bytes(a[0]), a[1]) for a in args]',
    [ [ [ 0x61, 0x62, 0x63, 0x64, 0x01, 0xAA, 0xBB, 0x83 ], 3 ], [ [ 0x61, 0x62, 0x00 ], 1 ], [ [ 0x61, 0x62 ], 0 ] ] );
  assert.deepEqual( sizes, [ 5, 1, 0 ] );
} );

test( 'C-MOBI-CONTRACT: --format mobi is accepted and the summary beside the payload names the format', () => {
  const out = mkdtempSync( join( tmpdir(), 'mobi-out-' ) );
  try {
    const stdout = execFileSync( 'python3', [ '-I', SCRIPT, '--input', join( DIR, 'palmdoc.mobi' ), '--format', 'mobi', '--output', out ],
      { encoding: 'utf8', stdio: [ 'ignore', 'pipe', 'ignore' ] } );
    const summary = JSON.parse( stdout );
    assert.equal( summary.ok, true );
    assert.equal( summary.source_format, 'mobi' );
    assert.equal( summary.payload_file, 'book_extract.json' );
    const payload = JSON.parse( readFileSync( join( out, 'book_extract.json' ), 'utf8' ) );
    assert.equal( payload.chapter_count, 2 );
  } finally {
    rmSync( out, { recursive: true, force: true } );
  }
} );

test( 'C-MOBI-UPLOAD: .mobi is in the upload route\'s record of known document types', () => {
  const src = readFileSync( join( ROOT, 'src', 'server-http.js' ), 'utf8' );
  const block = src.slice( src.indexOf( 'const UPLOAD_EXT_DOCUMENTS = [' ), src.indexOf( '];', src.indexOf( 'const UPLOAD_EXT_DOCUMENTS = [' ) ) );
  assert.match( block, /'\.rtf', '\.epub', '\.mobi',/ );
} );
