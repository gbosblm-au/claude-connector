#!/usr/bin/env node
/**
 * scripts/criterion8-check.mjs   (claude-connector v13.50.0, WORK-ORDER-2026-12-02-03 item C, criteria 11 and 13)
 *
 * Criterion 8 of WORK-ORDER-2026-12-02-02, restated: for each query, no
 * always_load module is demoted, the query's expected specialist is present
 * in modules_loaded, and the over_cap warning is absent. Demotion of other
 * specialists is permitted and is reported per module.
 *
 * "The query's highest-weighted specialist" is supplied per query by the
 * operator as `expected` (Brian's ruling of 2026-12-02): the compile's output
 * carries no per-module weights, and reading them would mean changing
 * skill-modular.js, which this order does not touch.
 *
 * Run on the connector, as scripts/always-load-reconcile.mjs is:
 *
 *   node scripts/criterion8-check.mjs --queries queries.json [--json out.json]
 *
 * queries.json: [ { "id": "q1", "query": "...", "expected": "module-id" }, ... ]
 * (at least one; the order names ten). Exit 0 when every query passes all
 * three parts, 1 when any fails, 2 on bad input. Each compile appends one
 * selection-telemetry record with session_id "criterion8-check".
 */

import { readFileSync, writeFileSync } from 'node:fs';

/**
 * Judge one compile against the three-part property. Pure.
 *
 * @param {{ id: string, query: string, expected: string }} q
 * @param {object} body          The skill_compile response body (parsed).
 * @param {string[]} alwaysLoad  The registered always-load ids.
 * @returns {{ id: string, query: string, expected: string, pass: boolean, always_load_demoted: string[],
 *   always_load_not_loaded: string[], expected_present: boolean, over_cap: boolean|null, demoted: string[], tokens_used: number|null }}
 */
export function judgeCriterion8( q, body, alwaysLoad ) {
  const loaded = new Set( Array.isArray( body && body.modules_loaded ) ? body.modules_loaded.map( String ) : [] );
  const occ = body && body.occupancy ? body.occupancy : null;
  const demoted = occ && occ.truncation && Array.isArray( occ.truncation.demoted ) ? occ.truncation.demoted.map( String ) : [];
  const alwaysDemoted = alwaysLoad.filter( ( id ) => demoted.includes( id ) );
  const alwaysMissing = alwaysLoad.filter( ( id ) => ! loaded.has( id ) );
  const expectedPresent = loaded.has( String( q.expected ) );
  const overCap = occ ? occ.over_cap === true : null;
  return {
    id: String( q.id ), query: String( q.query ), expected: String( q.expected ),
    pass: 0 === alwaysDemoted.length && 0 === alwaysMissing.length && expectedPresent && false === overCap,
    always_load_demoted: alwaysDemoted, always_load_not_loaded: alwaysMissing, expected_present: expectedPresent,
    over_cap: overCap, demoted, tokens_used: occ && Number.isFinite( occ.tokens_used ) ? occ.tokens_used : null,
  };
}

/**
 * Validate the operator's query file. Pure.
 * @param {unknown} list
 * @returns {string[]} problems; empty when usable
 */
export function queryFileProblems( list ) {
  if ( ! Array.isArray( list ) || ! list.length ) return [ 'the queries file must be a non-empty JSON array' ];
  const out = [];
  const ids = new Set();
  list.forEach( ( q, i ) => {
    for ( const k of [ 'id', 'query', 'expected' ] ) if ( ! q || 'string' !== typeof q[ k ] || ! q[ k ].trim() ) out.push( `entry ${ i }: ${ k } must be a non-empty string` );
    if ( q && q.id ) { if ( ids.has( q.id ) ) out.push( `entry ${ i }: id ${ q.id } repeats` ); ids.add( q.id ); }
  } );
  return out;
}

async function main() {
  const arg = ( f ) => { const i = process.argv.indexOf( f ); return -1 !== i ? process.argv[ i + 1 ] : null; };
  const file = arg( '--queries' );
  if ( ! file ) { console.error( '--queries <file> is required' ); process.exit( 2 ); }
  let list;
  try { list = JSON.parse( readFileSync( file, 'utf8' ) ); } catch ( err ) { console.error( `cannot read ${ file }: ${ err.message }` ); process.exit( 2 ); }
  const problems = queryFileProblems( list );
  if ( problems.length ) { problems.forEach( ( p ) => console.error( p ) ); process.exit( 2 ); }

  const { getModularPaths, handleSkillCompile } = await import( '../src/tools/skill-modular.js' );
  const { walkAlwaysLoadSurfaces } = await import( '../src/tools/always-load-census.js' );
  const alwaysLoad = walkAlwaysLoadSurfaces( getModularPaths() ).registered;
  const results = [];
  for ( const q of list ) {
    const res = await handleSkillCompile( { query: q.query, session_id: 'criterion8-check', module_access_level: 'full' } );
    const body = JSON.parse( res.content[ 0 ].text );
    const r = res.isError ? { id: q.id, query: q.query, expected: q.expected, pass: false, error: body.error || 'compile failed' } : judgeCriterion8( q, body, alwaysLoad );
    results.push( r );
    console.log( `${ r.pass ? 'PASS' : 'FAIL' }  ${ r.id }  expected ${ r.expected }: ${ r.error ? r.error : `present ${ r.expected_present }, always_load demoted [${ r.always_load_demoted.join( ', ' ) }], over_cap ${ r.over_cap }; demoted (${ r.demoted.length }): ${ r.demoted.join( ', ' ) || 'none' }` }` );
  }
  const failed = results.filter( ( r ) => ! r.pass ).length;
  console.log( `${ results.length - failed } of ${ results.length } queries pass the restated criterion 8` );
  const out = arg( '--json' );
  if ( out ) writeFileSync( out, JSON.stringify( { always_load: alwaysLoad, results }, null, 2 ) + '\n' );
  process.exit( failed ? 1 : 0 );
}

if ( import.meta.url === `file://${ process.argv[ 1 ] }` ) {
  main().catch( ( err ) => { console.error( `criterion 8 check failed to run: ${ err && err.message }` ); process.exit( 2 ); } );
}
