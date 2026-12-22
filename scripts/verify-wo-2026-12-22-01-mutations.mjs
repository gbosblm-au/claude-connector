#!/usr/bin/env node
// scripts/verify-wo-2026-12-22-01-mutations.mjs   (connector v13.75.0)
// ---------------------------------------------------------------------------
// WO-2026-12-22-01: every pin in src/tests/wo-2026-12-22-01-download-links.test.js,
// shown able to fail. Run through scripts/mutation-verifier.mjs: each probe
// passes on this tree, the mutation is applied to a scratch copy, and the same
// probe must then fail.
//
// Usage: node scripts/verify-wo-2026-12-22-01-mutations.mjs [CLAIM]
// ---------------------------------------------------------------------------

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-22-01-download-links.test.js';
const DL = 'src/utils/downloadLinks.js';
const m = ( claim, name, pattern, find, replace ) => ( { claim, name, test: T, pattern, edits: [ { file: DL, find, replace } ] } );

const XLSX = 'a .xlsx link carries sheet_count';
const MUTATIONS = [
  // Counts measured from the file
  m( 'COUNT', 'no count is measured', XLSX,
    "  const ext = extname( filename ).toLowerCase();\n  if ( '.xlsx' !== ext && '.pptx' !== ext ) return {};",
    "  const ext = extname( filename ).toLowerCase();\n  if ( true ) return {};" ),
  m( 'COUNT', 'the count is measured and not put on the link', XLSX, '    // v1.1.0: sheet_count or slide_count, measured from the file (measuredCounts).\n    ...counts,\n', '' ),
  m( 'COUNT', 'a hidden sheet is not counted', XLSX,
    "    const sheets = ( block[ 1 ].match( /<(?:[A-Za-z_][\\w.-]*:)?sheet\\b[^>]*>/g ) || [] ).length;",
    "    const sheets = ( block[ 1 ].match( /<(?:[A-Za-z_][\\w.-]*:)?sheet\\b[^>]*>/g ) || [] ).filter( ( s ) => ! /hidden/.test( s ) ).length;" ),
  m( 'COUNT', 'a slide\'s relationships file counts as a slide', 'a .pptx link carries slide_count',
    '      const slides = members.filter( ( m ) => /^ppt\\/slides\\/slide\\d+\\.xml$/.test( m.name ) ).length;',
    '      const slides = members.filter( ( m ) => /^ppt\\/slides\\//.test( m.name ) ).length;' ),
  m( 'COUNT', 'there is no size ceiling', 'measuredCounts counts nothing it cannot read',
    '  if ( ! Number.isFinite( size ) || size <= 0 || size > MAX_MEASURED_BYTES ) return {};', '  if ( ! Number.isFinite( size ) || size <= 0 ) return {};' ),
  m( 'COUNT', 'a workbook with no sheets block counts one', 'measuredCounts counts nothing it cannot read',
    '    if ( ! block ) return {};', '    if ( ! block ) return { sheet_count: 1 };' ),
  // What changed and cannot be linked is said
  m( 'WARN', 'an unlinkable file is passed over again', 'a changed file whose name cannot carry a link is named',
    '  warnings.push( ...unlinkableWarnings( before, after, declared ) );\n', '' ),
  m( 'WARN', 'a file that did not change is warned about', 'nothing is said about an unlinkable file that did not change',
    '    if ( was.get( name ) === fp || named.has( name ) ) continue;', '    if ( named.has( name ) ) continue;' ),
  m( 'WARN', 'a plain Map is read as an empty snapshot', 'nothing is said about an unlinkable file that did not change',
    "  const was = before && before.unlinkable instanceof Map ? before.unlinkable : null;",
    "  const was = before && before.unlinkable instanceof Map ? before.unlinkable : new Map();" ),
  m( 'WARN', 'a declared name is warned about twice', 'a declared name that cannot carry a link is warned about once',
    '    if ( was.get( name ) === fp || named.has( name ) ) continue;', '    if ( was.get( name ) === fp ) continue;' ),
  m( 'WARN', 'a folder is not recorded', 'a file inside a folder is named by its folder',
    "          if ( st.isDirectory() ) unlinkable.set( name, `dir:${ st.size }:${ st.mtimeMs }` );\n", '' ),
  m( 'WARN', 'the suggested name is not link-safe', 'a changed file whose name cannot carry a link is named',
    "  const s = String( name ).replace( /[^A-Za-z0-9._-]+/g, '_' )", "  const s = String( name ).replace( /[^A-Za-z0-9._() -]+/g, '_' )" ),
];

const only = process.argv[ 2 ] || null;
const code = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo1222-cc-', only } );
console.log( `${ MUTATIONS.length } named mutations (WO-2026-12-22-01, connector 13.75.0).` );
process.exit( code );
