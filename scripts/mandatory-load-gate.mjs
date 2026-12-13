#!/usr/bin/env node
/**
 * scripts/mandatory-load-gate.mjs   (claude-connector v13.59.0; first shipped in 13.55.0, WORK-ORDER-2026-12-12-05 R4)
 *
 * The standing gate for any change to always_load, mandatory or co_load. It
 * compiles the same queries over two volumes that differ only in
 * MANIFEST_APPEND.json, through the real skill_compile handler
 * (src/tools/skill-modular.js, unmodified), and judges every protected
 * registration: one carrying `always_load` or `mandatory: true`.
 *
 *   FAIL  a protected module that loaded for a query before the change and
 *         does not load for that query after it (an eviction).
 *   note  guarantee_unmet: from v13.56.0 layer0Mandatory admits both keys on
 *         every compile, so a protected module not loaded on some query after
 *         the change is named there. It is reported, and (Prohibition 9 of
 *         WORK-ORDER-2026-12-12-06) it does not change the exit code.
 *
 * v13.56.0 (WORK-ORDER-2026-12-12-06 R3, R10): every report says which budget
 * the verdict was computed on, by value. v13.59.0 (WORK-ORDER-2026-12-13-03
 * R11): the budget is the token ceiling, the only ceiling the compile
 * enforces (skill-occupancy.js compileTokenCap); line keys present in the
 * budget are listed as present and not read.
 *   stub, no --manifest   MANIFEST.json is { budget: {}, modules: [] }, so the
 *                         code default applies (700,000 tokens). The report
 *                         carries budget.describes_production: false and a
 *                         label saying the verdict does not describe production.
 *   stub, --manifest M    M's budget object, every key and value as read.
 *   --volume DIR          A copy of the real ava directory DIR (its
 *                         MANIFEST.json, DISPATCH_RULES.json, fragments and
 *                         module files), with MANIFEST_APPEND.json replaced by
 *                         --before and --after in turn. Its budget is the
 *                         volume's, by value. This is the production run.
 *
 *   node scripts/mandatory-load-gate.mjs --before old.json --after new.json \
 *     [--volume /data/skill/ava | --manifest MANIFEST.json [--dispatch DISPATCH_RULES.json]] \
 *     [--queries queries.json] [--json out.json]
 *
 * queries.json: [ "query text", ... ]; the default set is DEFAULT_QUERIES.
 * Exit 0 when no protected module is evicted, 1 when any is, 2 on bad input.
 *
 * WHAT A STUB RUN CANNOT SEE (v13.58.0, WORK-ORDER-2026-12-13-02 R5). The
 * budget charges each module's measured file (from v13.59.0 its characters,
 * as tokens), so stub mode writes every stub module with as many lines as its
 * entry states (stubBody). That keeps the budget exercised, and it also means
 * that in a stub fixture the file's size follows line_count_estimate by
 * construction.
 * A stub run therefore cannot detect divergence between a module's
 * line_count_estimate and its real file: there is none to find in the
 * fixture. That divergence is observable only in --volume mode, against the
 * real files. A passing stub run is not evidence about estimate-versus-measure
 * divergence and must not be reported as such; every stub report carries
 * estimate_divergence_observable: false to say so.
 *
 * WHOSE FIGURE (v13.58.0, WORK-ORDER-2026-12-13-02 R6). A stub volume holds
 * only the MANIFEST_APPEND.json under test (and the --manifest modules, if
 * given), so the protected set each stub compile reports is that subset, not
 * the live guaranteed set; MANIFEST.json's own always-load modules are absent.
 * Every report carries figures_scope naming which it is. The live guaranteed
 * set is measured only by --volume, or by skill_consistency_audit C-E and
 * scripts/wo-2026-12-12-06-live-check.mjs on the volume. The "about 1,027
 * lines" of the 13.56.0 report was this stub subset; the whole set measured
 * from the files was 3,853 lines across 26 modules (WORK-ORDER-2026-12-13-02
 * R6, quoting the order).
 */

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, cpSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );

/** Queries spanning the territories the always-load set has to coexist with. */
export const DEFAULT_QUERIES = Object.freeze( [
  'fix the failing python import in my build script',
  'search the web for the latest railway pricing and save the result to a file',
  'good morning, how are you today',
  'I disagree with you about how this should be handled',
  'create a word document proposal for the new client',
] );

export const DEFAULT_BUDGET_LABEL = 'DEFAULT BUDGET: no MANIFEST.json budget was supplied, so the code defaults applied. This verdict does not describe production.';

/**
 * The budget a run compiles against, reported by value (R3).
 * @param {'stub_default'|'manifest'|'volume'} source
 * @param {object|null} budgetObj  The MANIFEST.json budget object as read, or null.
 * @param {Function} compileTokenCap  skill-occupancy.js compileTokenCap.
 * @param {string|null} origin  The file the budget came from.
 */
export function describeBudget( source, budgetObj, compileTokenCap, origin = null ) {
  const values = budgetObj && typeof budgetObj === 'object' ? { ...budgetObj } : {};
  const cap = compileTokenCap( { budget: values } );
  const absent = [ 'max_compiled_tokens' ].filter( ( k ) => ! values[ k ] );
  const notRead = [ 'max_compiled_lines', 'core_reserve_lines', 'frame_lane_lines', 'specialist_budget_lines', 'demotion_order' ].filter( ( k ) => k in values );
  const production = source === 'volume';
  return {
    source,
    origin,
    values,
    keys: Object.keys( values ).sort(),
    resolved: { max_compiled_tokens: cap.cap, source: cap.source, basis: cap.basis },
    line_keys_not_read: notRead,
    defaults_applied_for: absent,
    describes_production: production,
    label: source === 'stub_default'
      ? DEFAULT_BUDGET_LABEL
      : production
        ? `The volume's own MANIFEST.json budget, read by value${ absent.length ? `; ${ absent.join( ' and ' ) } absent there, so the code default applied` : '' }.`
        : `MANIFEST.json budget from ${ origin }, read by value${ absent.length ? `; ${ absent.join( ' and ' ) } absent, so the code default applied` : '' }. Stub module files: this describes production only if that file is production's and the volume has no fragments.`,
  };
}

/**
 * A stub module file sized to the entry's stated line count.
 *
 * v13.57.0 (WORK-ORDER-2026-12-13-01 R5): the budget charges the measured
 * line count of the file, so a fixed three-line stub would make every module
 * cost three lines and stub mode would test no budget at all. The stub is
 * written with as many lines as the entry states (line_count, else
 * line_count_estimate; countLines counts the final newline as a line), so the
 * measured figure equals the stated one and stub mode keeps simulating the
 * sizes its manifest describes. Never fewer than three lines.
 *
 * @param {object} m A manifest entry.
 * @returns {string}
 */
export function stubBody( m ) {
  const stated = Number( m.line_count || m.line_count_estimate ) || 0;
  const n = Math.max( 3, Math.floor( stated ) );
  const lines = [ `# ${ m.id }`, 'stub for the mandatory-load gate.' ];
  while ( lines.length < n - 1 ) lines.push( `stub line ${ lines.length + 1 }.` );
  return lines.join( '\n' ) + '\n';
}

/**
 * Compile each query over a throwaway volume.
 *
 * Stub mode: MANIFEST.json (supplied or empty), DISPATCH_RULES.json (supplied
 * or empty), the MANIFEST_APPEND.json under test, and every registered module
 * present as a stub file. Volume mode: a copy of the real ava directory with
 * MANIFEST_APPEND.json replaced.
 *
 * @param {object} o
 * @param {Function} o.compile        handleSkillCompile.
 * @param {object} o.append           The MANIFEST_APPEND.json object.
 * @param {object} [o.manifest]       Stub mode: the MANIFEST.json object (default: no modules, empty budget).
 * @param {object} [o.dispatch]       Stub mode: the DISPATCH_RULES.json object (default: no rules).
 * @param {string} [o.volume]         Volume mode: the real ava directory to copy.
 * @param {string[]} o.queries
 * @returns {Promise<Array<{query:string, loaded:string[]}>>}
 */
export async function compileQueries( { compile, append, manifest = null, dispatch = null, volume = null, queries } ) {
  const root = mkdtempSync( join( tmpdir(), 'mandatory-gate-' ) );
  const prev = process.env.SKILL_FILE_PATH;
  const prevMode = process.env.TS_CLIENT_MODE;
  try {
    const ava = join( root, 'skill', 'ava' );
    const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
    if ( volume ) {
      cpSync( volume, ava, { recursive: true } );
      write( 'MANIFEST_APPEND.json', JSON.stringify( append ) );
    } else {
      const man = manifest || { budget: {}, modules: [] };
      write( 'CORE.md', '# Core\nCareful and direct.\n' );
      write( 'PERSONALITY.md', '# Personality\n' );
      write( 'MANIFEST.json', JSON.stringify( man ) );
      write( 'MANIFEST_APPEND.json', JSON.stringify( append ) );
      write( 'DISPATCH_RULES.json', JSON.stringify( dispatch || { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } } ) );
      for ( const m of [ ...( man.modules || [] ), ...( append.modules || [] ) ] ) {
        if ( m && m.path ) write( m.path, stubBody( m ) );
      }
    }
    process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
    process.env.TS_CLIENT_MODE = 'owner';
    const out = [];
    for ( const query of queries ) {
      const res = await compile( { query, module_access_level: 'full' } );
      const body = JSON.parse( res.content[ 0 ].text );
      if ( res.isError ) throw new Error( `compile failed for "${ query }": ${ body.error || 'unknown error' }` );
      out.push( { query, loaded: body.modules_loaded || [], protected_set: body.protected_set || null } );
    }
    return out;
  } finally {
    if ( prev === undefined ) delete process.env.SKILL_FILE_PATH; else process.env.SKILL_FILE_PATH = prev;
    if ( prevMode === undefined ) delete process.env.TS_CLIENT_MODE; else process.env.TS_CLIENT_MODE = prevMode;
    rmSync( root, { recursive: true, force: true } );
  }
}

/**
 * Judge two sets of compiles. Pure.
 *
 * @param {string[]} protectedIds  Every registration carrying always_load or mandatory: true, before or after the change.
 * @param {Array<{query:string, loaded:string[]}>} before
 * @param {Array<{query:string, loaded:string[]}>} after
 * @returns {{ pass:boolean, evicted:Array<{id:string, query:string}>, per_module:object, never_loaded:string[], guarantee_unmet:Array<{id:string, queries:string[]}> }}
 */
export function judgeMandatoryLoad( protectedIds, before, after ) {
  const evicted = [];
  const perModule = {};
  for ( const id of protectedIds ) {
    perModule[ id ] = before.map( ( b, i ) => ( {
      query: b.query, before: b.loaded.includes( id ), after: !! after[ i ] && after[ i ].loaded.includes( id ),
    } ) );
    for ( const r of perModule[ id ] ) if ( r.before && ! r.after ) evicted.push( { id, query: r.query } );
  }
  const neverLoaded = protectedIds.filter( ( id ) => perModule[ id ].every( ( r ) => ! r.before && ! r.after ) );
  const guaranteeUnmet = protectedIds
    .map( ( id ) => ( { id, queries: perModule[ id ].filter( ( r ) => ! r.after ).map( ( r ) => r.query ) } ) )
    .filter( ( g ) => g.queries.length );
  return { pass: evicted.length === 0, evicted, per_module: perModule, never_loaded: neverLoaded, guarantee_unmet: guaranteeUnmet };
}

/** The ids of every registration carrying mandatory: true in the given manifests. */
export function mandatoryIdsOf( ...manifests ) {
  const ids = [];
  for ( const m of manifests ) for ( const e of ( m && m.modules ) || [] ) if ( e && e.mandatory === true && ! ids.includes( e.id ) ) ids.push( e.id );
  return ids;
}

/**
 * Every protected registration (always_load or mandatory: true), with the key
 * that protects it, in the order first registered across the manifests.
 * @returns {Array<{id:string, basis:string}>}
 */
export function protectedIdsOf( ...manifests ) {
  const seen = new Map();
  for ( const m of manifests ) {
    for ( const e of ( m && m.modules ) || [] ) {
      if ( ! e || ! e.id || seen.has( e.id ) ) continue;
      const al = !! e.always_load;
      const md = e.mandatory === true;
      if ( al || md ) seen.set( e.id, al && md ? 'always_load+mandatory' : ( al ? 'always_load' : 'mandatory' ) );
    }
  }
  return [ ...seen ].map( ( [ id, basis ] ) => ( { id, basis } ) );
}

function readJsonOr( path, fallback ) {
  try { return JSON.parse( readFileSync( path, 'utf8' ) ); } catch { return fallback; }
}

/**
 * The gate: compile before and after, judge, report.
 * @returns {Promise<object>} The report; report.pass is the verdict.
 */
export async function runMandatoryLoadGate( { compile, compileTokenCap, before, after, manifest = null, dispatch = null, volume = null, queries = DEFAULT_QUERIES, manifestOrigin = null } ) {
  let budget;
  let baseManifest = manifest;
  if ( volume ) {
    baseManifest = readJsonOr( join( volume, 'MANIFEST.json' ), { modules: [] } );
    budget = describeBudget( 'volume', baseManifest.budget || null, compileTokenCap, join( volume, 'MANIFEST.json' ) );
  } else if ( manifest ) {
    budget = describeBudget( 'manifest', manifest.budget || null, compileTokenCap, manifestOrigin || 'the supplied MANIFEST.json' );
  } else {
    budget = describeBudget( 'stub_default', null, compileTokenCap );
  }
  const b = await compileQueries( { compile, append: before, manifest, dispatch, volume, queries } );
  const a = await compileQueries( { compile, append: after, manifest, dispatch, volume, queries } );
  // Protected on either side: a module protected before and not after is the
  // regression the gate exists to catch (R11's negative control is that case).
  const pb = new Map( protectedIdsOf( baseManifest, before ).map( ( p ) => [ p.id, p.basis ] ) );
  const pa = new Map( protectedIdsOf( baseManifest, after ).map( ( p ) => [ p.id, p.basis ] ) );
  const protectedList = [ ...new Set( [ ...pb.keys(), ...pa.keys() ] ) ]
    .map( ( id ) => ( { id, basis_before: pb.get( id ) || 'none', basis_after: pa.get( id ) || 'none' } ) );
  const ids = protectedList.map( ( p ) => p.id );
  const verdict = judgeMandatoryLoad( ids, b, a );
  return {
    gate: 'mandatory-load (WORK-ORDER-2026-12-12-05 R4; budget labelled per WORK-ORDER-2026-12-12-06 R3)',
    budget,
    verdict_describes_production: budget.describes_production,
    // v13.58.0 (WORK-ORDER-2026-12-13-02 R5, R6): what this run can and cannot speak to.
    estimate_divergence_observable: Boolean( volume ),
    figures_scope: volume
      ? `the volume at ${ volume }: MANIFEST.json, every fragment and the module files as they are, with MANIFEST_APPEND.json replaced by --before and --after`
      : `a stub volume: only the MANIFEST_APPEND.json under test${ manifest ? ' and the supplied MANIFEST.json' : '' }, with stub module files written to the lengths their entries state. `
        + 'Its protected-set figures are that subset, not the live guaranteed set, and a pass says nothing about line_count_estimate against the real files (only --volume can).',
    queries,
    protected_modules: protectedList,
    mandatory_modules: [ ...new Set( [ ...mandatoryIdsOf( baseManifest, before ), ...mandatoryIdsOf( baseManifest, after ) ] ) ],
    protection_removed: protectedList.filter( ( p ) => p.basis_before !== 'none' && p.basis_after === 'none' ).map( ( p ) => p.id ),
    ...verdict,
    note: verdict.never_loaded.length
      ? `${ verdict.never_loaded.length } protected module(s) loaded for none of these queries, before or after: ${ verdict.never_loaded.join( ', ' ) }.`
      : null,
    before: b,
    after: a,
  };
}

async function main( argv ) {
  const arg = ( k ) => { const i = argv.indexOf( k ); return i === -1 ? null : argv[ i + 1 ]; };
  const read = ( p ) => JSON.parse( readFileSync( resolve( p ), 'utf8' ) );
  const beforePath = arg( '--before' );
  const afterPath = arg( '--after' );
  const volume = arg( '--volume' );
  const usage = 'usage: node scripts/mandatory-load-gate.mjs --before old.json --after new.json [--volume AVA_DIR | --manifest M [--dispatch D]] [--queries Q] [--json out.json]';
  if ( ! beforePath || ! afterPath || ! existsSync( beforePath ) || ! existsSync( afterPath ) ) { console.error( usage ); return 2; }
  if ( volume && ( ! existsSync( volume ) || ! statSync( volume ).isDirectory() || ! existsSync( join( volume, 'MANIFEST.json' ) ) ) ) {
    console.error( `--volume ${ volume } is not an ava directory with a MANIFEST.json\n${ usage }` );
    return 2;
  }
  if ( volume && ( arg( '--manifest' ) || arg( '--dispatch' ) ) ) { console.error( `--volume takes the volume's own MANIFEST.json and DISPATCH_RULES.json\n${ usage }` ); return 2; }
  process.env.SELF_MODEL_ENABLED = process.env.SELF_MODEL_ENABLED || 'false';
  process.env.WP_SKILL_URL = '';
  const SM = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'skill-modular.js' ) ).href );
  const OCC = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'skill-occupancy.js' ) ).href );
  const report = await runMandatoryLoadGate( {
    compile: SM.handleSkillCompile,
    compileTokenCap: OCC.compileTokenCap,
    before: read( beforePath ),
    after: read( afterPath ),
    volume: volume ? resolve( volume ) : null,
    manifest: arg( '--manifest' ) ? read( arg( '--manifest' ) ) : null,
    manifestOrigin: arg( '--manifest' ) ? resolve( arg( '--manifest' ) ) : null,
    dispatch: arg( '--dispatch' ) ? read( arg( '--dispatch' ) ) : null,
    queries: arg( '--queries' ) ? read( arg( '--queries' ) ) : DEFAULT_QUERIES,
  } );
  const text = JSON.stringify( report, null, 1 );
  if ( arg( '--json' ) ) writeFileSync( resolve( arg( '--json' ) ), `${ text }\n` );
  console.log( text );
  const r = report.budget.resolved;
  console.log( `\nBUDGET: ${ report.budget.source } (max_compiled_tokens ${ r.max_compiled_tokens } from ${ r.source }, charged as ${ r.basis }${ report.budget.line_keys_not_read.length ? `; present and not read: ${ report.budget.line_keys_not_read.join( ', ' ) }` : '' }).`
    + ( report.budget.describes_production ? '' : ` ${ report.budget.label }` ) );
  console.log( report.pass
    ? `PASS: no protected module was evicted (${ report.protected_modules.length } checked over ${ report.queries.length } queries).`
    : `FAIL: evicted: ${ report.evicted.map( ( e ) => `${ e.id } on "${ e.query }"` ).join( '; ' ) }` );
  if ( report.guarantee_unmet.length ) console.log( `guarantee_unmet: ${ report.guarantee_unmet.map( ( g ) => `${ g.id } (${ g.queries.length } quer${ g.queries.length === 1 ? 'y' : 'ies' })` ).join( '; ' ) }` );
  return report.pass ? 0 : 1;
}

if ( process.argv[ 1 ] && fileURLToPath( import.meta.url ) === resolve( process.argv[ 1 ] ) ) {
  main( process.argv.slice( 2 ) ).then( ( code ) => { process.exitCode = code; } );
}
