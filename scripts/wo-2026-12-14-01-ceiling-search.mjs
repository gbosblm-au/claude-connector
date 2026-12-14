#!/usr/bin/env node
/**
 * scripts/wo-2026-12-14-01-ceiling-search.mjs   (claude-connector v13.60.0, WORK-ORDER-2026-12-14-01 Part L;
 *                                               CHANGED 13.62.0, WORK-ORDER-2026-12-14-02 Part B.1)
 *
 * Brian, 2026-12-14: "REMOVE THE CEILING." The 40,000-token always-load figure
 * was a reporting figure no compile read. 13.60.0 removes it from the
 * connector's own code (skill_consistency_audit C-E, always_load_aggregate,
 * the live-check script). This script does the parts that live on the volume,
 * which the connector package does not carry:
 *
 *   R10, C11   a DERIVED search, not a hand-written list, for every place the
 *              figure or an always-load ceiling still asserts itself:
 *                - every text file under the volume (CORE.md, PERSONALITY.md,
 *                  MANIFEST*.json, DISPATCH_RULES.json, every fragment and
 *                  every module file), the .ledger directory excepted;
 *                - this connector's own src/ and scripts/;
 *                - the audit's output (skill_consistency_audit C-E and
 *                  always_load_aggregate, run against the volume) and the
 *                  compile's output (skill_compile on a temporary copy).
 *              Every hit is reported with its file, line, text and the pattern
 *              that found it, and is marked named (one of the two places the
 *              order named) or finding (one it did not name). The full result
 *              set is reported whether or not it matches the two named.
 *   C13        the loaded set on a like-for-like query, compiled on a temporary
 *              copy with SKILL_ALWAYS_LOAD_TOKEN_CEILING unset and set to 1. The
 *              diff in ids must be empty; if it is not, something reads the
 *              figure that the search did not find (F6), and it is reported.
 *   R12        meta-dispatch-immutability's telemetry sentence. DRY RUN BY
 *              DEFAULT: the paragraph is printed as it is and as it would be,
 *              so Brian sees the replacement before it lands, as the order
 *              requires. --apply-r12 writes it: backup, atomic write, re-read,
 *              verify, restore the backup if the check fails, and one module
 *              ledger entry. Only the quoted sentence is replaced, and only if
 *              it occurs exactly once in the module (whitespace-normalised).
 *
 * The live volume is never written except by --apply-r12, and then only the
 * one module file (plus its backup and the ledger line). Every compile runs on
 * a temporary copy.
 *
 *   node scripts/wo-2026-12-14-01-ceiling-search.mjs [--volume /data/skill/ava]
 *     [--query "..."]... [--json out.json] [--skip-compile]
 *     [--apply-r12 --ruling "<Brian's ruling naming meta-dispatch-immutability>"]
 *
 * v13.62.0 (WORK-ORDER-2026-12-14-02 B-R1 to B-R4, P3, P8):
 *   - The replacement is the corrected sentence (B-R2), which repeats none of
 *     the paragraph's own sentences. The 13.60.0 replacement opened with the
 *     paragraph's first sentence and closed with its last.
 *   - The substitution is in place: the quoted sentence is cut and the
 *     replacement put where it stood (B-R1; it was in place in 13.60.0 too,
 *     and a test pins it).
 *   - --apply-r12 is refused unless every check passes before anything is
 *     written (B-R4, P8): duplicates_after_replacement is empty, and the
 *     original paragraph's first and last sentences each occur exactly once
 *     in the result (B-R3). Exit 8 names which failed.
 *   - --apply-r12 also needs --ruling with Brian's ruling, which must name
 *     meta-dispatch-immutability (P3, B-R7); exit 7 without it. The ruling is
 *     quoted in the report and the ledger line.
 *   - After writing, the paragraph is read back from the file, quoted in the
 *     report (read_back_paragraph) and the B-R3 check is repeated on it; a
 *     failure restores the backup (exit 6).
 *
 * --volume defaults to the connector's own ava directory (getModularPaths(),
 * from SKILL_FILE_PATH).
 *
 * Exit codes: 0 the report was produced (dry run, or R12 applied and verified);
 * 2 bad input; 3 meta-dispatch-immutability is not registered or its file
 * cannot be read (only with --apply-r12); 4 the R12 sentence is not in the
 * module exactly once (only with --apply-r12); 5 C13's diff is not empty;
 * 6 the R12 write did not verify and the original was restored; 7 --apply-r12
 * without a --ruling naming meta-dispatch-immutability; 8 --apply-r12 refused
 * because a pre-write check failed (duplicates, or B-R3).
 */

import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, copyFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, resolve, relative, basename, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );

export const ORDER = 'WORK-ORDER-2026-12-14-01';
export const R12_MODULE_ID = 'meta-dispatch-immutability';

/** R12: the sentence as quoted in the order, from Ava's read of the module. */
export const R12_SENTENCE = 'We are at 61 modules against a 40,000-token budget with no published headroom figure, and that number should exist.';

/**
 * R12: the replacement (WORK-ORDER-2026-12-14-02 B-R2), verbatim from the order.
 * CHANGED 13.62.0: the 13.60.0 replacement began "Measurement is wanted" and
 * ended "The report is read-only.", the paragraph's own first and last
 * sentences, so even an in-place substitution duplicated both.
 */
export const R12_REPLACEMENT = 'The aggregate the loaded set costs is now reported beside those: it is a measurement, not a score against a ceiling. '
  + 'The 40,000-token always-load figure was a policy number that no code read, and it was removed on 2026-12-14 because a threshold '
  + 'nothing enforces produces a verdict that is always a failure and never a decision.';

/** P3, B-R7: the module a --ruling must name before --apply-r12 touches it. */
export const R12_RULING_MUST_NAME = 'meta-dispatch-immutability';

/**
 * The patterns the search derives its hits from. Each is a spelling of the
 * figure or a way a ceiling on the always-load set can be asserted; none is a
 * list of known places. A digit run is matched only whole, so 400000,
 * 1,240,000 and 86400000 are not hits.
 */
export const CEILING_PATTERNS = Object.freeze( [
  Object.freeze( { name: 'figure_40000', re: /(?<![\d.,])40[,_ \u202f]?000(?![\d,])/ } ),
  Object.freeze( { name: 'figure_40k', re: /(?<![\w.])40\s?k\b/i } ),
  Object.freeze( { name: 'env_variable', re: /SKILL_ALWAYS_LOAD_TOKEN_CEILING/ } ),
  Object.freeze( { name: 'headroom', re: /\bheadroom\b/i } ),
  Object.freeze( { name: 'always_load_limit', re: /always[- _]?load[^\n]{0,80}?\b(ceiling|budget|cap|limit)\b|\b(ceiling|budget|cap|limit)\b[^\n]{0,80}?always[- _]?load/i } ),
] );

export const TEXT_EXT = new Set( [ '.md', '.json', '.txt', '.yaml', '.yml', '.jsonl', '.csv', '' ] );
export const CODE_EXT = new Set( [ '.js', '.mjs', '.cjs' ] );
const MAX_BYTES = 5 * 1024 * 1024;

function readJson( p, fallback ) { try { return JSON.parse( readFileSync( p, 'utf8' ) ); } catch { return fallback; } }
const sha256 = ( buf ) => createHash( 'sha256' ).update( buf ).digest( 'hex' );

/**
 * Every pattern hit in one text, by line. Pure.
 *
 * @param {string} text
 * @param {Array<{ name: string, re: RegExp }>} [patterns]  CEILING_PATTERNS by default
 *        (v13.62.0: a parameter, so WORK-ORDER-2026-12-14-02's searches reuse it).
 * @returns {Array<{ line: number, pattern: string, match: string, text: string }>}
 */
export function hitsIn( text, patterns = CEILING_PATTERNS ) {
  const out = [];
  const lines = String( text ).split( /\r?\n/ );
  for ( let i = 0; i < lines.length; i++ ) {
    for ( const { name, re } of patterns ) {
      const m = re.exec( lines[ i ] );
      if ( m ) out.push( { line: i + 1, pattern: name, match: m[ 0 ], text: lines[ i ].trim().slice( 0, 400 ) } );
    }
  }
  return out;
}

/** Walk a tree, skipping node_modules, .git and the module ledger. Exported from v13.62.0. */
export function walk( dir, acc, { exts } ) {
  let names;
  try { names = readdirSync( dir ); } catch { return acc; }
  for ( const name of names ) {
    if ( name === 'node_modules' || name === '.git' || name === '.ledger' ) continue;
    const p = join( dir, name );
    let st;
    try { st = statSync( p ); } catch { continue; }
    if ( st.isDirectory() ) walk( p, acc, { exts } );
    else if ( exts.has( extname( name ).toLowerCase() ) || /\.bak-/.test( name ) ) acc.push( { path: p, size: st.size } );
  }
  return acc;
}

/** Where on the volume a file sits, for the report. Pure. */
export function volumeCategory( rel ) {
  const r = rel.replace( /\\/g, '/' );
  if ( /\.bak-|\.tmp-/.test( r ) ) return 'backup';
  if ( r === 'CORE.md' ) return 'core';
  if ( r === 'PERSONALITY.md' ) return 'personality';
  if ( /^MANIFEST(_APPEND)?\.json$/.test( r ) ) return 'manifest';
  if ( r === 'DISPATCH_RULES.json' ) return 'dispatch_rules';
  if ( r.startsWith( 'references/manifest/' ) ) return 'fragment';
  if ( r.startsWith( 'modules/' ) ) return 'module';
  return 'other';
}

/**
 * What a connector file is, for the report: runtime code, a test, a mutation
 * verifier, this search itself (whose patterns and R12 texts match
 * themselves), or another script. Pure.
 */
export function connectorCategory( rel ) {
  const r = rel.replace( /\\/g, '/' );
  if ( r === 'scripts/wo-2026-12-14-01-ceiling-search.mjs' ) return 'search_tool';
  if ( /\.test\.m?js$/.test( r ) || r.startsWith( 'src/tests/' ) ) return 'test';
  if ( /^scripts\/verify-.*-mutations\.mjs$/.test( r ) || r === 'scripts/mutation-verifier.mjs' ) return 'verifier';
  if ( r.startsWith( 'scripts/' ) ) return 'script';
  return 'runtime';
}

/**
 * Whether a hit is one of the two places the order named (R10): the audit's
 * C-E headroom and always_load_aggregate, and meta-dispatch-immutability's
 * telemetry prose. Everything else is a finding. Pure.
 */
export function namedOrFinding( { scope, file, moduleId = null } ) {
  if ( scope === 'connector' && /src\/tools\/module-consistency\.js$/.test( file ) ) return 'named';
  if ( scope === 'audit_output' ) return 'named';
  if ( scope === 'volume' && moduleId === R12_MODULE_ID ) return 'named';
  return 'finding';
}

/** Escape a string for a RegExp, with every whitespace run matching any whitespace run. Pure. */
export function sentencePattern( sentence ) {
  const parts = sentence.trim().split( /\s+/ ).map( ( w ) => w.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' ) );
  return new RegExp( parts.join( '\\s+' ), 'g' );
}

/** The sentences of a paragraph, split after . ! or ? followed by whitespace. Pure. */
export function sentencesOf( paragraph ) {
  return String( paragraph || '' ).trim().split( /(?<=[.!?])\s+/ ).map( ( s ) => s.trim() ).filter( Boolean );
}

/** How many times `sentence` occurs in `text`, whitespace-normalised. Pure. */
export function occurrences( text, sentence ) {
  return [ ...String( text ).matchAll( sentencePattern( sentence ) ) ].length;
}

/**
 * B-R3: the original paragraph's first and last sentences each occur exactly
 * once in `afterParagraph`. An end that IS the replaced sentence is not
 * expected to survive and is reported as not applicable. Pure.
 *
 * @returns {{ pass: boolean, first: object, last: object }}
 */
export function endsOnce( beforeParagraph, afterParagraph ) {
  const s = sentencesOf( beforeParagraph );
  const replaced = ( x ) => occurrences( x, R12_SENTENCE ) > 0;
  const check = ( text ) => ( text === undefined ? { text: null, applies: false, count: null, ok: true }
    : replaced( text ) ? { text, applies: false, count: null, ok: true, why: 'this end is the replaced sentence' }
      : ( () => { const count = occurrences( afterParagraph, text ); return { text, applies: true, count, ok: count === 1 }; } )() );
  const first = check( s[ 0 ] );
  const last = s.length > 1 ? check( s[ s.length - 1 ] ) : { text: null, applies: false, count: null, ok: true, why: 'the paragraph has one sentence' };
  return { pass: first.ok && last.ok, first, last };
}

/**
 * R12: the planned replacement in one module body, substituted in place, with
 * every pre-write check (B-R1, B-R3, B-R4). Pure.
 *
 * @param {string} text  The module file as read.
 * @returns {{ found: number, next: string|null, before_paragraph: string|null, after_paragraph: string|null, duplicates: string[], ends: object|null, safe: boolean, refusals: string[] }}
 */
export function planR12( text ) {
  const re = sentencePattern( R12_SENTENCE );
  const matches = [ ...text.matchAll( re ) ];
  if ( matches.length !== 1 ) return { found: matches.length, next: null, before_paragraph: null, after_paragraph: null, duplicates: [], ends: null, safe: false, refusals: [ `the sentence occurs ${ matches.length } time(s); exactly 1 is required` ] };
  const m = matches[ 0 ];
  const eol = text.includes( '\r\n' ) ? '\r\n' : '\n';
  const next = text.slice( 0, m.index ) + R12_REPLACEMENT + text.slice( m.index + m[ 0 ].length );
  const para = ( t, at ) => {
    const startBreak = t.lastIndexOf( `${ eol }${ eol }`, at );
    const endBreak = t.indexOf( `${ eol }${ eol }`, at );
    return t.slice( startBreak === -1 ? 0 : startBreak + eol.length * 2, endBreak === -1 ? t.length : endBreak );
  };
  const beforeParagraph = para( text, m.index );
  const afterParagraph = para( next, m.index );
  // A sentence of the replacement that the paragraph already held would now
  // appear twice: named so Brian can see it before --apply-r12.
  const norm = ( s ) => s.replace( /\s+/g, ' ' ).trim().toLowerCase();
  const already = norm( beforeParagraph.replace( m[ 0 ], '' ) );
  const duplicates = R12_REPLACEMENT.split( /(?<=[.;:])\s+/ ).map( ( s ) => s.trim() ).filter( ( s ) => s.length > 12 && already.includes( norm( s ) ) );
  // B-R1: in place. The quoted sentence is gone from the result, the
  // replacement occurs once, and nothing else changed.
  const inPlace = occurrences( next, R12_SENTENCE ) === 0 && occurrences( next, R12_REPLACEMENT ) === 1
    && next.slice( 0, m.index ) === text.slice( 0, m.index ) && next.slice( m.index + R12_REPLACEMENT.length ) === text.slice( m.index + m[ 0 ].length );
  const ends = endsOnce( beforeParagraph, afterParagraph );
  const refusals = [
    ...( duplicates.length ? [ `duplicates_after_replacement is not empty: ${ duplicates.join( ' | ' ) }` ] : [] ),
    ...( inPlace ? [] : [ 'the substitution is not in place' ] ),
    ...( ends.first.ok ? [] : [ `the original first sentence would occur ${ ends.first.count } time(s), not once` ] ),
    ...( ends.last.ok ? [] : [ `the original last sentence would occur ${ ends.last.count } time(s), not once` ] ),
  ];
  return { found: 1, next, before_paragraph: beforeParagraph, after_paragraph: afterParagraph, duplicates, ends, safe: refusals.length === 0, refusals };
}

/** Compile each query on a temporary copy of the volume; returns loaded ids and the full output text. */
async function compileOnCopy( { compile, avaDir, queries, env = {} } ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-121401-' ) );
  const saved = {};
  const keys = [ 'SKILL_FILE_PATH', 'TS_CLIENT_MODE', ...Object.keys( env ) ];
  for ( const k of keys ) saved[ k ] = process.env[ k ];
  try {
    const ava = join( root, 'skill', 'ava' );
    cpSync( avaDir, ava, { recursive: true, filter: ( src ) => ! src.includes( `${ join( avaDir, '.ledger' ) }` ) } );
    process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
    process.env.TS_CLIENT_MODE = 'owner';
    for ( const [ k, v ] of Object.entries( env ) ) { if ( v === undefined ) delete process.env[ k ]; else process.env[ k ] = v; }
    const out = [];
    for ( const query of queries ) {
      const res = await compile( { query, module_access_level: 'full' } );
      const text = res.content[ 0 ].text;
      const body = JSON.parse( text );
      if ( res.isError ) throw new Error( `compile failed for "${ query }": ${ body.error || 'unknown error' }` );
      out.push( { query, loaded: body.modules_loaded || [], output: text } );
    }
    return out;
  } finally {
    for ( const k of keys ) { if ( saved[ k ] === undefined ) delete process.env[ k ]; else process.env[ k ] = saved[ k ]; }
    rmSync( root, { recursive: true, force: true } );
  }
}

/** C13: the loaded sets of two runs, compared per query. Pure. */
export function loadedDiff( a, b ) {
  const diffs = [];
  for ( let i = 0; i < a.length; i++ ) {
    const x = new Set( a[ i ].loaded );
    const y = new Set( ( b[ i ] || { loaded: [] } ).loaded );
    const onlyA = [ ...x ].filter( ( id ) => ! y.has( id ) );
    const onlyB = [ ...y ].filter( ( id ) => ! x.has( id ) );
    if ( onlyA.length || onlyB.length ) diffs.push( { query: a[ i ].query, only_without_figure: onlyA, only_with_figure: onlyB } );
  }
  return { empty: diffs.length === 0, diffs };
}

export const DEFAULT_QUERIES = Object.freeze( [
  'Can you read the file and summarise the always-load set for me?',
  'Draft an email to Sam about the reading list',
  'good morning',
] );

/**
 * The whole run. Exported so the test drives it on a temporary volume.
 *
 * @returns {Promise<{ code: number, report: object }>}
 */
export async function runCeilingSearch( { avaDir, queries = DEFAULT_QUERIES, skipCompile = false, applyR12 = false, ruling = null, now = new Date() } ) {
  process.env.SELF_MODEL_ENABLED = process.env.SELF_MODEL_ENABLED || 'false';
  const SM = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'skill-modular.js' ) ).href );
  const MF = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'manifest-fragments.js' ) ).href );
  const FILES = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'module-files.js' ) ).href );
  const LC = await import( pathToFileURL( join( ROOT, 'scripts', 'wo-2026-12-12-06-live-check.mjs' ) ).href );

  const paths = LC.pathsFor( SM.getModularPaths(), avaDir );
  const merged = MF.loadMergedManifest( paths, ( p, fb ) => readJson( p, fb ), { quiet: true } ).manifest;
  // Which module id a volume file is, for the named/finding mark.
  const idByPath = new Map();
  for ( const m of merged.modules || [] ) {
    if ( ! m || ! m.id ) continue;
    const r = FILES.resolveModulePath( m.id, { paths, manifest: merged } );
    if ( r.resolved_path_absolute ) idByPath.set( resolve( r.resolved_path_absolute ), m.id );
  }

  const report = {
    order: ORDER, connector_version: readJson( join( ROOT, 'package.json' ), {} ).version, volume: avaDir, ran_at: now.toISOString(),
    patterns: CEILING_PATTERNS.map( ( p ) => ( { name: p.name, regex: String( p.re ) } ) ),
    scope: {
      volume: 'every .md, .json, .txt, .yaml, .yml, .jsonl, .csv and extension-less file under the volume, and every backup, the .ledger directory excepted',
      connector: 'every .js, .mjs and .cjs file under this connector\'s src/ and scripts/ (tests included, marked)',
      audit_output: 'skill_consistency_audit C-E and always_load_aggregate, run against the volume',
      compile_output: skipCompile ? 'not run (--skip-compile)' : 'skill_compile on a temporary copy of the volume, for each query',
    },
    hits: [], skipped: [],
  };

  // The volume.
  for ( const f of walk( avaDir, [], { exts: TEXT_EXT } ) ) {
    const rel = relative( avaDir, f.path );
    if ( f.size > MAX_BYTES ) { report.skipped.push( { scope: 'volume', file: rel, why: `larger than ${ MAX_BYTES } bytes` } ); continue; }
    let text;
    try { text = readFileSync( f.path, 'utf8' ); } catch ( err ) { report.skipped.push( { scope: 'volume', file: rel, why: err.message } ); continue; }
    const moduleId = idByPath.get( resolve( f.path ) ) || null;
    for ( const h of hitsIn( text ) ) {
      report.hits.push( { scope: 'volume', file: rel, category: volumeCategory( rel ), module_id: moduleId, ...h, mark: namedOrFinding( { scope: 'volume', file: rel, moduleId } ),
        ...( h.text.includes( 'removed on 2026-12-14' ) ? { note: 'the R12 replacement itself: records the figure as removed, not as a constraint' } : {} ) } );
    }
  }

  // The connector's own source.
  for ( const dir of [ 'src', 'scripts' ] ) {
    for ( const f of walk( join( ROOT, dir ), [], { exts: CODE_EXT } ) ) {
      const rel = relative( ROOT, f.path ).replace( /\\/g, '/' );
      const text = readFileSync( f.path, 'utf8' );
      for ( const h of hitsIn( text ) ) {
        const inComment = /^\s*(\/\/|\*|\/\*)/.test( h.text );
        report.hits.push( { scope: 'connector', file: rel, category: connectorCategory( rel ), in_comment: inComment, ...h,
          mark: namedOrFinding( { scope: 'connector', file: rel } ) } );
      }
    }
  }

  // The audit's output, against the volume.
  {
    const MC = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'module-consistency.js' ) ).href );
    try {
      const audit = MC.runConsistencyAudit( { checks: [ 'C-E' ] }, paths );
      const text = JSON.stringify( { c_e: audit.advisory && audit.advisory[ 'C-E' ], always_load_aggregate: audit.always_load_aggregate }, null, 1 );
      for ( const h of hitsIn( text ) ) report.hits.push( { scope: 'audit_output', file: 'skill_consistency_audit (C-E, always_load_aggregate)', ...h, mark: 'named' } );
      report.audit_c_e = audit.always_load_aggregate || null;
    } catch ( err ) {
      report.skipped.push( { scope: 'audit_output', file: 'skill_consistency_audit', why: err.message } );
    }
  }

  // The compile's output, and C13.
  let code = 0;
  if ( ! skipCompile ) {
    const without = await compileOnCopy( { compile: SM.handleSkillCompile, avaDir, queries, env: { SKILL_ALWAYS_LOAD_TOKEN_CEILING: undefined } } );
    const withFigure = await compileOnCopy( { compile: SM.handleSkillCompile, avaDir, queries, env: { SKILL_ALWAYS_LOAD_TOKEN_CEILING: '1' } } );
    for ( const r of without ) {
      // The compiled text is the volume's own files, searched above; the
      // compile's own fields are what this scope adds.
      const parsed = JSON.parse( r.output );
      delete parsed.content;
      for ( const h of hitsIn( JSON.stringify( parsed, null, 1 ) ) ) report.hits.push( { scope: 'compile_output', file: `skill_compile "${ r.query }" (fields, compiled text excluded)`, ...h, mark: 'finding' } );
    }
    const d = loadedDiff( without, withFigure );
    report.c13 = {
      rule: 'the loaded set per query is identical with SKILL_ALWAYS_LOAD_TOKEN_CEILING unset and set to 1; if not, something reads the figure (F6)',
      queries, ...d,
      loaded: without.map( ( r ) => ( { query: r.query, loaded: r.loaded } ) ),
    };
    if ( ! d.empty ) code = 5;
  } else {
    report.c13 = { ran: false, why: '--skip-compile was given' };
  }

  report.summary = {
    hits: report.hits.length,
    connector_by_category: Object.fromEntries( [ 'runtime', 'script', 'test', 'verifier', 'search_tool' ].map( ( c ) => [ c, report.hits.filter( ( h ) => h.scope === 'connector' && h.category === c ).length ] ) ),
    named: report.hits.filter( ( h ) => h.mark === 'named' ).length,
    findings: report.hits.filter( ( h ) => h.mark === 'finding' ).length,
    by_scope: Object.fromEntries( [ 'volume', 'connector', 'audit_output', 'compile_output' ].map( ( s ) => [ s, report.hits.filter( ( h ) => h.scope === s ).length ] ) ),
    volume_files_with_hits: [ ...new Set( report.hits.filter( ( h ) => h.scope === 'volume' ).map( ( h ) => h.file ) ) ],
  };

  // R12.
  const entry = ( merged.modules || [] ).filter( ( m ) => m && m.id === R12_MODULE_ID ).pop() || null;
  const resolved = entry ? FILES.resolveModulePath( R12_MODULE_ID, { paths, manifest: merged } ) : null;
  const file = resolved && resolved.resolved_path_absolute && existsSync( resolved.resolved_path_absolute ) ? resolved.resolved_path_absolute : null;
  if ( ! file ) {
    report.r12 = { applied: false, why: entry ? `${ R12_MODULE_ID } is registered but its file does not resolve` : `${ R12_MODULE_ID } is not registered on this volume` };
    return { code: applyR12 ? 3 : code, report };
  }
  const raw = readFileSync( file );
  const text = raw.toString( 'utf8' );
  const plan = planR12( text );
  report.r12 = {
    module: R12_MODULE_ID, file: relative( avaDir, file ), sha256_before: sha256( raw ), found: plan.found,
    sentence: R12_SENTENCE, replacement: R12_REPLACEMENT,
    before_paragraph: plan.before_paragraph, after_paragraph: plan.after_paragraph, duplicates_after_replacement: plan.duplicates,
    ends_once: plan.ends, safe_to_apply: plan.safe, refusals: plan.refusals,
    applied: false,
  };
  if ( plan.found !== 1 ) {
    report.r12.why = `the sentence occurs ${ plan.found } time(s) in the module (whitespace-normalised); exactly 1 is required. Lines in the module that hit a pattern are in hits.`;
    return { code: applyR12 ? 4 : code, report };
  }
  if ( ! applyR12 ) {
    report.r12.why = plan.safe
      ? 'dry run: every pre-write check passes. --apply-r12 also needs --ruling with Brian\'s ruling naming meta-dispatch-immutability (P3).'
      : `dry run: --apply-r12 would be refused: ${ plan.refusals.join( '; ' ) }.`;
    return { code, report };
  }
  // B-R4, P8: nothing is written unless every pre-write check passed.
  if ( ! plan.safe ) {
    report.r12.why = `--apply-r12 refused, nothing written: ${ plan.refusals.join( '; ' ) }.`;
    return { code: 8, report };
  }
  // P3, B-R7: only under Brian's separate ruling naming the module.
  const rulingText = typeof ruling === 'string' ? ruling.trim() : '';
  if ( ! rulingText || ! rulingText.includes( R12_RULING_MUST_NAME ) ) {
    report.r12.why = `--apply-r12 refused, nothing written: it needs --ruling with Brian's ruling, and the ruling must name ${ R12_RULING_MUST_NAME } (P3).`;
    return { code: 7, report };
  }
  report.r12.ruling = rulingText;

  // --apply-r12
  const { writeAtomic } = await import( pathToFileURL( join( ROOT, 'scripts', 'wo-2026-12-13-01-remove-module.mjs' ) ).href );
  const backup = `${ file }.bak-${ ORDER.toLowerCase() }-${ now.toISOString().replace( /[:.]/g, '-' ) }`;
  copyFileSync( file, backup );
  if ( sha256( readFileSync( backup ) ) !== report.r12.sha256_before ) {
    report.r12.why = 'the module changed while this ran (its backup does not match what was read). Nothing was written.';
    return { code: 6, report };
  }
  writeAtomic( file, plan.next );
  const written = readFileSync( file, 'utf8' );
  // B-R3: the paragraph read back from the file, and the ends checked on it.
  const at = written.indexOf( R12_REPLACEMENT );
  const eol = written.includes( '\r\n' ) ? '\r\n' : '\n';
  const startBreak = at === -1 ? -1 : written.lastIndexOf( `${ eol }${ eol }`, at );
  const endBreak = at === -1 ? -1 : written.indexOf( `${ eol }${ eol }`, at );
  const readBack = at === -1 ? null : written.slice( startBreak === -1 ? 0 : startBreak + eol.length * 2, endBreak === -1 ? written.length : endBreak );
  const endsAfter = readBack === null ? { pass: false } : endsOnce( plan.before_paragraph, readBack );
  report.r12.read_back_paragraph = readBack;
  report.r12.ends_once_read_back = endsAfter;
  const ok = written === plan.next && planR12( written ).found === 0 && occurrences( written, R12_REPLACEMENT ) === 1 && endsAfter.pass;
  if ( ! ok ) {
    copyFileSync( backup, file );
    report.r12.why = 'the written file did not verify; the original was put back from the backup.';
    return { code: 6, report };
  }
  // One module ledger line, beside the volume's other mutations.
  let ledger = { ok: false, why: 'the volume directory is not named ava, so the ledger beside it is not this volume\'s' };
  if ( basename( resolve( avaDir ) ) === 'ava' ) {
    const prev = process.env.SKILL_FILE_PATH;
    process.env.SKILL_FILE_PATH = join( resolve( avaDir ), '..', 'SKILL.md' );
    try {
      const L = await import( pathToFileURL( join( ROOT, 'src', 'utils', 'moduleLedger.js' ) ).href );
      ledger = L.appendLedgerEntry( { file, kind: 'module', action: 'overwrite', actor: 'script:wo-2026-12-14-01-ceiling-search',
        reason: `${ ORDER } R12 (WORK-ORDER-2026-12-14-02 B-R2): telemetry sentence corrected under Brian's ruling: ${ rulingText }`.slice( 0, 1000 ), tool: 'script',
        before: { sha256: report.r12.sha256_before, bytes: raw.length }, after: L.contentDigest( written ) } );
    } finally {
      if ( prev === undefined ) delete process.env.SKILL_FILE_PATH; else process.env.SKILL_FILE_PATH = prev;
    }
  }
  report.r12 = { ...report.r12, applied: true, backup: relative( avaDir, backup ), sha256_after: sha256( Buffer.from( written, 'utf8' ) ), verified: true, ledger: ledger.ok ? 'written' : ledger.why || ledger.error };
  return { code, report };
}

async function main( argv ) {
  const arg = ( k ) => { const i = argv.indexOf( k ); return i === -1 ? null : argv[ i + 1 ]; };
  const all = ( k ) => argv.flatMap( ( a, i ) => ( a === k && argv[ i + 1 ] ? [ argv[ i + 1 ] ] : [] ) );
  const flag = ( k ) => argv.includes( k );
  const SM = await import( pathToFileURL( join( ROOT, 'src', 'tools', 'skill-modular.js' ) ).href );
  const avaDir = resolve( arg( '--volume' ) || SM.getModularPaths().avaDir );
  if ( ! existsSync( join( avaDir, 'MANIFEST.json' ) ) ) {
    console.error( `${ avaDir } has no MANIFEST.json\nusage: node scripts/wo-2026-12-14-01-ceiling-search.mjs [--volume AVA_DIR] [--query "..."]... [--json out.json] [--skip-compile] [--apply-r12 --ruling "..."]` );
    return 2;
  }
  const queries = all( '--query' );
  const { code, report } = await runCeilingSearch( { avaDir, queries: queries.length ? queries : DEFAULT_QUERIES, skipCompile: flag( '--skip-compile' ), applyR12: flag( '--apply-r12' ), ruling: arg( '--ruling' ) } );
  const text = JSON.stringify( report, null, 1 );
  if ( arg( '--json' ) ) writeFileSync( resolve( arg( '--json' ) ), `${ text }\n` );
  console.log( text );
  const s = report.summary;
  console.log( `\nR10: ${ s.hits } hit(s): ${ s.named } in the two places the order named, ${ s.findings } finding(s) it did not name. By scope: ${ JSON.stringify( s.by_scope ) }.` );
  if ( s.volume_files_with_hits.length ) console.log( `Volume files with hits: ${ s.volume_files_with_hits.join( ', ' ) }.` );
  if ( report.c13 && report.c13.empty !== undefined ) console.log( `C13: ${ report.c13.empty ? 'the loaded set is identical with and without the figure' : `NOT EMPTY: ${ JSON.stringify( report.c13.diffs ) }` }.` );
  console.log( `R12: ${ report.r12.applied ? `applied to ${ report.r12.file }, backup ${ report.r12.backup }, ledger ${ report.r12.ledger }` : report.r12.why }` );
  if ( report.r12.duplicates_after_replacement && report.r12.duplicates_after_replacement.length ) console.log( `R12 note: the paragraph already holds ${ report.r12.duplicates_after_replacement.length } sentence(s) of the replacement: ${ report.r12.duplicates_after_replacement.join( ' | ' ) }` );
  if ( report.r12.read_back_paragraph ) console.log( `R12 read back from the file:\n${ report.r12.read_back_paragraph }` );
  return code;
}

if ( process.argv[ 1 ] && fileURLToPath( import.meta.url ) === resolve( process.argv[ 1 ] ) ) {
  main( process.argv.slice( 2 ) ).then( ( c ) => { process.exitCode = c; } ).catch( ( err ) => { console.error( err && err.stack || err ); process.exitCode = 1; } );
}
