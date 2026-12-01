#!/usr/bin/env node
// scripts/verify-wo-2026-11-30-02-mutations.mjs   (connector v13.46.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-11-30-02 A5 (the margin, at extraction): every pin in
// src/tests/book-extract-margin.test.js, shown able to fail.
//
// The harness is verify-wo-2026-11-24-03-mutations.mjs's: for each mutation,
// copy the tree once into a sandbox, run the named tests on the unmutated
// sandbox (the control must pass with at least one test executed and none
// skipped), apply the mutation, confirm the mutated file still compiles (a
// syntax error is "red for the wrong reason" and is reported INVALID), run the
// same tests, and require at least one failure. The sandbox file is restored
// after each. The mutated file here is Python, so the parse check is
// `python3 -m py_compile`.
//
// Needs python3 with PyMuPDF; without it the controls skip and are reported
// as failed controls, never as red.
//
// Usage: node scripts/verify-wo-2026-11-30-02-mutations.mjs [name filter]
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
  { name: 'A5: a running head or page number is marked but left in the body', file: BE, tests: 'C-MARGIN-OUT',
    find: '                raw = remove_line_once(raw, item["text"])\n', replace: '' },
  { name: 'A5: a page with a side item is read unclipped (the stamp and the term stay in the body)', file: BE, tests: 'C-MARGIN-OUT',
    find: '        if clip is not None:\n            # v13.46.0 (A5)', replace: '        if False:\n            # v13.46.0 (A5)' },
  { name: 'A5: rotated text is not taken for the margin', file: BE, tests: 'C-MARGIN-OUT',
    find: '        if beside and (not l["horizontal"] or left is not None):', replace: '        if beside and left is not None and l["horizontal"]:' },
  { name: 'A5: the position carries no page', file: BE, tests: 'C-MARGIN-OUT',
    find: '        items = [dict(item, position=dict(item["position"], page=index + 1)) for item in g["side"]]',
    replace: '        items = [dict(item) for item in g["side"]]' },
  { name: 'A5: the working anchors ship in the payload', file: BE, tests: 'C-MARGIN-OUT',
    find: '        anchors = [a for a in (item.pop("anchors", None) or []) if a and a.strip()]',
    replace: '        anchors = [a for a in (item.get("anchors", None) or []) if a and a.strip()]' },
  { name: 'A5: the summary does not count by kind', file: BE, tests: 'C-MARGIN-SUMMARY',
    find: '        result["margin_summary"] = {"items": len(margin_items),', replace: '        result["margin_summary"] = {"items": len(margin_items), "by": None,' },
  { name: 'A5: an unplaced item is dropped, not named', file: BE, tests: 'C-MARGIN-UNITS',
    find: '        if home is None:\n            unassigned.append(item)', replace: '        if home is None:\n            pass' },
  { name: 'A5: a book with no margin gets margin keys (the payload changes for every book)', file: BE, tests: 'C-MARGIN-UNCHANGED',
    find: '    if margin_items:\n        unassigned = assign_margin(margin_items, chapters)',
    replace: '    if True:\n        unassigned = assign_margin(margin_items, chapters)' },
  { name: 'A5: the working list stays in source_meta', file: BE, tests: 'C-MARGIN-SUMMARY',
    find: '    margin_items = meta.pop("margin_items", None) if isinstance(meta, dict) else None',
    replace: '    margin_items = meta.get("margin_items", None) if isinstance(meta, dict) else None' },
  { name: 'A5: two pages make a running head', file: BE, tests: 'C-MARGIN-RECUR|C-MARGIN-UNITS',
    find: 'MARGIN_HEAD_MIN_PAGES = 3', replace: 'MARGIN_HEAD_MIN_PAGES = 2' },
  { name: 'A5: only the page opening anchors (a heading page goes unplaced)', file: BE, tests: 'C-MARGIN-RECUR',
    find: '        anchors = [text[:MARGIN_ANCHOR_CHARS], text[middle:middle + MARGIN_ANCHOR_CHARS]]',
    replace: '        anchors = [text[:MARGIN_ANCHOR_CHARS]]' },
  { name: 'A5: an upper-case Roman numeral is a page number', file: BE, tests: 'C-MARGIN-UNITS',
    find: '    return bool(re.fullmatch(r"\\d{1,4}|[ivxlc]{1,6}", text.strip()))', replace: '    return bool(re.fullmatch(r"\\d{1,4}|[ivxlcIVXLC]{1,6}", text.strip()))' },
  { name: 'A5: every equal line is removed, not the first', file: BE, tests: 'C-MARGIN-UNITS',
    find: '            return "\\n".join(lines[:i] + lines[i + 1:])', replace: '            return "\\n".join(l for l in lines if l.strip() != text)' },
];

function run( dir, testFile, pattern ) {
  const r = spawnSync( process.execPath, [ '--test', `--test-name-pattern=${ pattern }`, testFile ], { cwd: dir, encoding: 'utf8', env: process.env } );
  const out = ( r.stdout || '' ) + ( r.stderr || '' );
  const num = ( k ) => { const m = out.match( new RegExp( `^# ${ k } (\\d+)`, 'm' ) ); return m ? Number( m[ 1 ] ) : 0; };
  return { pass: num( 'pass' ), fail: num( 'fail' ), skipped: num( 'skipped' ), out };
}

const filter = process.argv[ 2 ] ? new RegExp( process.argv[ 2 ], 'i' ) : null;
const box = mkdtempSync( join( tmpdir(), 'wo3002-mut-' ) );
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
