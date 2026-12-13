#!/usr/bin/env node
/**
 * scripts/wo-2026-12-13-03-budget-update.mjs   (claude-connector v13.59.0, WORK-ORDER-2026-12-13-03 R1, R7, C1, C5)
 *
 * R1, C1: reads the live MANIFEST.json and prints its `budget` block in full,
 * every key and value, dated, and says which keys v13.59.0 reads. MANIFEST.json
 * is the only place the budget comes from: MANIFEST_APPEND.json and the
 * references/manifest fragments merge modules, triggers and the tag web, never
 * `budget` (src/tools/manifest-fragments.js loadMergedManifest).
 *
 * Part J, first falsifier: the order's figures (max_compiled_lines 9,200,
 * max_compiled_tokens 400,000) come from an eleven-day-old note. The report
 * compares each with the value read and names any difference; a difference
 * means the 05:41 boot was not reading what the order assumed, and the order
 * says to stop and report. --apply refuses unless --accept-differences is
 * passed after that has been read.
 *
 * R7, C5 (Brian, 2026-12-13: 700,000): with --apply, sets
 * budget.max_compiled_tokens to the figure (default 700000, or --figure N) and
 * budget.max_compiled_tokens_note to the arithmetic. No other key changes and
 * no key is removed (P4: the line keys stay in the file; v13.59.0 reads none
 * of them). Dry run by default. --apply copies the original beside it, writes
 * atomically, re-reads, checks that only those two keys of `budget` changed
 * and nothing outside `budget`, and restores the backup otherwise.
 *
 * P1 (R10): v13.59.0 names its estimator (ceil(chars x 0.3), DeepSeek's ratio)
 * on every compile, so the ceiling may be raised with this release.
 *
 *   node scripts/wo-2026-12-13-03-budget-update.mjs [--volume /data/skill/ava] [--figure 700000] \
 *     [--accept-differences] [--apply] [--json out.json]
 *
 * Exit: 0 done (or already done, or a clean dry run); 2 usage; 3 MANIFEST.json
 * unreadable; 4 the read differs from the order's figures and
 * --accept-differences was not passed; 6 the write did not verify and was
 * restored.
 */

import { readFileSync, existsSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { serialiseLike, writeAtomic } from './wo-2026-12-13-01-remove-module.mjs';

const ROOT = join( fileURLToPath( new URL( '.', import.meta.url ) ), '..' );
export const ORDER = 'WORK-ORDER-2026-12-13-03';
/** The order's R1 figures, from the 2026-12-02 note it says not to act on unverified. */
export const ORDER_FIGURES = Object.freeze( { max_compiled_lines: 9200, max_compiled_tokens: 400000, core_reserve_lines: 250, specialist_budget_lines: 650 } );
/** What v13.59.0 reads from `budget`, and what it no longer reads. */
export const READ_BY_13_59 = Object.freeze( [ 'max_compiled_tokens', 'max_compiled_tokens_note' ] );
export const NOT_READ_BY_13_59 = Object.freeze( [ 'max_compiled_lines', 'core_reserve_lines', 'frame_lane_lines', 'specialist_budget_lines', 'demotion_order' ] );
export const CHANGED_KEYS = Object.freeze( [ 'max_compiled_tokens', 'max_compiled_tokens_note' ] );

const sha256 = ( b ) => createHash( 'sha256' ).update( b ).digest( 'hex' );

/**
 * The budget block as read, key by key, with what reads it. Pure.
 */
export function describeBudgetBlock( budget, readAt ) {
  const b = budget && typeof budget === 'object' && ! Array.isArray( budget ) ? budget : null;
  const keys = b ? Object.keys( b ) : [];
  return {
    read_at: readAt,
    present: Boolean( b ),
    block: b,
    keys: keys.map( ( k ) => ( {
      key: k, value: b[ k ],
      read_by_13_59_0: READ_BY_13_59.includes( k ) ? 'yes' : ( NOT_READ_BY_13_59.includes( k ) ? 'no (retired by this order)' : 'no (read by no code)' ),
    } ) ),
  };
}

/**
 * The order's figures against the values read (Part J). Pure.
 */
export function compareWithOrder( budget ) {
  const b = budget && typeof budget === 'object' ? budget : {};
  return Object.entries( ORDER_FIGURES ).map( ( [ k, v ] ) => ( {
    key: k, order_figure: v, read: Object.prototype.hasOwnProperty.call( b, k ) ? b[ k ] : null,
    agrees: Object.prototype.hasOwnProperty.call( b, k ) && b[ k ] === v,
  } ) );
}

/**
 * The planned manifest: a deep copy with two budget keys set. Pure.
 */
export function planBudget( manifest, figure, note ) {
  const next = structuredClone( manifest );
  if ( ! next.budget || typeof next.budget !== 'object' || Array.isArray( next.budget ) ) next.budget = {};
  next.budget.max_compiled_tokens = figure;
  next.budget.max_compiled_tokens_note = note;
  return next;
}

/**
 * Only the two keys of `budget` changed, and nothing outside `budget`. Pure.
 */
export function diffBudget( before, after ) {
  const problems = [];
  const top = [ ...new Set( [ ...Object.keys( before ), ...Object.keys( after ) ] ) ].filter( ( k ) => k !== 'budget' && ! isDeepStrictEqual( before[ k ], after[ k ] ) );
  for ( const k of top ) problems.push( `top-level ${ k } changed` );
  const a = before.budget || {};
  const b = after.budget || {};
  const changed = [ ...new Set( [ ...Object.keys( a ), ...Object.keys( b ) ] ) ].filter( ( k ) => ! isDeepStrictEqual( a[ k ], b[ k ] ) );
  for ( const k of changed ) if ( ! CHANGED_KEYS.includes( k ) ) problems.push( `budget.${ k } changed` );
  for ( const k of Object.keys( a ) ) if ( ! ( k in b ) ) problems.push( `budget.${ k } was removed` );
  return { ok: problems.length === 0, changed_budget_keys: changed, problems };
}

async function main( argv ) {
  const arg = ( k ) => { const i = argv.indexOf( k ); return i === -1 ? null : argv[ i + 1 ]; };
  const flag = ( k ) => argv.includes( k );
  const usage = 'usage: node scripts/wo-2026-12-13-03-budget-update.mjs [--volume AVA_DIR] [--figure N] [--accept-differences] [--apply] [--json out.json]';
  if ( flag( '--help' ) ) { console.log( usage ); return 0; }
  const known = new Set( [ '--volume', '--figure', '--accept-differences', '--apply', '--json', '--help' ] );
  for ( let i = 0; i < argv.length; i += 1 ) {
    if ( ! known.has( argv[ i ] ) ) { console.error( `unknown argument ${ argv[ i ] }\n${ usage }` ); return 2; }
    if ( [ '--volume', '--figure', '--json' ].includes( argv[ i ] ) ) i += 1;
  }
  process.env.SELF_MODEL_ENABLED = process.env.SELF_MODEL_ENABLED || 'false';
  process.env.WP_SKILL_URL = '';
  const SM = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'skill-modular.js' ) ).href );
  const OCC = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'skill-occupancy.js' ) ).href );
  const avaDir = resolve( arg( '--volume' ) || SM.getModularPaths().avaDir );
  const manifestPath = join( avaDir, 'MANIFEST.json' );
  if ( ! existsSync( avaDir ) || ! statSync( avaDir ).isDirectory() || ! existsSync( manifestPath ) ) { console.error( `${ avaDir } is not an ava directory with a MANIFEST.json\n${ usage }` ); return 2; }
  const figureRaw = arg( '--figure' );
  const figure = figureRaw === null ? OCC.COMPILE_TOKEN_CAP_DEFAULT : Number( figureRaw );
  if ( ! Number.isInteger( figure ) || figure <= 0 || figure > 1000000 ) { console.error( `--figure must be a whole number of tokens from 1 to 1,000,000 (the model's window)\n${ usage }` ); return 2; }
  const note = figure === OCC.COMPILE_TOKEN_CAP_DEFAULT
    ? OCC.COMPILE_TOKEN_CAP_ARITHMETIC
    : `${ ORDER } O1: ${ figure } tokens against the DeepSeek V4 context window of 1,000,000 (maximum output 384,000), leaving ${ 1000000 - figure } for the reply and overhead. Charged on DeepSeek's published ratio, 0.3 tokens per English character.`;

  let raw;
  let manifest;
  try {
    raw = readFileSync( manifestPath, 'utf8' );
    manifest = JSON.parse( raw );
  } catch ( err ) {
    console.error( `MANIFEST.json could not be read or parsed (${ err.message }); nothing done.` );
    return 3;
  }
  const report = {
    order: ORDER, manifest: manifestPath, manifest_sha256: sha256( Buffer.from( raw, 'utf8' ) ),
    r1_budget: describeBudgetBlock( manifest.budget, new Date().toISOString() ),
    part_j_comparison: compareWithOrder( manifest.budget ),
    budget_source: 'MANIFEST.json budget only: MANIFEST_APPEND.json and fragments do not merge a budget (manifest-fragments.js loadMergedManifest).',
    plan: { set: { max_compiled_tokens: figure, max_compiled_tokens_note: note }, unchanged: 'every other key, in budget and outside it; no key removed' },
  };
  const differences = report.part_j_comparison.filter( ( c ) => ! c.agrees );
  const done = manifest.budget && manifest.budget.max_compiled_tokens === figure && manifest.budget.max_compiled_tokens_note === note;
  const out = ( code ) => {
    if ( arg( '--json' ) ) writeFileSync( resolve( arg( '--json' ) ), `${ JSON.stringify( report, null, 2 ) }\n` );
    console.log( JSON.stringify( report, null, 2 ) );
    console.log( `\n${ report.verdict }` );
    return code;
  };
  if ( done ) { report.verdict = `Already done: budget.max_compiled_tokens is ${ figure } with its arithmetic. Nothing written.`; return out( 0 ); }
  if ( differences.length && ! flag( '--accept-differences' ) ) {
    report.verdict = `Part J: the budget read differs from the order's figures on ${ differences.map( ( d ) => `${ d.key } (order ${ d.order_figure }, read ${ JSON.stringify( d.read ) })` ).join( '; ' ) }. `
      + 'The order says to stop and report. Read the block above; pass --accept-differences to proceed.';
    return out( flag( '--apply' ) ? 4 : 0 );
  }
  if ( ! flag( '--apply' ) ) {
    report.verdict = `Dry run: would set budget.max_compiled_tokens to ${ figure } and budget.max_compiled_tokens_note, and change nothing else. Run again with --apply to write.`;
    return out( 0 );
  }
  const next = planBudget( manifest, figure, note );
  const text = serialiseLike( next, raw ).text;
  const backup = `${ manifestPath }.bak-${ ORDER.toLowerCase() }-${ new Date().toISOString().replace( /[:.]/g, '-' ) }`;
  copyFileSync( manifestPath, backup );
  if ( sha256( readFileSync( backup ) ) !== report.manifest_sha256 ) {
    report.verdict = 'MANIFEST.json changed while this ran (its backup does not match what was read). Nothing was written.';
    return out( 6 );
  }
  writeAtomic( manifestPath, text );
  let ok = false;
  let recheck = null;
  try {
    const written = JSON.parse( readFileSync( manifestPath, 'utf8' ) );
    recheck = diffBudget( manifest, written );
    ok = recheck.ok && isDeepStrictEqual( written, next );
  } catch ( err ) {
    recheck = { ok: false, problems: [ `re-read failed: ${ err.message }` ] };
  }
  report.applied = { backup, verified: ok, diff: recheck };
  if ( ! ok ) {
    copyFileSync( backup, manifestPath );
    report.verdict = 'The written MANIFEST.json did not verify; the original was put back from the backup.';
    return out( 6 );
  }
  report.verdict = `Written: budget.max_compiled_tokens ${ figure }, with its arithmetic in budget.max_compiled_tokens_note. Backup at ${ backup }. The next compile reads it (the manifest is read through an mtime-checked cache).`;
  return out( 0 );
}

if ( process.argv[ 1 ] && fileURLToPath( import.meta.url ) === resolve( process.argv[ 1 ] ) ) {
  main( process.argv.slice( 2 ) ).then( ( code ) => { process.exitCode = code; }, ( err ) => { console.error( err && err.stack || String( err ) ); process.exitCode = 1; } );
}
