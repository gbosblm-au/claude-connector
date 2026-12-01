#!/usr/bin/env node
// scripts/verify-wo-2026-12-01-01-mutations.mjs   (connector v13.47.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-01-01 R8 (margin_marking on every payload): every pin
// the round added to src/tests/book-extract-margin.test.js, shown able to
// fail. The harness is verify-wo-2026-11-30-02-mutations.mjs's, unchanged: a
// sandbox copy, a control run that must pass with no skip, the mutation,
// a py_compile parse check (a syntax error is INVALID, not red), the same
// tests, at least one failure required, and the file restored.
//
// Needs python3 with PyMuPDF; without it the controls skip and are reported
// as failed controls, never as red.
//
// Usage: node scripts/verify-wo-2026-12-01-01-mutations.mjs [name filter]
// ---------------------------------------------------------------------------

import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const TEST = 'src/tests/book-extract-margin.test.js';
const BE = 'scripts/book_extract.py';

/** { name, file, find, replace, tests (name pattern) } */
const MUTATIONS = [
  { name: 'R8: a PDF is not marked extracted', file: BE, tests: 'C-MARGIN-MARKING|C-MARGIN-UNCHANGED',
    find: 'MARGIN_MARKING_BY_FORMAT = {"pdf": "extracted"}', replace: 'MARGIN_MARKING_BY_FORMAT = {}' },
  { name: 'R8: text is marked extracted', file: BE, tests: 'C-MARGIN-MARKING',
    find: 'MARGIN_MARKING_NO_GEOMETRY = "not_applicable_format"', replace: 'MARGIN_MARKING_NO_GEOMETRY = "extracted"' },
  { name: 'R8: the payload omits margin_marking', file: BE, tests: 'C-MARGIN-MARKING|C-MARGIN-UNCHANGED',
    find: '        "margin_marking": margin_marking_for(fmt),\n', replace: '' },
  { name: 'R8: the marking is decided from the margin found, not the format (a PDF with none reads not looked for)', file: BE, tests: 'C-MARGIN-MARKING|C-MARGIN-UNCHANGED',
    find: '        "margin_marking": margin_marking_for(fmt),', replace: '        "margin_marking": margin_marking_for(fmt) if margin_items else "not_applicable_format",' },
];

function run( dir, testFile, pattern ) {
  const r = spawnSync( process.execPath, [ '--test', `--test-name-pattern=${ pattern }`, testFile ], { cwd: dir, encoding: 'utf8', env: process.env } );
  const out = ( r.stdout || '' ) + ( r.stderr || '' );
  const num = ( k ) => { const m = out.match( new RegExp( `^# ${ k } (\\d+)`, 'm' ) ); return m ? Number( m[ 1 ] ) : 0; };
  return { pass: num( 'pass' ), fail: num( 'fail' ), skipped: num( 'skipped' ), out };
}

const filter = process.argv[ 2 ] ? new RegExp( process.argv[ 2 ], 'i' ) : null;
const box = mkdtempSync( join( tmpdir(), 'wo1201-mut-' ) );
cpSync( join( ROOT, 'src' ), join( box, 'src' ), { recursive: true } );
cpSync( join( ROOT, 'scripts' ), join( box, 'scripts' ), { recursive: true } );
cpSync( join( ROOT, 'package.json' ), join( box, 'package.json' ) );
if ( existsSync( join( ROOT, 'node_modules' ) ) ) symlinkSync( realpathSync( join( ROOT, 'node_modules' ) ), join( box, 'node_modules' ) );

let red = 0;
let failures = 0;
const list = MUTATIONS.filter( ( m ) => ! filter || filter.test( m.name ) );
try {
  for ( const mu of list ) {
    const control = run( box, TEST, mu.tests );
    if ( control.fail || ! control.pass || control.skipped ) {
      console.log( `FAIL  control  ${ mu.name }  (pass ${ control.pass }, fail ${ control.fail }, skipped ${ control.skipped })` );
      failures += 1;
      continue;
    }
    const target = join( box, mu.file );
    const original = readFileSync( target, 'utf8' );
    try {
      const eol = original.includes( '\r\n' ) ? '\r\n' : '\n';
      const find = mu.find.split( '\n' ).join( eol );
      if ( original.split( find ).length !== 2 ) { console.log( `FAIL  not-applied  ${ mu.name }  (${ mu.file }: the find text does not occur exactly once)` ); failures += 1; continue; }
      writeFileSync( target, original.replace( find, () => mu.replace.split( '\n' ).join( eol ) ) );
      const parse = spawnSync( 'python3', [ '-I', '-m', 'py_compile', target ], { encoding: 'utf8' } );
      if ( 0 !== parse.status ) { console.log( `FAIL  INVALID  ${ mu.name }  (the mutated ${ mu.file } does not compile)` ); failures += 1; continue; }
      const m = run( box, TEST, mu.tests );
      if ( m.fail > 0 ) { red += 1; console.log( `red   ${ mu.name }  (control pass ${ control.pass }; mutated fail ${ m.fail })` ); }
      else { failures += 1; console.log( `FAIL  SURVIVED  ${ mu.name }  (mutated pass ${ m.pass }, fail ${ m.fail })` ); }
    } finally {
      writeFileSync( target, original );
    }
  }
} finally {
  rmSync( box, { recursive: true, force: true } );
}
console.log( `${ red } of ${ list.length } red` );
process.exit( failures ? 1 : 0 );
