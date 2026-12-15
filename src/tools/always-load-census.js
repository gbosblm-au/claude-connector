// src/tools/always-load-census.js  (claude-connector v13.50.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-02-03 item A: the always-load reconciliation (A4) and the
// floor (A5). Read only. Nothing in skill_compile's selection, demotion or
// assembly is changed by this file or reads from it.
//
// FOUR SURFACES, ONE THAT GOVERNS
// -------------------------------
// A module can be "always loaded" in four places:
//
//   1. MANIFEST.json meta_always_load: a list of paths. No code reads it.
//   2. Registration: always_load on a module entry in MANIFEST.json,
//      MANIFEST_APPEND.json or a references/manifest/*.json fragment. The
//      compile reads this, after the merge (layer0Mandatory: any merged entry
//      with a truthy always_load). This is the surface that governs (A1).
//      v13.56.0 (WORK-ORDER-2026-12-12-06 R6): layer0Mandatory also admits a
//      merged entry carrying mandatory: true, so the registered and declared
//      sets here are the compile's guaranteed set (always_load or
//      mandatory: true). The frontmatter comparison (surface 3) stays about
//      the always_load key alone: that is the key the frontmatter states.
//   3. The module file's frontmatter always_load. A record of intent (A3); it
//      governs nothing.
//   4. CORE.md, loaded by path on every compile.
//
// The check (A4) compares three derived sets, never a hand-written constant:
//
//   declared    the union of what surfaces 1 and 2 say, walked file by file
//   registered  what the merged manifest says, by the compile's own rule
//   loaded      what a real compile with no specialist selected loaded
//
// and fails on any difference in either direction. Frontmatter (surface 3) is
// compared with the registration module by module: a disagreement fails
// unless the governing registration records it, in an
// always_load_reconciliation object naming the frontmatter value, the
// registered value, a reason and a date (A3: reconciled to the registration,
// recorded in the fragment, the module body untouched).
//
// THE FLOOR (A5)
// --------------
// Measured over the loaded set only: CORE.md plus every loaded module's file,
// by the resolver the compile uses, in bytes, characters, lines and estimated
// tokens at the compile's own ceil(chars / 4). If any figure is printed as the
// always-load floor, it is this one.
// ---------------------------------------------------------------------------

import { existsSync, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';

import { loadManifestFragments, loadMergedManifest, parseModuleFrontmatter } from './manifest-fragments.js';
import { resolveModulePath } from './module-files.js';

/** The compile's token estimator (src/tools/skill-occupancy.js measurePart). */
export const tokensOf = ( text ) => Math.ceil( String( text ?? '' ).length / 4 );

/** The compile's line counter (skill-modular.js countLines). */
export const linesOf = ( text ) => ( text ? String( text ).split( '\n' ).length : 0 );

function readJson( path, fallback ) {
  try {
    return JSON.parse( readFileSync( path, 'utf8' ) );
  } catch {
    return fallback;
  }
}

const sorted = ( it ) => [ ...new Set( it ) ].sort();
const minus = ( a, b ) => sorted( [ ...a ].filter( ( x ) => ! b.has( x ) ) );

/**
 * Walk every always-load surface on the volume.
 *
 * @param {object} paths  getModularPaths() (avaDir, manifestFile, manifestAppendFile, coreFile).
 * @returns {{
 *   meta_always_load: Array<{ path: string, id: string, registered_as: string|null }>,
 *   registrations: Array<{ id: string, source: string, always_load: boolean, reconciliation: object|null }>,
 *   frontmatter: Array<{ id: string, path: string|null, frontmatter_always_load: boolean|null, registered_always_load: boolean, reconciliation: object|null }>,
 *   declared: string[], registered: string[], core: { path: string, present: boolean },
 *   merged: object, fragments_skipped: Array
 * }}
 */
export function walkAlwaysLoadSurfaces( paths ) {
  const manifest = readJson( paths.manifestFile, {} ) || {};
  const append = readJson( paths.manifestAppendFile, null );
  const { fragments, skipped } = loadManifestFragments( paths.avaDir );

  // Surface 2, raw: every registration of every module, in every file, before the merge.
  const registrations = [];
  const pushRegs = ( list, source ) => {
    for ( const m of Array.isArray( list ) ? list : [] ) {
      if ( ! m || ! m.id ) continue;
      registrations.push( { id: String( m.id ), source, path: m.path ? String( m.path ) : null, always_load: !! m.always_load,
        mandatory: m.mandatory === true,
        reconciliation: m.always_load_reconciliation && typeof m.always_load_reconciliation === 'object' ? m.always_load_reconciliation : null } );
    }
  };
  pushRegs( manifest.modules, 'MANIFEST.json' );
  pushRegs( append && append.modules, 'MANIFEST_APPEND.json' );
  for ( const f of fragments ) pushRegs( f.modules, `references/manifest/${ f.file }` );

  // Surface 1: the array, each path tied to the module registered at that path (or its file name).
  const byPath = new Map();
  for ( const r of registrations ) if ( r.path && ! byPath.has( r.path ) ) byPath.set( r.path, r.id );
  const metaAlwaysLoad = ( Array.isArray( manifest.meta_always_load ) ? manifest.meta_always_load : [] ).map( ( p ) => {
    const path = String( p );
    const registeredAs = byPath.get( path ) || null;
    return { path, id: registeredAs || basename( path ).replace( /\.md$/i, '' ), registered_as: registeredAs };
  } );

  // The compile's view: the merged manifest, and layer0Mandatory's rule (any merged entry with a truthy
  // always_load or, from v13.56.0, mandatory: true).
  const merged = loadMergedManifest( paths, ( p, fb ) => readJson( p, fb ), { quiet: true } ).manifest;
  const registered = sorted( ( merged.modules || [] ).filter( ( m ) => m && ( m.always_load || m.mandatory === true ) ).map( ( m ) => String( m.id ) ) );
  // The frontmatter states always_load, so it is compared with the always_load key alone.
  const registeredSet = new Set( ( merged.modules || [] ).filter( ( m ) => m && m.always_load ).map( ( m ) => String( m.id ) ) );

  // Surface 3: the frontmatter of every registered module's file, beside the governing registration.
  const frontmatter = [];
  for ( const id of sorted( ( merged.modules || [] ).filter( ( m ) => m && m.id ).map( ( m ) => String( m.id ) ) ) ) {
    const resolved = resolveModulePath( id, { paths, manifest: merged } );
    const file = resolved.resolved_path_absolute;
    let fm = null;
    if ( file && existsSync( file ) ) {
      const parsed = parseModuleFrontmatter( readFileSync( file, 'utf8' ) );
      fm = typeof parsed.always_load === 'boolean' ? parsed.always_load : null;
    }
    const governing = resolved.entry || null;
    frontmatter.push( { id, path: resolved.resolved_path, frontmatter_always_load: fm, registered_always_load: registeredSet.has( id ),
      reconciliation: governing && governing.always_load_reconciliation && typeof governing.always_load_reconciliation === 'object'
        ? governing.always_load_reconciliation : null } );
  }

  const declared = sorted( [ ...metaAlwaysLoad.map( ( e ) => e.id ), ...registrations.filter( ( r ) => r.always_load || r.mandatory ).map( ( r ) => r.id ) ] );
  return {
    meta_always_load: metaAlwaysLoad, registrations, frontmatter, declared, registered,
    core: { path: paths.coreFile, present: existsSync( paths.coreFile ) }, merged, fragments_skipped: skipped,
  };
}

/**
 * Is a recorded reconciliation complete enough to excuse a frontmatter disagreement?
 * @param {object|null} rec
 * @param {boolean|null} frontmatterValue
 * @param {boolean} registeredValue
 * @returns {boolean}
 */
export function reconciliationRecorded( rec, frontmatterValue, registeredValue ) {
  return !! rec && rec.frontmatter_always_load === frontmatterValue && rec.registered_always_load === registeredValue
    && 'string' === typeof rec.reason && rec.reason.trim().length >= 12
    && 'string' === typeof rec.recorded && /^\d{4}-\d{2}-\d{2}$/.test( rec.recorded );
}

/**
 * A4: reconcile declared, registered and loaded, in both directions. Pure.
 *
 * @param {{ declared: string[], registered: string[], loaded: string[], frontmatter?: Array, meta_always_load?: Array }} o
 * @returns {{ ok: boolean, declared: string[], registered: string[], loaded: string[], problems: string[],
 *   frontmatter_reconciled: string[], frontmatter_unrecorded: string[] }}
 */
export function reconcileAlwaysLoad( { declared, registered, loaded, frontmatter = [], meta_always_load: metaAlwaysLoad = [] } ) {
  const D = new Set( declared ), R = new Set( registered ), L = new Set( loaded );
  const problems = [];
  const report = ( list, what ) => { if ( list.length ) problems.push( `${ what }: ${ list.join( ', ' ) }` ); };
  report( minus( D, R ), 'declared but not registered (the compile will not load these)' );
  report( minus( R, D ), 'registered but not declared' );
  report( minus( R, L ), 'registered but not loaded' );
  report( minus( L, R ), 'loaded but not registered' );
  report( minus( D, L ), 'declared but not loaded' );
  report( minus( L, D ), 'loaded but not declared' );
  if ( metaAlwaysLoad.length ) {
    problems.push( `MANIFEST.json meta_always_load is present and no code reads it (${ metaAlwaysLoad.map( ( e ) => e.path ).join( ', ' ) }); `
      + 'delete it (WORK-ORDER-2026-12-02-03 A2) and register each module it meant to load' );
  }
  const reconciled = [];
  const unrecorded = [];
  for ( const f of frontmatter ) {
    if ( null === f.frontmatter_always_load || f.frontmatter_always_load === f.registered_always_load ) continue;
    if ( reconciliationRecorded( f.reconciliation, f.frontmatter_always_load, f.registered_always_load ) ) reconciled.push( f.id );
    else unrecorded.push( f.id );
  }
  report( unrecorded.sort(), 'frontmatter always_load disagrees with the registration and no reconciliation is recorded on it' );
  return { ok: 0 === problems.length, declared: sorted( D ), registered: sorted( R ), loaded: sorted( L ), problems,
    frontmatter_reconciled: reconciled.sort(), frontmatter_unrecorded: unrecorded.sort() };
}

/**
 * A5: the floor, as the sum over CORE.md and every loaded module's file.
 *
 * @param {object} paths
 * @param {object} merged      The merged manifest (walkAlwaysLoadSurfaces().merged).
 * @param {string[]} loadedIds
 * @returns {{ parts: Array<{ id: string, path: string|null, bytes: number, chars: number, lines: number, tokens_est: number, missing?: boolean }>,
 *   modules: object, with_core: object, method: string }}
 */
export function measureAlwaysLoadFloor( paths, merged, loadedIds ) {
  const measure = ( id, file, rel ) => {
    if ( ! file || ! existsSync( file ) ) return { id, path: rel, bytes: 0, chars: 0, lines: 0, tokens_est: 0, missing: true };
    const buf = readFileSync( file );
    const text = buf.toString( 'utf8' );
    return { id, path: rel, bytes: buf.length, chars: text.length, lines: linesOf( text ), tokens_est: tokensOf( text ) };
  };
  const parts = [ ...new Set( loadedIds ) ].sort().map( ( id ) => {
    const r = resolveModulePath( id, { paths, manifest: merged } );
    return measure( id, r.resolved_path_absolute, r.resolved_path );
  } );
  const core = measure( 'CORE', paths.coreFile, 'CORE.md' );
  const sum = ( list ) => list.reduce( ( a, p ) => ( { count: a.count + 1, bytes: a.bytes + p.bytes, chars: a.chars + p.chars, lines: a.lines + p.lines, tokens_est: a.tokens_est + p.tokens_est } ),
    { count: 0, bytes: 0, chars: 0, lines: 0, tokens_est: 0 } );
  return {
    parts: [ core, ...parts ], modules: sum( parts ), with_core: sum( [ core, ...parts ] ),
    method: 'per file, by the compile\'s resolver: bytes; characters; lines as the compile counts them; tokens ceil(chars / 4) per file, summed',
  };
}

/**
 * The text block the reconcile script prints.
 * @param {ReturnType<typeof reconcileAlwaysLoad>} r
 * @param {ReturnType<typeof measureAlwaysLoadFloor>} floor
 * @returns {string}
 */
export function formatReconciliation( r, floor ) {
  const fmt = ( n ) => String( n ).replace( /\B(?=(\d{3})+(?!\d))/g, ',' );
  const lines = [
    `[always-load] ${ r.ok ? 'RECONCILED' : 'DOES NOT RECONCILE' }`,
    `  declared   (${ r.declared.length }): ${ r.declared.join( ', ' ) || '(none)' }`,
    `  registered (${ r.registered.length }): ${ r.registered.join( ', ' ) || '(none)' }`,
    `  loaded     (${ r.loaded.length }): ${ r.loaded.join( ', ' ) || '(none)' }`,
  ];
  if ( r.frontmatter_reconciled.length ) lines.push( `  frontmatter disagreements recorded in the registration: ${ r.frontmatter_reconciled.join( ', ' ) }` );
  for ( const p of r.problems ) lines.push( `  PROBLEM: ${ p }` );
  if ( floor ) {
    lines.push( `[always-load] floor: ${ floor.modules.count } module(s): ${ fmt( floor.modules.lines ) } lines, ~${ fmt( floor.modules.tokens_est ) } est. tokens, ${ fmt( floor.modules.bytes ) } bytes; `
      + `with CORE.md: ${ floor.with_core.count } file(s), ${ fmt( floor.with_core.lines ) } lines, ~${ fmt( floor.with_core.tokens_est ) } est. tokens, ${ fmt( floor.with_core.bytes ) } bytes (${ floor.method })` );
    const missing = floor.parts.filter( ( p ) => p.missing ).map( ( p ) => p.id );
    if ( missing.length ) lines.push( `  PROBLEM: loaded but no file to measure: ${ missing.join( ', ' ) }` );
  }
  return lines.join( '\n' );
}

/** The probe query: no keyword, phrase or subject can contain it, so no specialist is selected. */
export const NO_SPECIALIST_QUERY = '.';

/**
 * Run the whole check: walk, a real compile for the loaded set, reconcile, measure.
 *
 * @param {object} o
 * @param {object} o.paths
 * @param {(args: object) => Promise<object>} o.compile  The skill_compile handler (handleSkillCompile).
 * @returns {Promise<{ ok: boolean, reconciliation: object, floor: object, surfaces: object, text: string }>}
 */
export async function runAlwaysLoadCheck( { paths, compile } ) {
  const surfaces = walkAlwaysLoadSurfaces( paths );
  const res = await compile( { query: NO_SPECIALIST_QUERY, session_id: 'always-load-reconcile', module_access_level: 'full' } );
  const body = JSON.parse( res.content[ 0 ].text );
  if ( res.isError || ! Array.isArray( body.modules_loaded ) ) throw new Error( `the probe compile failed: ${ body.error || 'no modules_loaded' }` );
  // What was assembled is what counts: the occupancy's module parts, plus the self-check, which
  // the compile appends when its file exists and does not measure. v13.67.0 (WO-2026-12-14-05
  // Amendment 1): modules_loaded names only assembled modules; what the compile selected and
  // could not assemble is reported in selected_without_file, and is read from there below.
  const reported = body.modules_loaded.map( String );
  const parts = new Set( ( ( body.occupancy && body.occupancy.modules ) || [] ).filter( ( m ) => m && 'module' === m.role ).map( ( m ) => String( m.id ) ) );
  const selfCheck = resolveModulePath( 'meta-self-check', { paths, manifest: surfaces.merged } ).resolved_path_absolute;
  const loaded = reported.filter( ( id ) => parts.has( id ) || ( 'meta-self-check' === id && !! selfCheck && existsSync( selfCheck ) ) );
  const reconciliation = reconcileAlwaysLoad( { declared: surfaces.declared, registered: surfaces.registered, loaded,
    frontmatter: surfaces.frontmatter, meta_always_load: surfaces.meta_always_load } );
  const notAssembled = [ ...new Set( [ ...reported.filter( ( id ) => ! loaded.includes( id ) ),
    ...( Array.isArray( body.selected_without_file ) ? body.selected_without_file.map( ( x ) => String( x && x.id ) ) : [] ) ] ) ];
  if ( notAssembled.length ) {
    reconciliation.ok = false;
    reconciliation.problems.push( `selected by the compile but not assembled (no file at the resolved path): ${ notAssembled.sort().join( ', ' ) }` );
  }
  const floor = measureAlwaysLoadFloor( paths, surfaces.merged, loaded );
  if ( floor.parts.some( ( p ) => p.missing ) ) reconciliation.ok = false;
  if ( ! surfaces.core.present ) { reconciliation.ok = false; reconciliation.problems.push( `CORE.md is missing at ${ surfaces.core.path }` ); }
  const { merged: _merged, ...surfacesOut } = surfaces;
  void _merged;
  return { ok: reconciliation.ok, reconciliation, floor, surfaces: surfacesOut, text: formatReconciliation( reconciliation, floor ) };
}

export default { walkAlwaysLoadSurfaces, reconcileAlwaysLoad, reconciliationRecorded, measureAlwaysLoadFloor, formatReconciliation, runAlwaysLoadCheck,
  NO_SPECIALIST_QUERY, tokensOf, linesOf };
