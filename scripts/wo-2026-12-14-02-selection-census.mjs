#!/usr/bin/env node
/**
 * scripts/wo-2026-12-14-02-selection-census.mjs   (claude-connector v13.62.0, WORK-ORDER-2026-12-14-02 Part C, D-R3)
 *
 * Read-only measurements of selection, taken from what is already logged and
 * registered. Nothing here changes what loads, moves a threshold (P4, C-R7)
 * or scores a new field (C-R9).
 *
 *   C-R6  The distribution of earned scores across the admitted set, from
 *         the `[compile] admitted {...}` lines the connector has logged since
 *         13.59.0. Each compile is a separate record; at least five are asked
 *         for, and the report says how many it read. Dropped arrivals
 *         (dropped_as) are not in the admitted set and are counted apart.
 *         Because the lines are read from logs, the census runs on compiles
 *         that carry none of Part C's changes (Part H).
 *   C-R8  Across the merged manifest: how many registrations declare
 *         triggers.regex, triggers.subjects and task_class, with ids for the
 *         two scored paths. Also, read from layer1Score's own source, which
 *         of the three the scorer reads.
 *   D-R3  The compile's wall time and the not-reached measurement's share,
 *         from the `[compile] summary` lines (13.62.0 onward; earlier lines
 *         carry no timing, and the report says so).
 *
 *   node scripts/wo-2026-12-14-02-selection-census.mjs --log compile-log.txt [--log ...]
 *     [--volume /data/skill/ava] [--json out.json]
 *
 * --log takes any text file holding the connector's log lines (a Railway log
 * export, for instance). D-R2: the release each log came from is not on the
 * line; record it beside the numbers, and mark a compile carrying R1, R3 and
 * R5 at once (the first 13.61.0 compile) as confounded wherever it is cited.
 *
 * Exit 0 when the report was produced; 2 on bad input.
 */

import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );

export const ORDER = 'WORK-ORDER-2026-12-14-02';
export const MIN_COMPILES = 5;

function readJson( p, fallback ) { try { return JSON.parse( readFileSync( p, 'utf8' ) ); } catch { return fallback; } }

/**
 * The JSON objects on every line carrying `marker`, in order. Lines that do
 * not parse are counted, not guessed at. Pure.
 *
 * @param {string} text
 * @param {string} marker  e.g. '[compile] admitted '
 * @returns {{ records: object[], unparsed: number }}
 */
export function linesOf( text, marker ) {
  const records = [];
  let unparsed = 0;
  for ( const line of String( text ).split( /\r?\n/ ) ) {
    const at = line.indexOf( marker );
    if ( at === -1 ) continue;
    const json = line.slice( at + marker.length );
    try { records.push( JSON.parse( json ) ); } catch { unparsed += 1; }
  }
  return { records, unparsed };
}

/**
 * C-R6 for one compile: the earned-score histogram of the admitted set (not
 * the dropped arrivals), by admitting layer, and the ids admitted on a
 * lexical score at exactly the threshold. Pure.
 *
 * @param {object} line         One parsed `[compile] admitted` object.
 * @param {number} lexicalAdmit DISPATCH_CONSTANTS.lexical_admit.
 */
export function earnedDistribution( line, lexicalAdmit ) {
  const modules = Array.isArray( line.modules ) ? line.modules : [];
  const admitted = modules.filter( ( m ) => ! m.dropped_as );
  const histogram = {};
  for ( const m of admitted ) {
    const k = String( Number( m.score_earned ) || 0 );
    histogram[ k ] = ( histogram[ k ] || 0 ) + 1;
  }
  const byLayer = {};
  for ( const m of admitted ) byLayer[ m.admitting_layer || 'none' ] = ( byLayer[ m.admitting_layer || 'none' ] || 0 ) + 1;
  const lexical = admitted.filter( ( m ) => m.admitting_layer === 'layer1' );
  return {
    admitted: admitted.length,
    dropped: modules.length - admitted.length,
    histogram,
    by_admitting_layer: byLayer,
    lexical_admitted: lexical.length,
    lexical_at_threshold: lexical.filter( ( m ) => Number( m.score_earned ) === lexicalAdmit ).map( ( m ) => m.module_id ),
    lexical_below_protection: lexical.filter( ( m ) => ! m.protected ).map( ( m ) => ( { id: m.module_id, earned: m.score_earned } ) ),
    scored_text: line.scored_text || null,
    path: line.path || null,
  };
}

/** The sum of several histograms. Pure. */
export function sumHistograms( list ) {
  const out = {};
  for ( const h of list ) for ( const [ k, v ] of Object.entries( h ) ) out[ k ] = ( out[ k ] || 0 ) + v;
  return Object.fromEntries( Object.entries( out ).sort( ( a, b ) => Number( a[ 0 ] ) - Number( b[ 0 ] ) ) );
}

/**
 * C-R8: what the merged manifest declares, and what the scorer reads. Pure
 * apart from reading the scorer's source text.
 *
 * @param {object} manifest   The merged manifest.
 * @param {string} scorerSrc  skill-modular.js, read as text.
 */
export function declarationCensus( manifest, scorerSrc ) {
  const mods = ( manifest.modules || [] ).filter( ( m ) => m && m.id );
  const nonEmpty = ( v ) => ( Array.isArray( v ) ? v.length > 0 : v !== undefined && v !== null && String( v ).trim() !== '' );
  const regex = mods.filter( ( m ) => nonEmpty( m.triggers && m.triggers.regex ) );
  const subjects = mods.filter( ( m ) => nonEmpty( m.triggers && m.triggers.subjects ) );
  const taskClass = mods.filter( ( m ) => nonEmpty( m.task_class ) || nonEmpty( m.triggers && m.triggers.task_class ) );
  const code = String( scorerSrc ).replace( /\r\n/g, '\n' );
  const start = code.indexOf( 'function layer1Score(' );
  const end = start === -1 ? -1 : code.indexOf( '\n}\n', start );
  const scorer = start === -1 ? '' : code.slice( start, end === -1 ? code.length : end ).split( '\n' ).filter( ( l ) => ! /^\s*\/\//.test( l ) ).join( '\n' );
  return {
    registrations: mods.length,
    triggers_regex: { modules: regex.length, ids: regex.map( ( m ) => m.id ), scored: /triggers\.regex/.test( scorer ), points_each: 1 },
    triggers_subjects: { modules: subjects.length, ids: subjects.map( ( m ) => m.id ), scored: /triggers\.subjects/.test( scorer ), points_each: 1 },
    task_class: { modules: taskClass.length, scored: /task_class/.test( scorer ) },
    scorer_found: start !== -1,
    note: 'C-R9: a census only. Nothing here scores task_class or changes regex or subjects.',
  };
}

/** D-R3 from the summary lines. Pure. */
export function timingOf( summaries ) {
  const withTiming = summaries.filter( ( s ) => s && s.timing && Number.isFinite( s.timing.compile_ms ) );
  const stat = ( xs ) => {
    if ( ! xs.length ) return null;
    const sorted = [ ...xs ].sort( ( a, b ) => a - b );
    const mid = Math.floor( sorted.length / 2 );
    return { n: xs.length, min: sorted[ 0 ], median: sorted.length % 2 ? sorted[ mid ] : ( sorted[ mid - 1 ] + sorted[ mid ] ) / 2, max: sorted[ sorted.length - 1 ] };
  };
  return {
    summaries: summaries.length,
    with_timing: withTiming.length,
    compile_ms: stat( withTiming.map( ( s ) => s.timing.compile_ms ) ),
    not_reached_measure_ms: stat( withTiming.map( ( s ) => s.timing.not_reached_measure_ms ) ),
    note: withTiming.length ? null : 'no summary line in these logs carries timing (it is logged from 13.62.0)',
  };
}

/**
 * The whole run. Exported so the test drives it.
 *
 * @param {{ logs: string[], avaDir?: string|null }} o  logs: file paths.
 */
export async function runSelectionCensus( { logs = [], avaDir = null } ) {
  const SM = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'skill-modular.js' ) ).href );
  const report = { order: ORDER, connector_version: readJson( join( ROOT, 'package.json' ), {} ).version, logs, volume: avaDir };

  // C-R6 and D-R3.
  const admittedLines = [];
  const summaries = [];
  let unparsed = 0;
  for ( const f of logs ) {
    const text = readFileSync( f, 'utf8' );
    const a = linesOf( text, '[compile] admitted ' );
    const s = linesOf( text, '[compile] summary ' );
    admittedLines.push( ...a.records );
    summaries.push( ...s.records );
    unparsed += a.unparsed + s.unparsed;
  }
  const lexicalAdmit = SM.DISPATCH_CONSTANTS.lexical_admit;
  const per = admittedLines.map( ( l, i ) => ( { compile: i + 1, ...earnedDistribution( l, lexicalAdmit ) } ) );
  report.c_r6 = {
    compiles_read: per.length,
    meets_minimum: per.length >= MIN_COMPILES,
    minimum: MIN_COMPILES,
    lexical_admit_as_read: lexicalAdmit,
    unparsed_lines: unparsed,
    histogram_all_compiles: sumHistograms( per.map( ( p ) => p.histogram ) ),
    lexical_at_threshold_all_compiles: per.reduce( ( n, p ) => n + p.lexical_at_threshold.length, 0 ),
    lexical_admitted_all_compiles: per.reduce( ( n, p ) => n + p.lexical_admitted, 0 ),
    per_compile: per,
    note: 'C-R7: no threshold is moved here. D-R2: record the release each log came from beside these numbers.',
  };
  report.d_r3 = timingOf( summaries );

  // C-R8.
  if ( avaDir ) {
    const MF = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'manifest-fragments.js' ) ).href );
    const LC = await import( pathToFileURL( join( ROOT, 'scripts', 'wo-2026-12-12-06-live-check.mjs' ) ).href );
    const paths = LC.pathsFor( SM.getModularPaths(), avaDir );
    const merged = MF.loadMergedManifest( paths, ( p, fb ) => readJson( p, fb ), { quiet: true } ).manifest;
    report.c_r8 = declarationCensus( merged, readFileSync( join( ROOT, 'src', 'tools', 'skill-modular.js' ), 'utf8' ) );
  } else {
    report.c_r8 = { ran: false, why: 'no --volume given' };
  }
  return report;
}

async function main( argv ) {
  const arg = ( k ) => { const i = argv.indexOf( k ); return i === -1 ? null : argv[ i + 1 ]; };
  const all = ( k ) => argv.flatMap( ( a, i ) => ( a === k && argv[ i + 1 ] ? [ argv[ i + 1 ] ] : [] ) );
  const logs = all( '--log' ).map( ( p ) => resolve( p ) );
  const missing = logs.filter( ( p ) => ! existsSync( p ) );
  const volume = arg( '--volume' ) ? resolve( arg( '--volume' ) ) : null;
  if ( missing.length || ( ! logs.length && ! volume ) || ( volume && ! existsSync( join( volume, 'MANIFEST.json' ) ) ) ) {
    console.error( `${ missing.length ? `not found: ${ missing.join( ', ' ) }\n` : '' }usage: node scripts/wo-2026-12-14-02-selection-census.mjs --log FILE [--log FILE]... [--volume AVA_DIR] [--json out.json]` );
    return 2;
  }
  const report = await runSelectionCensus( { logs, avaDir: volume } );
  const text = JSON.stringify( report, null, 1 );
  if ( arg( '--json' ) ) writeFileSync( resolve( arg( '--json' ) ), `${ text }\n` );
  console.log( text );
  const c6 = report.c_r6;
  console.log( `\nC-R6: ${ c6.compiles_read } compile(s) read${ c6.meets_minimum ? '' : ` (fewer than the ${ c6.minimum } asked for)` }; earned scores across the admitted sets: ${ JSON.stringify( c6.histogram_all_compiles ) }; `
    + `${ c6.lexical_at_threshold_all_compiles } of ${ c6.lexical_admitted_all_compiles } lexical admissions at exactly ${ c6.lexical_admit_as_read }.` );
  if ( report.c_r8.registrations !== undefined ) {
    const c8 = report.c_r8;
    console.log( `C-R8: ${ c8.registrations } registrations; triggers.regex ${ c8.triggers_regex.modules } (scored: ${ c8.triggers_regex.scored }), triggers.subjects ${ c8.triggers_subjects.modules } (scored: ${ c8.triggers_subjects.scored }), task_class ${ c8.task_class.modules } (scored: ${ c8.task_class.scored }).` );
  }
  console.log( `D-R3: ${ report.d_r3.with_timing ? `compile_ms ${ JSON.stringify( report.d_r3.compile_ms ) }, not_reached_measure_ms ${ JSON.stringify( report.d_r3.not_reached_measure_ms ) }` : report.d_r3.note }.` );
  return 0;
}

if ( process.argv[ 1 ] && fileURLToPath( import.meta.url ) === resolve( process.argv[ 1 ] ) ) {
  main( process.argv.slice( 2 ) ).then( ( c ) => { process.exitCode = c; } ).catch( ( err ) => { console.error( err && err.stack || err ); process.exitCode = 1; } );
}
