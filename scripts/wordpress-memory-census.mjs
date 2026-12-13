#!/usr/bin/env node
/**
 * scripts/wordpress-memory-census.mjs   (claude-connector v13.59.0)
 *
 * WORK-ORDER-2026-12-13-03 Amendment 1, M2, M7, C-M5. Read-only on both
 * stores: it never writes, deletes or upserts anything.
 *
 * Until v13.59.0 an owner connector sent every memory_* call to the WordPress
 * plugin's MySQL store (AVA_MEMORY_WP_URL), which the gateway's recall surface
 * does not read. The boot ping counted 309 records there; the gateway's
 * Postgres memory table answered 1,631 for the same account. Whether the 309
 * are a subset, a superseded copy or a separate population is not established
 * (Amendment 1, M7), and a write that landed only in WordPress was a silent loss
 * to recall. This script counts that population before anything is retired,
 * and gives the WordPress count to compare before and after the release (C-M5).
 *
 * It reads WordPress the way the 13.58.0 owner route did (GET with
 * X-Ava-Memory-Key: /stats, then /list?category=...&include_value=true per
 * category, so a 500-row page cannot hide records), and the gateway through
 * its /memory/* endpoints (POST /memory/stats and /memory/list with api_key and
 * user_id, the account's visible scope). Each WordPress record is placed in one
 * group by (category, key):
 *
 *   same           in both, the same value
 *   value_differs  in both, different values (newer side named)
 *   wordpress_only in WordPress and not visible in Postgres: the population a
 *                  WordPress-routed write left outside the recall surface
 *
 * Environment: AVA_MEMORY_WP_URL, AVA_MEMORY_WP_KEY; for the comparison,
 * TS_TENANT_GATEWAY_URL, TS_CLIENT_API_KEY and TS_CLIENT_USER_ID (or --user).
 *
 *   node scripts/wordpress-memory-census.mjs [--user N] [--wordpress-only] [--json out.json]
 *
 * --wordpress-only counts WordPress alone (the C-M5 before and after count).
 * Exit 0 when no record is WordPress-only, 1 when some are, 2 on usage or
 * missing configuration, 3 when a store could not be read.
 */

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Place every WordPress record in one group. Pure.
 *
 * @param {Array<{category: string, key: string, value?: unknown, updated_at?: string}>} wpEntries
 * @param {Array<{category: string, key: string, value?: unknown, updated_at?: string}>} gwEntries
 * @returns {{ wordpress_total: number, postgres_visible: number, same: number, value_differs: Array<object>, wordpress_only: Array<object>, by_category: object }}
 */
export function reconcile( wpEntries, gwEntries ) {
  const k = ( e ) => `${ e.category }\u0000${ e.key }`;
  const norm = ( v ) => ( typeof v === 'string' ? v : JSON.stringify( v ?? null ) );
  const gw = new Map( gwEntries.map( ( e ) => [ k( e ), e ] ) );
  const out = { wordpress_total: wpEntries.length, postgres_visible: gwEntries.length, same: 0, value_differs: [], wordpress_only: [], by_category: {} };
  for ( const e of wpEntries ) {
    const cat = out.by_category[ e.category ] || ( out.by_category[ e.category ] = { wordpress: 0, same: 0, value_differs: 0, wordpress_only: 0 } );
    cat.wordpress += 1;
    const g = gw.get( k( e ) );
    if ( ! g ) {
      out.wordpress_only.push( { category: e.category, key: e.key, updated_at: e.updated_at || null } );
      cat.wordpress_only += 1;
    } else if ( norm( g.value ) === norm( e.value ) ) {
      out.same += 1;
      cat.same += 1;
    } else {
      const wpAt = Date.parse( e.updated_at || '' );
      const gwAt = Date.parse( g.updated_at || '' );
      out.value_differs.push( { category: e.category, key: e.key, wordpress_updated_at: e.updated_at || null, postgres_updated_at: g.updated_at || null,
        newer: Number.isFinite( wpAt ) && Number.isFinite( gwAt ) ? ( wpAt > gwAt ? 'wordpress' : ( gwAt > wpAt ? 'postgres' : 'same_time' ) ) : 'unknown' } );
      cat.value_differs += 1;
    }
  }
  return out;
}

/** The report's lines. Pure. */
export function reportLines( r ) {
  const lines = [ `WordPress store: ${ r.wordpress_total } record(s).` ];
  if ( r.postgres_visible === null ) {
    lines.push( 'Postgres not compared (--wordpress-only).' );
    return lines;
  }
  lines.push( `WORDPRESS ONLY (written outside the recall surface): ${ r.wordpress_only.length }.` );
  lines.push( `In both stores: ${ r.same } with the same value, ${ r.value_differs.length } with a different value `
    + `(${ r.value_differs.filter( ( d ) => d.newer === 'wordpress' ).length } newer in WordPress).` );
  lines.push( `Postgres rows visible to this account: ${ r.postgres_visible }.` );
  for ( const [ cat, c ] of Object.entries( r.by_category ).sort() ) {
    lines.push( `  ${ cat }: ${ c.wordpress } in WordPress, ${ c.wordpress_only } only there, ${ c.value_differs } differing, ${ c.same } the same` );
  }
  return lines;
}

/** Arguments. Throws on anything unrecognised. */
export function parseArgs( argv ) {
  const o = { user: null, wordpressOnly: false, json: null };
  for ( let i = 0; i < argv.length; i += 1 ) {
    const a = argv[ i ];
    if ( a === '--user' ) {
      const v = argv[ ++i ];
      if ( ! /^[1-9]\d*$/.test( String( v ) ) ) throw new Error( '--user must be a positive whole number' );
      o.user = Number( v );
    } else if ( a === '--wordpress-only' ) o.wordpressOnly = true;
    else if ( a === '--json' ) o.json = argv[ ++i ];
    else throw new Error( `unknown argument ${ a }` );
  }
  return o;
}

async function getJson( url, init ) {
  const res = await fetch( url, { ...init, signal: AbortSignal.timeout( 20000 ) } );
  const text = await res.text();
  if ( ! res.ok ) throw new Error( `${ url.split( '?' )[ 0 ] } returned ${ res.status }: ${ text.slice( 0, 200 ) }` );
  return JSON.parse( text );
}

/**
 * Every record in the WordPress store, read category by category. Read-only.
 */
export async function readWordPress( wpUrl, wpKey ) {
  const base = wpUrl.replace( /\/$/, '' );
  const headers = { 'X-Ava-Memory-Key': wpKey, 'User-Agent': 'claude-connector (wordpress-memory-census, read-only)' };
  const stats = await getJson( `${ base }/stats`, { headers } );
  const out = [];
  for ( const row of stats.categories || [] ) {
    const page = await getJson( `${ base }/list?category=${ encodeURIComponent( row.category ) }&include_value=true`, { headers } );
    for ( const e of page.entries || [] ) out.push( { category: e.category ?? row.category, key: e.key, value: e.value, updated_at: e.updated_at || null } );
  }
  return { entries: out, stats_total: ( stats.categories || [] ).reduce( ( n, c ) => n + ( parseInt( c.count, 10 ) || 0 ), 0 ) };
}

/**
 * Every row of the gateway's memory table visible to the account. Read-only.
 */
export async function readGateway( gatewayUrl, apiKey, userId ) {
  const base = gatewayUrl.replace( /\/$/, '' );
  const post = ( path, extra = {} ) => getJson( `${ base }/memory/${ path }`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'claude-connector (wordpress-memory-census, read-only)' },
    body: JSON.stringify( { api_key: apiKey, user_id: userId, ...extra } ),
  } );
  const stats = await post( 'stats' );
  const out = [];
  for ( const row of stats.categories || [] ) {
    const page = await post( `list?category=${ encodeURIComponent( row.category ) }&include_value=true` );
    for ( const e of page.entries || [] ) out.push( { category: e.category ?? row.category, key: e.key, value: e.value, updated_at: e.updated_at || null } );
  }
  return { entries: out, rows: Number.isInteger( stats.rows ) ? stats.rows : null };
}

async function main( argv ) {
  let o;
  try { o = parseArgs( argv ); } catch ( err ) {
    console.error( `${ err.message }\nusage: node scripts/wordpress-memory-census.mjs [--user N] [--wordpress-only] [--json out.json]` );
    return 2;
  }
  const wpUrl = process.env.AVA_MEMORY_WP_URL || '';
  const wpKey = process.env.AVA_MEMORY_WP_KEY || '';
  if ( ! wpUrl || ! wpKey ) { console.error( 'AVA_MEMORY_WP_URL and AVA_MEMORY_WP_KEY are needed to read the WordPress store.' ); return 2; }
  const gwUrl = process.env.TS_TENANT_GATEWAY_URL || '';
  const gwKey = process.env.TS_CLIENT_API_KEY || '';
  const user = o.user ?? ( /^[1-9]\d*$/.test( String( process.env.TS_CLIENT_USER_ID || '' ) ) ? Number( process.env.TS_CLIENT_USER_ID ) : null );
  if ( ! o.wordpressOnly && ( ! gwUrl || ! gwKey || ! user ) ) {
    console.error( 'TS_TENANT_GATEWAY_URL, TS_CLIENT_API_KEY and an account (TS_CLIENT_USER_ID or --user) are needed for the comparison; or pass --wordpress-only.' );
    return 2;
  }
  let report;
  try {
    const wp = await readWordPress( wpUrl, wpKey );
    if ( o.wordpressOnly ) {
      report = { wordpress_total: wp.entries.length, wordpress_stats_total: wp.stats_total, postgres_visible: null, read_at: new Date().toISOString() };
    } else {
      const gw = await readGateway( gwUrl, gwKey, user );
      report = { ...reconcile( wp.entries, gw.entries ), wordpress_stats_total: wp.stats_total, postgres_rows_reported: gw.rows, account: user, read_at: new Date().toISOString() };
    }
  } catch ( err ) {
    console.error( `could not read a store: ${ err.message }` );
    return 3;
  }
  if ( o.json ) writeFileSync( resolve( o.json ), `${ JSON.stringify( report, null, 2 ) }\n` );
  console.log( reportLines( report ).join( '\n' ) );
  if ( report.wordpress_stats_total !== undefined && report.wordpress_stats_total !== report.wordpress_total ) {
    console.log( `Note: WordPress /stats counts ${ report.wordpress_stats_total }, the listed records ${ report.wordpress_total }.` );
  }
  return report.postgres_visible === null ? 0 : ( report.wordpress_only.length ? 1 : 0 );
}

if ( process.argv[ 1 ] && fileURLToPath( import.meta.url ) === resolve( process.argv[ 1 ] ) ) {
  main( process.argv.slice( 2 ) ).then( ( code ) => { process.exitCode = code; } );
}
