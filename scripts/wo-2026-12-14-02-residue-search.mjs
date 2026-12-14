#!/usr/bin/env node
/**
 * scripts/wo-2026-12-14-02-residue-search.mjs   (claude-connector v13.62.0, WORK-ORDER-2026-12-14-02)
 *
 * Two derived searches, read-only, in one run. Neither changes a file.
 *
 *   B-R5, B-R6, B-R8  The 40,000 always-load figure on the volume: every
 *              module body, CORE.md, PERSONALITY.md and every manifest input
 *              (MANIFEST.json, MANIFEST_APPEND.json, DISPATCH_RULES.json,
 *              references/manifest/*.json). Each hit is classified, by a rule
 *              stated in the report, as:
 *                - history: it records the figure as removed or past;
 *                - constraint: it asserts the figure as a limit;
 *                - unclassified: neither rule matched, so a person decides.
 *              Each hit is also marked:
 *                - compile_input: a file the compile reads on every session,
 *                  meaning CORE.md, PERSONALITY.md, the manifest inputs, and
 *                  the body of every always_load or mandatory: true module;
 *                - named_by_order: one of the five the order named, or a
 *                  finding (P7).
 *              B-R8 passes only when no constraint or unclassified hit of the
 *              figure is in a compile input. This script corrects nothing.
 *              B-R6's corrections wait for Brian's O1 ruling, and
 *              meta-dispatch-immutability for his separate ruling (B-R7, P3).
 *   A-R1       The removed account variable (the order's identifier), in
 *              every text file on the volume and in every source tree given:
 *                - this connector's root, always;
 *                - --also DIR, repeatable, for the gateway or the client
 *                  gateway.
 *              Each hit is marked history (a versioned CHANGELOG-, DELIVERY-,
 *              HOTFIX- or DEPLOYMENT- record, left as written) or live.
 *              A-R1 passes when no live hit remains. The identifier is
 *              assembled at run time, so this file is not itself a hit.
 *
 *   node scripts/wo-2026-12-14-02-residue-search.mjs [--volume /data/skill/ava]
 *     [--also /path/to/Gateway-Service]... [--json out.json]
 *
 * Exit 0 when the report was produced, whatever it found; 2 on bad input.
 */

import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve, relative, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CEILING_PATTERNS, hitsIn, walk, volumeCategory, TEXT_EXT, CODE_EXT } from './wo-2026-12-14-01-ceiling-search.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );

export const ORDER = 'WORK-ORDER-2026-12-14-02';

/** The five places the order named (B.2). */
export const NAMED_BY_ORDER = Object.freeze( {
  modules: Object.freeze( [ 'meta-code-review-protocol', 'meta-content-loss-export', 'meta-dispatch-immutability', 'meta-test-space-discipline' ] ),
  files: Object.freeze( [ 'MANIFEST_APPEND.json' ] ),
} );

/** The figure's own patterns, the ones B-R8 is judged on. */
export const FIGURE_PATTERNS = Object.freeze( CEILING_PATTERNS.filter( ( p ) => [ 'figure_40000', 'figure_40k', 'env_variable' ].includes( p.name ) ) );

/** A-R1: the removed identifier, assembled so no source line spells it. */
export const REMOVED_IDENTIFIER = [ 'TS', 'CLIENT', 'USER', 'ID' ].join( '_' );
export const IDENTITY_PATTERNS = Object.freeze( [
  Object.freeze( { name: 'removed_account_variable', re: new RegExp( REMOVED_IDENTIFIER ) } ),
] );

/** B-R6: the classification rule, stated in every report. */
export const ASSERTION_RULE = Object.freeze( {
  history: 'the line says the figure was removed, retired, superseded or past (removed, retired, no longer, formerly, previously, superseded, deleted, used to, was, were, 2026-12-14)',
  constraint: 'otherwise, the line uses the figure as a limit (budget, ceiling, cap, limit, headroom, must, should, within, under, exceed, over, keep, stay, allowance, maximum, max)',
  unclassified: 'neither: a person reads the line and decides',
  basis: 'by line, heuristic; every hit is listed so each can be read before anything is corrected',
} );

const HISTORY_RE = /\b(removed|retired|no longer|formerly|previously|superseded|deleted|used to|was|were)\b|2026-12-14/i;
const CONSTRAINT_RE = /\b(budget|ceiling|cap|limit|headroom|must|should|within|under|exceeds?|over|keep|stay|allowance|maximum|max)\b/i;

/** B-R6: history, constraint or unclassified, for one line. Pure. */
export function classifyAssertion( line ) {
  if ( HISTORY_RE.test( line ) ) return 'history';
  if ( CONSTRAINT_RE.test( line ) ) return 'constraint';
  return 'unclassified';
}

/** A-R1: a versioned record left as written, or a live file. Pure. */
export function identityHitKind( rel ) {
  return /(^|\/)(CHANGELOG-|DELIVERY-|HOTFIX-|DEPLOYMENT[-_])/.test( rel.replace( /\\/g, '/' ) ) ? 'history' : 'live';
}

function readJson( p, fallback ) { try { return JSON.parse( readFileSync( p, 'utf8' ) ); } catch { return fallback; } }

/**
 * The whole run. Exported so the test drives it on a temporary volume.
 *
 * @param {{ avaDir: string, also?: string[] }} o
 * @returns {Promise<object>} the report
 */
export async function runResidueSearch( { avaDir, also = [] } ) {
  const SM = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'skill-modular.js' ) ).href );
  const MF = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'manifest-fragments.js' ) ).href );
  const FILES = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'module-files.js' ) ).href );
  const LC = await import( pathToFileURL( join( ROOT, 'scripts', 'wo-2026-12-12-06-live-check.mjs' ) ).href );

  const paths = LC.pathsFor( SM.getModularPaths(), avaDir );
  const merged = MF.loadMergedManifest( paths, ( p, fb ) => readJson( p, fb ), { quiet: true } ).manifest;
  // Module by resolved file, with its guarantee.
  const byFile = new Map();
  for ( const m of merged.modules || [] ) {
    if ( ! m || ! m.id ) continue;
    const r = FILES.resolveModulePath( m.id, { paths, manifest: merged } );
    if ( r.resolved_path_absolute ) byFile.set( resolve( r.resolved_path_absolute ), { id: m.id, always_load: Boolean( m.always_load ), mandatory: m.mandatory === true } );
  }
  const inputs = new Set( [ 'CORE.md', 'PERSONALITY.md', 'MANIFEST.json', 'MANIFEST_APPEND.json', 'DISPATCH_RULES.json' ] );

  const report = {
    order: ORDER, connector_version: readJson( join( ROOT, 'package.json' ), {} ).version, volume: avaDir,
    b: { patterns: CEILING_PATTERNS.map( ( p ) => ( { name: p.name, regex: String( p.re ), judged_for_b_r8: FIGURE_PATTERNS.includes( p ) } ) ),
      rule: ASSERTION_RULE, scope: 'every module body, CORE.md, PERSONALITY.md, MANIFEST.json, MANIFEST_APPEND.json, DISPATCH_RULES.json and references/manifest/*.json on the volume',
      hits: [] },
    a_r1: { identifier_pattern: String( IDENTITY_PATTERNS[ 0 ].re ), roots: [], hits: [] },
    skipped: [],
  };

  // B-R5: the volume's module bodies and compile inputs.
  for ( const f of walk( avaDir, [], { exts: TEXT_EXT } ) ) {
    const rel = relative( avaDir, f.path ).replace( /\\/g, '/' );
    const cat = volumeCategory( rel );
    if ( ! [ 'core', 'personality', 'manifest', 'dispatch_rules', 'fragment', 'module' ].includes( cat ) ) continue;
    let text;
    try { text = readFileSync( f.path, 'utf8' ); } catch ( err ) { report.skipped.push( { file: rel, why: err.message } ); continue; }
    const mod = byFile.get( resolve( f.path ) ) || null;
    const compileInput = inputs.has( rel ) || cat === 'fragment' || Boolean( mod && ( mod.always_load || mod.mandatory ) );
    const named = ( mod && NAMED_BY_ORDER.modules.includes( mod.id ) ) || NAMED_BY_ORDER.files.includes( rel );
    for ( const h of hitsIn( text ) ) {
      report.b.hits.push( { file: rel, category: cat, module_id: mod ? mod.id : null, always_load: Boolean( mod && mod.always_load ), mandatory: Boolean( mod && mod.mandatory ),
        compile_input: compileInput, named_by_order: Boolean( named ), ...h, figure: FIGURE_PATTERNS.some( ( p ) => p.name === h.pattern ),
        assertion: classifyAssertion( h.text ) } );
    }
  }
  const fig = report.b.hits.filter( ( h ) => h.figure );
  const blocking = fig.filter( ( h ) => h.compile_input && h.assertion !== 'history' );
  report.b.summary = {
    hits: report.b.hits.length,
    figure_hits: fig.length,
    named_by_order: report.b.hits.filter( ( h ) => h.named_by_order ).length,
    not_named_by_order: report.b.hits.filter( ( h ) => ! h.named_by_order ).length,
    by_assertion: Object.fromEntries( [ 'constraint', 'unclassified', 'history' ].map( ( a ) => [ a, fig.filter( ( h ) => h.assertion === a ).length ] ) ),
    files_with_figure: [ ...new Set( fig.map( ( h ) => h.file ) ) ],
    always_load_modules_with_figure: [ ...new Set( fig.filter( ( h ) => h.always_load ).map( ( h ) => h.module_id ) ) ],
    named_modules_without_a_hit: NAMED_BY_ORDER.modules.filter( ( id ) => ! fig.some( ( h ) => h.module_id === id ) ),
  };
  report.b.b_r8 = {
    pass: blocking.length === 0,
    rule: 'no constraint or unclassified hit of the figure in a compile input (CORE.md, PERSONALITY.md, the manifest inputs, or an always_load or mandatory: true module body)',
    blocking: blocking.map( ( h ) => ( { file: h.file, line: h.line, module_id: h.module_id, assertion: h.assertion, text: h.text } ) ),
  };

  // A-R1: the volume, this connector, and every --also root.
  const scan = ( rootDir, label, exts ) => {
    for ( const f of walk( rootDir, [], { exts } ) ) {
      const rel = relative( rootDir, f.path ).replace( /\\/g, '/' );
      let text;
      try { text = readFileSync( f.path, 'utf8' ); } catch { continue; }
      for ( const h of hitsIn( text, IDENTITY_PATTERNS ) ) report.a_r1.hits.push( { root: label, file: rel, kind: identityHitKind( rel ), ...h } );
    }
  };
  const srcExts = new Set( [ ...TEXT_EXT, ...CODE_EXT, '.php', '.ts', '.tsx', '.toml', '.example', '.env', '.sh', '.sql' ] );
  scan( avaDir, 'volume', TEXT_EXT );
  report.a_r1.roots.push( { label: 'volume', path: avaDir } );
  scan( ROOT, 'connector', srcExts );
  report.a_r1.roots.push( { label: 'connector', path: ROOT } );
  for ( const dir of also ) {
    if ( ! existsSync( dir ) ) { report.skipped.push( { file: dir, why: '--also directory does not exist' } ); continue; }
    scan( dir, basename( resolve( dir ) ), srcExts );
    report.a_r1.roots.push( { label: basename( resolve( dir ) ), path: resolve( dir ) } );
  }
  const live = report.a_r1.hits.filter( ( h ) => h.kind === 'live' );
  report.a_r1.summary = {
    hits: report.a_r1.hits.length, live: live.length, history: report.a_r1.hits.length - live.length,
    pass: live.length === 0,
    rule: 'no live file names the removed identifier; versioned CHANGELOG-, DELIVERY-, HOTFIX- and DEPLOYMENT- records are history and are left as written',
    live_files: [ ...new Set( live.map( ( h ) => `${ h.root }:${ h.file }` ) ) ],
  };
  return report;
}

async function main( argv ) {
  const arg = ( k ) => { const i = argv.indexOf( k ); return i === -1 ? null : argv[ i + 1 ]; };
  const all = ( k ) => argv.flatMap( ( a, i ) => ( a === k && argv[ i + 1 ] ? [ argv[ i + 1 ] ] : [] ) );
  const SM = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'skill-modular.js' ) ).href );
  const avaDir = resolve( arg( '--volume' ) || SM.getModularPaths().avaDir );
  if ( ! existsSync( join( avaDir, 'MANIFEST.json' ) ) ) {
    console.error( `${ avaDir } has no MANIFEST.json\nusage: node scripts/wo-2026-12-14-02-residue-search.mjs [--volume AVA_DIR] [--also DIR]... [--json out.json]` );
    return 2;
  }
  const report = await runResidueSearch( { avaDir, also: all( '--also' ) } );
  const text = JSON.stringify( report, null, 1 );
  if ( arg( '--json' ) ) writeFileSync( resolve( arg( '--json' ) ), `${ text }\n` );
  console.log( text );
  const b = report.b.summary;
  console.log( `\nB-R5: ${ b.hits } hit(s), ${ b.figure_hits } of the figure itself; ${ b.named_by_order } in the five places the order named and ${ b.not_named_by_order } it did not name (P7).` );
  console.log( `B-R6: the figure as constraint ${ b.by_assertion.constraint }, unclassified ${ b.by_assertion.unclassified }, history ${ b.by_assertion.history } (rule: ${ ASSERTION_RULE.basis }).` );
  console.log( `B-R8: ${ report.b.b_r8.pass ? 'PASS' : `NOT MET: ${ report.b.b_r8.blocking.length } hit(s) in compile inputs: ${ [ ...new Set( report.b.b_r8.blocking.map( ( h ) => h.file ) ) ].join( ', ' ) }` }.` );
  const a = report.a_r1.summary;
  console.log( `A-R1: ${ a.pass ? 'PASS' : 'NOT MET' }: ${ a.hits } hit(s), ${ a.live } live, ${ a.history } in versioned history${ a.live ? `; live: ${ a.live_files.join( ', ' ) }` : '' }.` );
  return 0;
}

if ( process.argv[ 1 ] && fileURLToPath( import.meta.url ) === resolve( process.argv[ 1 ] ) ) {
  main( process.argv.slice( 2 ) ).then( ( c ) => { process.exitCode = c; } ).catch( ( err ) => { console.error( err && err.stack || err ); process.exitCode = 1; } );
}
