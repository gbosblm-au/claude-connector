/**
 * src/tests/wo-2026-12-22-01-download-links.test.js   (claude-connector v13.75.0)
 *
 * WO-2026-12-22-01. Two things about the links buildDownloadLinks() issues:
 *
 *   1. Every link to a .xlsx carries sheet_count, and every link to a .pptx
 *      carries slide_count, measured from the file. The gateway's artefact
 *      claim check supports a claim only from a tool reply, so "the workbook
 *      has 2 sheets" about a script's spreadsheet could never be checked: the
 *      count was nowhere in script_execute's reply.
 *   2. A file that changed in the downloads directory but cannot be linked (a
 *      name outside [A-Za-z0-9._-], or a folder) is named in the warnings. It
 *      used to be skipped without a word, so the file had no link and nothing
 *      said why.
 *
 * Drives the REAL module against a temporary downloads directory. The archives
 * are written here with STORE members and the connector's own crc32
 * (src/utils/zipCentralDirectory.js), so no zip library or Python is needed.
 * Signed links use a secret generated into the temporary directory.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { crc32 } from '../utils/zipCentralDirectory.js';
import { buildDownloadLinks, snapshotDownloads, measuredCounts, MAX_MEASURED_BYTES } from '../utils/downloadLinks.js';

let dir;
let saved;

before( () => {
  saved = { DOWNLOADS_DIR: process.env.DOWNLOADS_DIR, CONNECTOR_URL: process.env.CONNECTOR_URL,
    SIGNED_URL_SECRET_PATH: process.env.SIGNED_URL_SECRET_PATH, ENABLE_SIGNED_LINKS: process.env.ENABLE_SIGNED_LINKS };
  const root = mkdtempSync( join( tmpdir(), 'wo1222-dl-' ) );
  dir = join( root, 'downloads' );
  mkdirSync( dir );
  process.env.DOWNLOADS_DIR = dir;
  process.env.CONNECTOR_URL = 'https://connector.test';
  process.env.SIGNED_URL_SECRET_PATH = join( root, '.url_secret' );
  delete process.env.ENABLE_SIGNED_LINKS;
} );

after( () => {
  for ( const [ k, v ] of Object.entries( saved ) ) { if ( undefined === v ) delete process.env[ k ]; else process.env[ k ] = v; }
  try { rmSync( join( dir, '..' ), { recursive: true, force: true } ); } catch { /* tmp */ }
} );

/** A ZIP of STORE members: [ [ name, text ], ... ]. */
function zip( members ) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for ( const [ name, text ] of members ) {
    const n = Buffer.from( name, 'utf8' );
    const data = Buffer.from( text, 'utf8' );
    const crc = crc32( data );
    const local = Buffer.alloc( 30 );
    local.writeUInt32LE( 0x04034b50, 0 ); local.writeUInt16LE( 20, 4 ); local.writeUInt16LE( 0, 6 ); local.writeUInt16LE( 0, 8 );
    local.writeUInt32LE( crc, 14 ); local.writeUInt32LE( data.length, 18 ); local.writeUInt32LE( data.length, 22 );
    local.writeUInt16LE( n.length, 26 ); local.writeUInt16LE( 0, 28 );
    const central = Buffer.alloc( 46 );
    central.writeUInt32LE( 0x02014b50, 0 ); central.writeUInt16LE( 20, 4 ); central.writeUInt16LE( 20, 6 );
    central.writeUInt32LE( crc, 16 ); central.writeUInt32LE( data.length, 20 ); central.writeUInt32LE( data.length, 24 );
    central.writeUInt16LE( n.length, 28 ); central.writeUInt32LE( offset, 42 );
    locals.push( local, n, data );
    centrals.push( central, n );
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat( centrals );
  const end = Buffer.alloc( 22 );
  end.writeUInt32LE( 0x06054b50, 0 ); end.writeUInt16LE( members.length, 8 ); end.writeUInt16LE( members.length, 10 );
  end.writeUInt32LE( cd.length, 12 ); end.writeUInt32LE( offset, 16 );
  return Buffer.concat( [ ...locals, cd, end ] );
}

const workbook = ( names, hidden = [] ) => zip( [
  [ '[Content_Types].xml', '<Types/>' ],
  [ 'xl/workbook.xml', '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets>'
    + names.map( ( s, i ) => `<sheet name="${ s }" sheetId="${ i + 1 }"${ hidden.includes( s ) ? ' state="hidden"' : '' }/>` ).join( '' )
    + '</sheets></workbook>' ],
] );
const deck = ( slides ) => zip( [ [ '[Content_Types].xml', '<Types/>' ],
  ...Array.from( { length: slides }, ( _, i ) => [ `ppt/slides/slide${ i + 1 }.xml`, '<p:sld/>' ] ),
  [ 'ppt/slides/_rels/slide1.xml.rels', '<Relationships/>' ] ] );

/** Write files, then build links against a snapshot taken before. */
function run( write, declared = [] ) {
  const before = snapshotDownloads();
  write();
  return buildDownloadLinks( { before, declared } );
}

test( 'a .xlsx link carries sheet_count measured from its workbook, hidden sheets included', () => {
  const r = run( () => writeFileSync( join( dir, 'cover-rev2.xlsx' ), workbook( [ 'Coverage', 'Order settings', 'Lookups' ], [ 'Lookups' ] ) ) );
  const l = r.links.find( ( x ) => 'cover-rev2.xlsx' === x.filename );
  assert.ok( l, JSON.stringify( r ) );
  assert.equal( l.sheet_count, 3 );
  assert.match( l.download_url, /^https:\/\/connector\.test\/download\/cover-rev2\.xlsx\?exp=\d+&sig=[0-9a-f]{64}/ );
  assert.equal( 'slide_count' in l, false );
} );

test( 'a .pptx link carries slide_count; a file that is not a readable archive keeps its link and gets no count', () => {
  const r = run( () => {
    writeFileSync( join( dir, 'talk.pptx' ), deck( 4 ) );
    writeFileSync( join( dir, 'broken.xlsx' ), 'not a zip' );
    writeFileSync( join( dir, 'notes.csv' ), 'a,b\n' );
  } );
  const by = Object.fromEntries( r.links.map( ( l ) => [ l.filename, l ] ) );
  assert.equal( by[ 'talk.pptx' ].slide_count, 4 );
  assert.ok( by[ 'broken.xlsx' ], 'a count never costs a file its link' );
  assert.equal( 'sheet_count' in by[ 'broken.xlsx' ], false );
  assert.equal( 'sheet_count' in by[ 'notes.csv' ], false );
  assert.equal( 'slide_count' in by[ 'notes.csv' ], false );
} );

test( 'measuredCounts counts nothing it cannot read and nothing past its ceiling', () => {
  writeFileSync( join( dir, 'm.xlsx' ), workbook( [ 'One' ] ) );
  assert.deepEqual( measuredCounts( join( dir, 'm.xlsx' ), 'm.xlsx', 100 ), { sheet_count: 1 } );
  assert.deepEqual( measuredCounts( join( dir, 'm.xlsx' ), 'm.xlsx', MAX_MEASURED_BYTES + 1 ), {} );
  assert.deepEqual( measuredCounts( join( dir, 'missing.xlsx' ), 'missing.xlsx', 100 ), {} );
  assert.deepEqual( measuredCounts( join( dir, 'm.xlsx' ), 'm.csv', 100 ), {} );
  writeFileSync( join( dir, 'nosheets.xlsx' ), zip( [ [ 'xl/workbook.xml', '<workbook/>' ] ] ) );
  assert.deepEqual( measuredCounts( join( dir, 'nosheets.xlsx' ), 'nosheets.xlsx', 100 ), {} );
} );

test( 'a changed file whose name cannot carry a link is named, with a name that can', () => {
  const r = run( () => writeFileSync( join( dir, 'Q4 Report (final).xlsx' ), workbook( [ 'A' ] ) ) );
  assert.equal( r.links.some( ( l ) => /Q4/.test( l.filename ) ), false, 'still no link: the name rule is unchanged' );
  const w = r.warnings.filter( ( s ) => s.startsWith( 'Q4 Report (final).xlsx:' ) );
  assert.equal( w.length, 1, JSON.stringify( r.warnings ) );
  assert.match( w[ 0 ], /no link produced\. Write it as Q4_Report_final_\.xlsx\.$/ );
} );

test( 'a file inside a folder is named by its folder', () => {
  mkdirSync( join( dir, 'exports' ), { recursive: true } );
  const t = new Date( Date.now() - 60_000 );
  utimesSync( join( dir, 'exports' ), t, t );
  const r = run( () => writeFileSync( join( dir, 'exports', 'inner.csv' ), 'x' ) );
  assert.ok( r.warnings.some( ( s ) => s.startsWith( 'exports/: a folder in the downloads directory changed' ) ), JSON.stringify( r.warnings ) );
} );

test( 'nothing is said about an unlinkable file that did not change, or to a caller that passed a plain Map', () => {
  writeFileSync( join( dir, 'old name.txt' ), 'x' );
  const quiet = run( () => writeFileSync( join( dir, 'fresh.csv' ), 'y' ) );
  assert.equal( quiet.warnings.some( ( s ) => s.startsWith( 'old name.txt:' ) ), false, JSON.stringify( quiet.warnings ) );
  writeFileSync( join( dir, 'another one.txt' ), 'z' );
  const plain = buildDownloadLinks( { before: new Map(), declared: [] } );
  assert.equal( plain.warnings.some( ( s ) => /characters a link cannot carry|a folder in the downloads directory/.test( s ) ), false );
} );

test( 'a declared name that cannot carry a link is warned about once, by the declared-name check', () => {
  const r = run( () => writeFileSync( join( dir, 'bad name.csv' ), 'x' ), [ 'bad name.csv' ] );
  const w = r.warnings.filter( ( s ) => s.startsWith( 'bad name.csv:' ) );
  assert.equal( w.length, 1, JSON.stringify( r.warnings ) );
  assert.match( w[ 0 ], /not a valid single-segment filename/ );
} );
