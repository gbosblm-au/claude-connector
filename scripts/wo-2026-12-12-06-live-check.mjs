#!/usr/bin/env node
/**
 * scripts/wo-2026-12-12-06-live-check.mjs   (claude-connector v13.56.0, WORK-ORDER-2026-12-12-06)
 *
 * The reads the order needs from the live volume, in one run, changing
 * nothing on it (every compile runs on a temporary copy):
 *
 *   R1, C1, C2   every key under MANIFEST.json `budget`, with its value, and
 *                for each key where this connector's source reads it (file and
 *                line), or that the search found nothing.
 *   R2, C3       the specialist pool as a number, with its arithmetic and each
 *                input named; an input absent from the file is said to be
 *                absent and the code default that then applies is named.
 *   R15, C16     how many registrations carry mandatory: true, per source
 *                (MANIFEST.json, MANIFEST_APPEND.json, each fragment), and
 *                how each path is read by the compile.
 *   R12, C12     the guaranteed set measured from the files under both rules,
 *                always_load alone (13.55.0) and always_load or mandatory: true
 *                (13.56.0): modules, bytes, CORE bytes, estimated tokens, the
 *                byte and module deltas, and the overage against the token
 *                ceiling (40,000 unless SKILL_ALWAYS_LOAD_TOKEN_CEILING says
 *                otherwise). Bytes are the files', never line_count_estimate.
 *   R10, C5, C10 the mandatory-load gate in volume mode: before = the
 *                volume's MANIFEST_APPEND.json, after = --after.
 *   R11, C13     the gate again with --after carrying mandatory: false on one
 *                id (default meta-tenax-tool-priority): whether it goes red on
 *                this budget is reported as found, red or not.
 *
 *   node scripts/wo-2026-12-12-06-live-check.mjs --after MANIFEST_APPEND-1.5.json \
 *     [--volume /data/skill/ava] [--control-id meta-tenax-tool-priority] [--json out.json]
 *
 * --volume defaults to the connector's own ava directory (getModularPaths(),
 * from SKILL_FILE_PATH). Exit 0 when the report was produced (whatever it
 * found), 2 on bad input.
 */

import { readFileSync, readdirSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );

function readJson( p, fallback ) { try { return JSON.parse( readFileSync( p, 'utf8' ) ); } catch { return fallback; } }

/**
 * Every .js / .mjs file under src/, tests excluded: the connector's runtime.
 * scripts/ (verifiers, this check, the gate) is not live code and is left out,
 * or every key would be "read" by the scripts that look for it.
 */
function sourceFiles( dir = ROOT ) {
  const out = [];
  const walk = ( d ) => {
    for ( const name of readdirSync( d ) ) {
      if ( name === 'node_modules' || name === 'tests' || name.startsWith( '.' ) ) continue;
      const full = join( d, name );
      const st = statSync( full );
      if ( st.isDirectory() ) walk( full );
      else if ( /\.(m?js)$/.test( name ) && ! /\.test\.m?js$/.test( name ) ) out.push( full );
    }
  };
  if ( existsSync( join( dir, 'src' ) ) ) walk( join( dir, 'src' ) );
  return out.sort();
}

/**
 * R1: where each key is read. A match in a comment-only line is reported as
 * such, so a key that only a comment names is not counted as read.
 */
export function whereKeysAreRead( keys, files = sourceFiles() ) {
  const result = {};
  for ( const key of keys ) {
    const hits = [];
    for ( const f of files ) {
      const lines = readFileSync( f, 'utf8' ).split( '\n' );
      lines.forEach( ( l, i ) => {
        if ( ! l.includes( key ) ) return;
        const t = l.trim();
        const comment = t.startsWith( '//' ) || t.startsWith( '*' ) || t.startsWith( '/*' );
        hits.push( { file: relative( ROOT, f ), line: i + 1, comment_only: comment, text: t.slice( 0, 160 ) } );
      } );
    }
    const code = hits.filter( ( h ) => ! h.comment_only );
    result[ key ] = { read_by_code: code.length > 0, code_hits: code, comment_hits: hits.filter( ( h ) => h.comment_only ).length,
      finding: code.length ? `read at ${ code.map( ( h ) => `${ h.file }:${ h.line }` ).join( ', ' ) }` : 'the search found no code that reads it (comments only, or nothing)' };
  }
  return result;
}

/**
 * v13.57.0 (WORK-ORDER-2026-12-13-01 R10, D8): the line in MANIFEST.json at
 * which each named key of the top-level `budget` object is set, or null when
 * the key is not set there. Found by walking the text from the `"budget"` key
 * to the brace that closes its object, so a same-named key elsewhere in the
 * file is not taken for it. Strings are skipped while counting braces.
 *
 * @param {string} raw MANIFEST.json as text.
 * @param {string[]} keys
 * @returns {object} key -> { file, line } | null
 */
export function budgetKeyLines( raw, keys ) {
  const out = Object.fromEntries( keys.map( ( k ) => [ k, null ] ) );
  let parsed;
  try { parsed = JSON.parse( raw ); } catch { return out; }
  if ( ! parsed || typeof parsed.budget !== 'object' || parsed.budget === null ) return out;
  // The top-level "budget" key: depth 1 when it is read.
  let depth = 0;
  let i = 0;
  let start = -1;
  const lineAt = ( pos ) => raw.slice( 0, pos ).split( '\n' ).length;
  const readString = ( pos ) => { let j = pos + 1; while ( j < raw.length && raw[ j ] !== '"' ) j += raw[ j ] === '\\' ? 2 : 1; return j; };
  for ( ; i < raw.length; i++ ) {
    const c = raw[ i ];
    if ( c === '"' ) {
      const end = readString( i );
      const name = raw.slice( i + 1, end );
      if ( depth === 1 && name === 'budget' && /^\s*:/.test( raw.slice( end + 1 ) ) ) { start = end + 1; break; }
      i = end;
    } else if ( c === '{' || c === '[' ) depth += 1;
    else if ( c === '}' || c === ']' ) depth -= 1;
  }
  if ( start < 0 ) return out;
  // Walk the budget object, recording its own keys at its depth.
  i = raw.indexOf( '{', start );
  if ( i < 0 ) return out;
  depth = 0;
  for ( ; i < raw.length; i++ ) {
    const c = raw[ i ];
    if ( c === '"' ) {
      const end = readString( i );
      const name = raw.slice( i + 1, end );
      if ( depth === 1 && Object.prototype.hasOwnProperty.call( out, name ) && /^\s*:/.test( raw.slice( end + 1 ) ) && out[ name ] === null ) out[ name ] = { file: 'MANIFEST.json', line: lineAt( i ) };
      i = end;
    } else if ( c === '{' || c === '[' ) depth += 1;
    else if ( c === '}' || c === ']' ) { depth -= 1; if ( depth === 0 ) break; }
  }
  return out;
}

/**
 * The compile's paths object re-rooted at avaDir: every path getModularPaths()
 * puts under its own ava directory is moved under avaDir, the rest kept.
 */
export function pathsFor( base, avaDir ) {
  const to = avaDir.endsWith( '/' ) ? avaDir : `${ avaDir }/`;
  const from = base.avaDir;
  const out = {};
  for ( const [ k, v ] of Object.entries( base ) ) out[ k ] = typeof v === 'string' && v.startsWith( from ) ? to + v.slice( from.length ) : v;
  out.avaDir = to;
  return out;
}

/**
 * R2: the ceiling the specialists are held to, inputs named, absent inputs said
 * to be absent. v13.59.0 (WORK-ORDER-2026-12-13-03 R11): the token ceiling is the
 * only ceiling (skill-occupancy.js compileTokenCap); the specialists' allowance
 * is it less CORE, PERSONALITY and the self-check, which each compile measures
 * and reports (token_ceiling). Line keys in the budget are named as not read.
 */
export function specialistPool( budget, compileTokenCap ) {
  const b = budget && typeof budget === 'object' ? budget : {};
  const cap = compileTokenCap( { budget: b } );
  const inFile = Object.prototype.hasOwnProperty.call( b, 'max_compiled_tokens' ) && Number( b.max_compiled_tokens ) > 0;
  const lineKeys = [ 'max_compiled_lines', 'core_reserve_lines', 'frame_lane_lines', 'specialist_budget_lines', 'demotion_order' ];
  return {
    ceiling_tokens: cap.cap,
    arithmetic: `${ cap.cap } (max_compiled_tokens, ${ cap.source }) less CORE, PERSONALITY and the self-check, charged as ${ cap.basis }; measured per compile`,
    inputs: [ { key: 'max_compiled_tokens', in_file: Object.prototype.hasOwnProperty.call( b, 'max_compiled_tokens' ), value_in_file: b.max_compiled_tokens ?? null, value_used: cap.cap } ],
    computed_by: 'src/tools/skill-occupancy.js compileTokenCap (700,000 when absent or not a positive number)',
    absent_inputs: inFile ? [] : [ 'max_compiled_tokens' ],
    depends_on_defaults: inFile ? [] : [ 'max_compiled_tokens' ],
    statement: inFile ? 'Computed from the value present in the file.' : 'NOT from the file: max_compiled_tokens absent, so the code default applied.',
    line_keys_not_read: lineKeys.filter( ( k ) => Object.prototype.hasOwnProperty.call( b, k ) ),
    keys_in_budget_not_used_by_this_computation: Object.keys( b ).filter( ( k ) => k !== 'max_compiled_tokens' ),
  };
}

/** R15: mandatory: true per source, before the merge. */
export function mandatoryBySource( avaDir, loadManifestFragments ) {
  const count = ( list ) => {
    const mods = Array.isArray( list ) ? list : [];
    const m = mods.filter( ( e ) => e && e.mandatory === true );
    return { registrations: mods.length, mandatory_true: m.length, ids: m.map( ( e ) => e.id ), also_always_load: m.filter( ( e ) => e.always_load ).map( ( e ) => e.id ) };
  };
  const out = {
    'MANIFEST.json': count( ( readJson( join( avaDir, 'MANIFEST.json' ), {} ) || {} ).modules ),
    'MANIFEST_APPEND.json': count( ( readJson( join( avaDir, 'MANIFEST_APPEND.json' ), {} ) || {} ).modules ),
  };
  const { fragments } = loadManifestFragments( avaDir );
  for ( const f of fragments ) out[ `references/manifest/${ f.file }` ] = count( f.modules );
  return {
    by_source: out,
    how_each_path_is_read: 'All three sources are merged by loadMergedManifest (src/tools/manifest-fragments.js) before the compile sees them, and layer0Mandatory reads the merged entries; no path reads the key differently. Before 13.56.0 no path read it at all.',
  };
}

/** R12: the guaranteed set measured from the files, under a rule. */
export function measureGuaranteed( avaDir, merged, resolveModulePath, paths, rule ) {
  const items = [];
  const unmeasured = [];
  for ( const m of merged.modules || [] ) {
    if ( ! m || ! m.id ) continue;
    if ( ! ( m.always_load || ( rule === 'always_load_or_mandatory' && m.mandatory === true ) ) ) continue;
    const r = resolveModulePath( m.id, { paths, manifest: merged } );
    if ( ! r.resolved_path_absolute || ! existsSync( r.resolved_path_absolute ) ) { unmeasured.push( m.id ); continue; }
    // v13.57.0 (WORK-ORDER-2026-12-13-01 R7): lines measured from the file
    // (split on newline, as the compile's countLines), never line_count_estimate.
    const text = readFileSync( r.resolved_path_absolute, 'utf8' );
    items.push( { id: m.id, basis: m.always_load && m.mandatory === true ? 'always_load+mandatory' : ( m.always_load ? 'always_load' : 'mandatory' ),
      bytes: statSync( r.resolved_path_absolute ).size, lines: text ? text.split( '\n' ).length : 0 } );
  }
  const corePath = join( avaDir, 'CORE.md' );
  const core = existsSync( corePath ) ? statSync( corePath ).size : 0;
  const moduleBytes = items.reduce( ( s, x ) => s + x.bytes, 0 );
  const raw = parseInt( process.env.SKILL_ALWAYS_LOAD_TOKEN_CEILING || '40000', 10 );
  const ceiling = Number.isFinite( raw ) && raw > 0 ? raw : 40000;
  const tokens = Math.ceil( ( moduleBytes + core ) / 4 );
  const moduleLines = items.reduce( ( s, x ) => s + x.lines, 0 );
  const n = ( b ) => items.filter( ( x ) => x.basis === b ).length;
  // R7: the figure and its population in one sentence.
  const summary = `Under the ${ rule === 'always_load' ? 'always_load-only rule (13.55.0)' : 'always_load or mandatory: true rule (13.56.0 onward)' }, `
    + `the guaranteed set on this volume is ${ items.length } module(s) that resolve to a file (${ n( 'always_load' ) } always_load only, `
    + `${ n( 'mandatory' ) } mandatory: true only, ${ n( 'always_load+mandatory' ) } carrying both; ${ unmeasured.length } registered but unresolved), `
    + `merged from MANIFEST.json, MANIFEST_APPEND.json and every fragment, measured from the files at ${ moduleLines } lines and ${ moduleBytes } bytes, `
    + `about ${ Math.ceil( moduleBytes / 4 ) } estimated tokens; with CORE.md (${ core } bytes), ${ moduleBytes + core } bytes and about ${ tokens } estimated tokens.`;
  return {
    rule, modules: items.length, module_bytes: moduleBytes, module_lines: moduleLines, summary, core_bytes: core, aggregate_bytes: moduleBytes + core,
    estimated_tokens: tokens, token_ceiling: ceiling, overage_estimated_tokens: Math.max( 0, tokens - ceiling ),
    estimator: 'ceil(bytes / 4), as C-E', items, unmeasured,
  };
}

async function main( argv ) {
  const arg = ( k ) => { const i = argv.indexOf( k ); return i === -1 ? null : argv[ i + 1 ]; };
  const afterPath = arg( '--after' );
  if ( ! afterPath || ! existsSync( afterPath ) ) {
    console.error( 'usage: node scripts/wo-2026-12-12-06-live-check.mjs --after MANIFEST_APPEND.json [--volume AVA_DIR] [--control-id ID] [--json out.json]' );
    return 2;
  }
  process.env.SELF_MODEL_ENABLED = process.env.SELF_MODEL_ENABLED || 'false';
  process.env.WP_SKILL_URL = '';
  const SM = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'skill-modular.js' ) ).href );
  const MF = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'manifest-fragments.js' ) ).href );
  const FILES = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'module-files.js' ) ).href );
  const G = await import( pathToFileURL( join( ROOT, 'scripts', 'mandatory-load-gate.mjs' ) ).href );
  const OCC = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'skill-occupancy.js' ) ).href );

  const avaDir = resolve( arg( '--volume' ) || SM.getModularPaths().avaDir );
  if ( ! existsSync( join( avaDir, 'MANIFEST.json' ) ) ) { console.error( `${ avaDir } has no MANIFEST.json` ); return 2; }
  const manifest = readJson( join( avaDir, 'MANIFEST.json' ), {} ) || {};
  const budget = manifest.budget && typeof manifest.budget === 'object' ? manifest.budget : null;
  const before = readJson( join( avaDir, 'MANIFEST_APPEND.json' ), { modules: [] } );
  const after = JSON.parse( readFileSync( resolve( afterPath ), 'utf8' ) );
  const controlId = arg( '--control-id' ) || 'meta-tenax-tool-priority';

  const named = [ 'max_compiled_lines', 'max_compiled_tokens', 'core_reserve_lines', 'specialist_budget_lines', 'demotion_order', 'frame_lane_lines' ];
  const keys = [ ...new Set( [ ...Object.keys( budget || {} ), ...named ] ) ];

  const paths = pathsFor( SM.getModularPaths(), avaDir );
  const merged = MF.loadMergedManifest( paths, ( p, fb ) => readJson( p, fb ), { quiet: true } ).manifest;

  const r1 = { budget_present: !! budget, values: budget || {}, defined_at: budgetKeyLines( readFileSync( join( avaDir, 'MANIFEST.json' ), 'utf8' ), named ), search_scope: 'src/ of this connector, tests excluded (its runtime code); the gateway is not searched', keys_named_by_the_order_absent: named.filter( ( k ) => ! budget || ! Object.prototype.hasOwnProperty.call( budget, k ) ), read_by: whereKeysAreRead( keys ) };
  const r2 = specialistPool( budget, OCC.compileTokenCap );
  const r15 = mandatoryBySource( avaDir, MF.loadManifestFragments );
  const r12 = {
    before_rule_13_55: measureGuaranteed( avaDir, merged, FILES.resolveModulePath, paths, 'always_load' ),
    after_rule_13_56: measureGuaranteed( avaDir, merged, FILES.resolveModulePath, paths, 'always_load_or_mandatory' ),
  };
  r12.delta = {
    modules: r12.after_rule_13_56.modules - r12.before_rule_13_55.modules,
    bytes: r12.after_rule_13_56.aggregate_bytes - r12.before_rule_13_55.aggregate_bytes,
    estimated_tokens: r12.after_rule_13_56.estimated_tokens - r12.before_rule_13_55.estimated_tokens,
    note: 'Both measured on the volume\'s current manifests, so the delta is the rule change alone. The manifest change (--after) moves the router entry, whose bytes are the same file either way.',
  };
  const gateArgs = { compile: SM.handleSkillCompile, compileTokenCap: OCC.compileTokenCap, volume: avaDir };
  const r10 = await G.runMandatoryLoadGate( { ...gateArgs, before, after } );
  const controlAfter = { ...after, modules: ( after.modules || [] ).map( ( m ) => ( m && m.id === controlId ? { ...m, mandatory: false } : m ) ) };
  const controlTouched = ( after.modules || [] ).some( ( m ) => m && m.id === controlId );
  const r11 = controlTouched
    ? await G.runMandatoryLoadGate( { ...gateArgs, before, after: controlAfter } )
    : { skipped: `${ controlId } is not registered in --after, so mandatory: false cannot be set on it there` };

  const report = {
    order: 'WORK-ORDER-2026-12-12-06', connector_version: readJson( join( ROOT, 'package.json' ), {} ).version, volume: avaDir,
    r1_budget: r1, r2_specialist_pool: r2, r15_mandatory_by_source: r15, r12_guaranteed_set: r12,
    r10_gate: r10,
    r11_negative_control: controlTouched ? { control_id: controlId, pass: r11.pass, evicted: r11.evicted, budget: r11.budget.resolved,
      reading: r11.pass ? `No eviction of ${ controlId } on this budget even unprotected: the live allowance is large enough for it on these queries.` : `Red: ${ controlId } unprotected is evicted on this budget.` } : r11,
  };
  const text = JSON.stringify( report, null, 1 );
  if ( arg( '--json' ) ) writeFileSync( resolve( arg( '--json' ) ), `${ text }\n` );
  console.log( text );
  console.log( `\nR2: token ceiling ${ r2.arithmetic }. ${ r2.statement }${ r2.line_keys_not_read.length ? ` Present and not read: ${ r2.line_keys_not_read.join( ', ' ) }.` : '' }` );
  console.log( `R15: mandatory: true in MANIFEST.json ${ r15.by_source[ 'MANIFEST.json' ].mandatory_true }, MANIFEST_APPEND.json ${ r15.by_source[ 'MANIFEST_APPEND.json' ].mandatory_true }.` );
  console.log( `R12: ${ r12.before_rule_13_55.modules } -> ${ r12.after_rule_13_56.modules } modules, ${ r12.before_rule_13_55.aggregate_bytes } -> ${ r12.after_rule_13_56.aggregate_bytes } bytes, ~${ r12.after_rule_13_56.estimated_tokens } est. tokens against ${ r12.after_rule_13_56.token_ceiling } (overage ${ r12.after_rule_13_56.overage_estimated_tokens }).` );
  console.log( `R10: gate ${ r10.pass ? 'PASS' : 'FAIL' } on the volume budget (${ r10.budget.resolved.max_compiled_tokens } tokens); evicted: ${ r10.evicted.length ? r10.evicted.map( ( e ) => `${ e.id } on "${ e.query }"` ).join( '; ' ) : 'none' }; guarantee_unmet: ${ r10.guarantee_unmet.length ? r10.guarantee_unmet.map( ( g ) => g.id ).join( ', ' ) : 'none' }.` );
  if ( controlTouched ) console.log( `R11: control ${ report.r11_negative_control.reading }` );
  return 0;
}

if ( process.argv[ 1 ] && fileURLToPath( import.meta.url ) === resolve( process.argv[ 1 ] ) ) {
  main( process.argv.slice( 2 ) ).then( ( code ) => { process.exitCode = code; } );
}
