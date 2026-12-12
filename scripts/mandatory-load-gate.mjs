#!/usr/bin/env node
/**
 * scripts/mandatory-load-gate.mjs   (claude-connector v13.55.0, WORK-ORDER-2026-12-12-05 R4)
 *
 * The standing gate for any change to always_load or co_load. It compiles the
 * same queries over two throwaway volumes that differ only in the manifest
 * file under test (MANIFEST_APPEND.json, or a fragment placed the same way),
 * through the real skill_compile handler (src/tools/skill-modular.js,
 * unmodified), and judges every registration carrying `mandatory: true`:
 *
 *   FAIL  a mandatory module that loaded for a query before the change and
 *         does not load for that query after it (an eviction). The 1.4 edit of
 *         MANIFEST_APPEND.json did exactly this to meta-tenax-tool-priority.
 *   note  a mandatory module that loads in neither compile. The compile path
 *         does not read the entry-level `mandatory` key (layer0Mandatory in
 *         skill-modular.js admits always_load, mandatory_for_triggers and
 *         DISPATCH_RULES layer0 only), so such a module loads only when its
 *         triggers select it. That is reported, never hidden, and is not an
 *         eviction.
 *
 * The delivery record of the change names every mandatory module and its
 * result per query (R4). Run:
 *
 *   node scripts/mandatory-load-gate.mjs --before old.json --after new.json \
 *     [--manifest MANIFEST.json] [--dispatch DISPATCH_RULES.json] \
 *     [--queries queries.json] [--json out.json]
 *
 * queries.json: [ "query text", ... ]; the default set is DEFAULT_QUERIES.
 * Exit 0 when no mandatory module is evicted, 1 when any is, 2 on bad input.
 */

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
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

/**
 * Compile each query over a throwaway volume built from the given manifests.
 * Every registered module is present as a stub file, so selection, adjacency
 * and the line budget (from line_count_estimate) decide what loads.
 *
 * @param {object} o
 * @param {Function} o.compile        handleSkillCompile.
 * @param {object} o.append           The MANIFEST_APPEND.json object.
 * @param {object} [o.manifest]       The MANIFEST.json object (default: no modules).
 * @param {object} [o.dispatch]       The DISPATCH_RULES.json object (default: no rules).
 * @param {string[]} o.queries
 * @returns {Promise<Array<{query:string, loaded:string[]}>>}
 */
export async function compileQueries( { compile, append, manifest = null, dispatch = null, queries } ) {
  const root = mkdtempSync( join( tmpdir(), 'mandatory-gate-' ) );
  const prev = process.env.SKILL_FILE_PATH;
  try {
    const ava = join( root, 'skill', 'ava' );
    const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
    const man = manifest || { budget: {}, modules: [] };
    write( 'CORE.md', '# Core\nCareful and direct.\n' );
    write( 'PERSONALITY.md', '# Personality\n' );
    write( 'MANIFEST.json', JSON.stringify( man ) );
    write( 'MANIFEST_APPEND.json', JSON.stringify( append ) );
    write( 'DISPATCH_RULES.json', JSON.stringify( dispatch || { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } } ) );
    for ( const m of [ ...( man.modules || [] ), ...( append.modules || [] ) ] ) {
      if ( m && m.path ) write( m.path, `# ${ m.id }\nstub for the mandatory-load gate.\n` );
    }
    process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
    const out = [];
    for ( const query of queries ) {
      const res = await compile( { query, module_access_level: 'full' } );
      const body = JSON.parse( res.content[ 0 ].text );
      out.push( { query, loaded: body.modules_loaded || [] } );
    }
    return out;
  } finally {
    if ( prev === undefined ) delete process.env.SKILL_FILE_PATH; else process.env.SKILL_FILE_PATH = prev;
    rmSync( root, { recursive: true, force: true } );
  }
}

/**
 * Judge two sets of compiles. Pure.
 *
 * @param {string[]} mandatoryIds  Every registration carrying mandatory: true (after the change).
 * @param {Array<{query:string, loaded:string[]}>} before
 * @param {Array<{query:string, loaded:string[]}>} after
 * @returns {{ pass:boolean, evicted:Array<{id:string, query:string}>, per_module:object, never_loaded:string[] }}
 */
export function judgeMandatoryLoad( mandatoryIds, before, after ) {
  const evicted = [];
  const perModule = {};
  for ( const id of mandatoryIds ) {
    perModule[ id ] = before.map( ( b, i ) => ( {
      query: b.query, before: b.loaded.includes( id ), after: !! after[ i ] && after[ i ].loaded.includes( id ),
    } ) );
    for ( const r of perModule[ id ] ) if ( r.before && ! r.after ) evicted.push( { id, query: r.query } );
  }
  const neverLoaded = mandatoryIds.filter( ( id ) => perModule[ id ].every( ( r ) => ! r.before && ! r.after ) );
  return { pass: evicted.length === 0, evicted, per_module: perModule, never_loaded: neverLoaded };
}

/** The ids of every registration carrying mandatory: true in the given manifests. */
export function mandatoryIdsOf( ...manifests ) {
  const ids = [];
  for ( const m of manifests ) for ( const e of ( m && m.modules ) || [] ) if ( e && e.mandatory === true && ! ids.includes( e.id ) ) ids.push( e.id );
  return ids;
}

/**
 * The gate: compile before and after, judge, report.
 * @returns {Promise<object>} The report; report.pass is the verdict.
 */
export async function runMandatoryLoadGate( { compile, before, after, manifest = null, dispatch = null, queries = DEFAULT_QUERIES } ) {
  const b = await compileQueries( { compile, append: before, manifest, dispatch, queries } );
  const a = await compileQueries( { compile, append: after, manifest, dispatch, queries } );
  const ids = mandatoryIdsOf( manifest, after );
  const verdict = judgeMandatoryLoad( ids, b, a );
  return {
    gate: 'mandatory-load (WORK-ORDER-2026-12-12-05 R4)',
    queries,
    mandatory_modules: ids,
    ...verdict,
    note: verdict.never_loaded.length
      ? `${ verdict.never_loaded.length } mandatory module(s) loaded for none of these queries, before or after: ${ verdict.never_loaded.join( ', ' ) }. `
        + 'The compile path does not read the entry-level mandatory key, so these load only when their triggers select them. Not an eviction.'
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
  if ( ! beforePath || ! afterPath || ! existsSync( beforePath ) || ! existsSync( afterPath ) ) {
    console.error( 'usage: node scripts/mandatory-load-gate.mjs --before old.json --after new.json [--manifest M] [--dispatch D] [--queries Q] [--json out.json]' );
    return 2;
  }
  process.env.SELF_MODEL_ENABLED = process.env.SELF_MODEL_ENABLED || 'false';
  process.env.WP_SKILL_URL = '';
  const SM = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'skill-modular.js' ) ).href );
  const report = await runMandatoryLoadGate( {
    compile: SM.handleSkillCompile,
    before: read( beforePath ),
    after: read( afterPath ),
    manifest: arg( '--manifest' ) ? read( arg( '--manifest' ) ) : null,
    dispatch: arg( '--dispatch' ) ? read( arg( '--dispatch' ) ) : null,
    queries: arg( '--queries' ) ? read( arg( '--queries' ) ) : DEFAULT_QUERIES,
  } );
  const text = JSON.stringify( report, null, 1 );
  if ( arg( '--json' ) ) writeFileSync( resolve( arg( '--json' ) ), `${ text }\n` );
  console.log( text );
  console.log( report.pass
    ? `\nPASS: no module carrying mandatory: true was evicted (${ report.mandatory_modules.length } checked over ${ report.queries.length } queries).`
    : `\nFAIL: evicted: ${ report.evicted.map( ( e ) => `${ e.id } on "${ e.query }"` ).join( '; ' ) }` );
  return report.pass ? 0 : 1;
}

if ( process.argv[ 1 ] && fileURLToPath( import.meta.url ) === resolve( process.argv[ 1 ] ) ) {
  main( process.argv.slice( 2 ) ).then( ( code ) => { process.exitCode = code; } );
}
