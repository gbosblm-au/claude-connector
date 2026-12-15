#!/usr/bin/env node
/**
 * scripts/wo-2026-12-15-01-personality-reader-search.mjs   (claude-connector v13.69.0)
 *
 * WORK-ORDER-2026-12-15-01 R2, C1 and C5: every mention of PERSONALITY.md in
 * the connector, in any spelling, classified, so the list of readers and
 * writers is derived rather than remembered (P5). Read only.
 *
 * WHAT IS SEARCHED
 *   - every file of the connector tree except node_modules/ and dot
 *     directories: source, scripts, tests, Python, shell, Dockerfiles, and
 *     the release history (CHANGELOG-*, DELIVERY-*, docs/, *.md), except
 *     this search's own reports (docs/R2-PERSONALITY-READERS-*);
 *   - with --volume <dir>, every text file under that directory (the ava
 *     directory of a live volume: CORE.md, PERSONALITY.md itself, the
 *     manifest inputs, modules/ and references/), because a module or CORE
 *     that names the file is prompt text that points the model at it.
 *
 * WHAT A HIT IS
 *   Any match of /personality\.md/i, or of the identifiers personalityFile /
 *   personality_file, which carry the path without spelling it.
 *
 * HOW A HIT IS CLASSIFIED
 *   - in a comment (JavaScript `//` or block comment, Python or shell `#`):
 *     comment; prose cannot read or write anything;
 *   - in a test (a tests/ directory, a *.test.* file, a fixture, or a
 *     scripts/verify-*-mutations.mjs verifier): test;
 *   - in the release history (CHANGELOG-*, DELIVERY-*, DEPLOYMENT*, docs/, or
 *     any other Markdown or text file in the tree): history;
 *   - on the volume: volume_text, and prompt_text when the file is CORE.md or
 *     under modules/ (both are injected into prompts);
 *   - in code: by the CLASSIFICATION table below, keyed by file and the
 *     innermost function or route that holds the hit. A code hit with no
 *     entry is a problem (exit 1), and so is an entry that no hit uses.
 *
 * THE CLASSES FOR CODE
 *   reads_for_prompt   reads the file into a compiled skill or prompt
 *   reads_for_audit    reports the file's presence or state
 *   reads_for_export   reads the file to send it somewhere else
 *   writes             creates or changes the file
 *   refuses            names the file to refuse writing it
 *   lists_or_protects  names it in a list of protected or personal files
 *   excludes           names it so it is left out
 *   names_path         builds the path without reading or writing it
 *   describes          a tool description or message that names it
 *
 * C5 holds when no code hit is reads_for_prompt or writes.
 *
 *   node scripts/wo-2026-12-15-01-personality-reader-search.mjs [--root <dir>] [--readings 13.69.0|13.68.0] [--volume <dir>] [--json <out.json>]
 *
 *   --readings 13.68.0  classify with the readings of the release before this
 *                       order, to show what it found there (C5 fails there by
 *                       design: the compile read the file and four writers
 *                       wrote it).
 *
 * Exit 0 with the report; 1 when a code hit is unclassified, an entry is
 * stale, or C5 does not hold; 2 on a usage error.
 */

import { readFileSync, readdirSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { join, relative, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './wo-2026-12-14-05-compile-caller-search.mjs';
import { blankRegexLiterals, matchClose } from './wo-2026-12-14-06-tool-surface-search.mjs';

const DEFAULT_ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );

export const HIT = /personality\.md|\bpersonalityFile\b|\bpersonality_file\b/gi;

export const CODE_CLASSES = Object.freeze( [
  'reads_for_prompt', 'reads_for_audit', 'reads_for_export', 'writes', 'refuses',
  'lists_or_protects', 'excludes', 'names_path', 'describes',
] );

/**
 * Code hits, read at source in v13.69.0. Key: "<file>::<context>", where the
 * context is the innermost named function, `<METHOD> <route>` for an Express
 * route, or `(top level)`.
 */
export const CLASSIFICATION = Object.freeze( {
  'src/tools/skill-modular.js::getModularPaths': { cls: 'names_path', basis: 'builds avaDir + PERSONALITY.md; kept so audits can report a stale file' },
  'src/tools/skill-modular.js::(top level)': { cls: 'describes', basis: 'PERSONALITY_FILE_RETIRED (the restore routes\' refusal) and personality_write\'s description (writes the gateway row, never the file)' },
  'src/tools/skill-modular.js::handlePersonalityWrite': { cls: 'describes', basis: 'personality_write writes only the gateway\'s per-user row (POST /ti-tools/profile-write); its answers name the file only to say none is written' },
  'src/tools/skill-modular.js::handleModulesRestoreFromWp': { cls: 'refuses', basis: 'a /restore-modules key naming PERSONALITY.md at the ava root is skipped with PERSONALITY_FILE_RETIRED' },
  'src/tools/module-files.js::(top level)': { cls: 'lists_or_protects', basis: 'PROTECTED_BASENAMES: module_delete refuses the basename' },
  'src/tools/module-files.js::modularPathsForAvaDir': { cls: 'names_path', basis: 'builds <dir>PERSONALITY.md in the path set; no caller reads that key' },
  'src/tools/skill.js::(top level)': { cls: 'describes', basis: 'skill_audit\'s description: the file is retired and a found copy is reported stale' },
  'src/tools/skill.js::handleSkillAudit': { cls: 'reads_for_audit', basis: 'skill_audit\'s summary.personality_file: absent or stale' },
  'src/tools/skill.js::reportPersonalityFile': { cls: 'reads_for_audit', basis: 'skill_audit: absent is expected; present is listed and reported as stale_personality_file' },
  'src/tools/module-consistency.js::checkE': { cls: 'reads_for_audit', basis: 'skill_consistency_audit C-E: a present file is reported as stale_personality_file, not as injected' },
  'src/tools/module-file-tools.js::(top level)': { cls: 'describes', basis: 'module_delete\'s description lists the protected basenames' },
  'src/tools/hermes-admin-tools.js::(top level)': { cls: 'describes', basis: 'module_ledger\'s description names the files the ledger covers' },
  'src/utils/skillExport.js::(top level)': { cls: 'excludes', basis: 'PERSONAL_FILES: GET /skill-export leaves the file out' },
  'src/utils/derivedIndexes.js::(top level)': { cls: 'lists_or_protects', basis: 'the store-discipline list of files no derived index may rewrite' },
  'src/routes/volume_snapshot.py::(top level)': { cls: 'reads_for_export', basis: 'PERSONAL_BASENAMES: a volume snapshot archives the file unless exclude_personal is set, and a restore of such an archive writes it back' },
  'scripts/mandatory-load-gate.mjs::compileQueries': { cls: 'names_path', basis: 'writes a scratch PERSONALITY.md into the gate\'s own mkdtemp fixture volume, never a live one; the compile no longer reads it' },
  'scripts/wo-2026-12-14-01-ceiling-search.mjs::volumeCategory': { cls: 'reads_for_audit', basis: 'the ceiling search labels the file when it walks a volume' },
  'scripts/wo-2026-12-14-02-residue-search.mjs::runResidueSearch': { cls: 'reads_for_audit', basis: 'the WO-2026-12-14-02 residue search counts the file among compile inputs when it walks a volume; from 13.69.0 that over-includes it, which can only widen its report' },
  'scripts/wo-2026-12-15-01-personality-reader-search.mjs::(top level)': { cls: 'describes', basis: 'this search\'s own patterns' },
} );

/**
 * The same hits in claude-connector 13.68.0, read at source, so the search
 * can be run on the release before this order (--readings 13.68.0) and the
 * readers and writers it found are on record (R2, C1).
 */
export const READINGS_13_68_0 = Object.freeze( {
  'src/tools/skill-modular.js::getModularPaths': { cls: 'names_path', basis: 'builds avaDir + PERSONALITY.md' },
  'src/tools/skill-modular.js::(top level)': { cls: 'describes', basis: 'personality_write\'s tool description' },
  'src/tools/skill-modular.js::(anonymous function at line 155)': { cls: 'reads_for_export', basis: 'the startup sync: on every module load, when the file was present, POSTed it with the API key and no user_id to the gateway\'s /personality/write (personality_tenant_legacy only)' },
  'src/tools/skill-modular.js::compileSkill': { cls: 'reads_for_prompt', basis: 'read the file and injected it after CORE on every compile' },
  'src/tools/skill-modular.js::handlePersonalityWrite': { cls: 'writes', basis: 'personality_write: seeded or rewrote the file, ledgered, and POSTed it to the legacy archive' },
  'src/server-http.js::dispatchToolCallCore': { cls: 'reads_for_export', basis: 'after personality_write, backupPersonalFileToGateway read SKILL_BASE_DIR/PERSONALITY.md and posted it to the WordPress gateway' },
  'src/server-http.js::POST /restore-personality': { cls: 'writes', basis: 'the WordPress plugin\'s push wrote the file through handleModulesRestoreFromWp' },
  'src/tools/module-files.js::(top level)': { cls: 'lists_or_protects', basis: 'PROTECTED_BASENAMES' },
  'src/tools/module-files.js::modularPathsForAvaDir': { cls: 'names_path', basis: 'builds <dir>PERSONALITY.md in the path set' },
  'src/tools/skill.js::(top level)': { cls: 'describes', basis: 'skill_audit\'s description' },
  'src/tools/skill.js::handleSkillAudit': { cls: 'reads_for_audit', basis: 'modular: listed only if present, else personality_source postgres; canonical: listed always, so an absent file counted missing' },
  'src/tools/module-consistency.js::checkE': { cls: 'reads_for_audit', basis: 'listed as injected after CORE on every compile when present' },
  'src/tools/module-file-tools.js::(top level)': { cls: 'describes', basis: 'module_delete\'s description' },
  'src/tools/hermes-admin-tools.js::(top level)': { cls: 'describes', basis: 'module_ledger\'s description' },
  'src/utils/skillExport.js::(top level)': { cls: 'excludes', basis: 'PERSONAL_FILES: /skill-export leaves it out' },
  'src/utils/derivedIndexes.js::(top level)': { cls: 'lists_or_protects', basis: 'store-discipline protected list' },
  'src/routes/volume_snapshot.py::(top level)': { cls: 'reads_for_export', basis: 'PERSONAL_BASENAMES: archived unless exclude_personal; restored from an archive' },
  'scripts/mandatory-load-gate.mjs::compileQueries': { cls: 'names_path', basis: 'scratch fixture file in a mkdtemp volume' },
  'scripts/wo-2026-12-14-01-ceiling-search.mjs::volumeCategory': { cls: 'reads_for_audit', basis: 'labels the file on a volume walk' },
  'scripts/wo-2026-12-14-02-residue-search.mjs::runResidueSearch': { cls: 'reads_for_audit', basis: 'counts it among compile inputs on a volume walk' },
  'scripts/wo-2026-12-14-06-tool-surface-search.mjs::(top level)': { cls: 'describes', basis: 'the 13.68.0 reading of personality_write' },
} );

export const READINGS = Object.freeze( { '13.69.0': CLASSIFICATION, '13.68.0': READINGS_13_68_0 } );

const TEXT_EXT = /\.(js|mjs|cjs|ts|json|md|txt|py|sh|ya?ml|html|css)$/i;
const SKIP_DIRS = new Set( [ 'node_modules' ] );

function walk( dir, out ) {
  for ( const name of readdirSync( dir ) ) {
    if ( SKIP_DIRS.has( name ) || name.startsWith( '.' ) ) continue;
    const full = join( dir, name );
    let st;
    try { st = statSync( full ); } catch { continue; }
    if ( st.isDirectory() ) walk( full, out );
    else if ( TEXT_EXT.test( name ) || /^Dockerfile/.test( name ) ) out.push( full );
  }
  return out;
}

/**
 * Offsets (in the file) that lie inside a comment. JavaScript comments are
 * found by stripComments, which blanks them and keeps offsets; Python, shell
 * and Dockerfiles by `#` to the end of the line outside quotes.
 *
 * @param {string} src
 * @param {string} rel
 * @returns {(offset: number) => boolean}
 */
export function commentTest( src, rel ) {
  if ( /\.(js|mjs|cjs|ts)$/.test( rel ) ) {
    const code = stripComments( src );
    return ( o ) => code[ o ] !== src[ o ];
  }
  if ( /\.(py|sh)$/.test( rel ) || /(^|\/)Dockerfile/.test( rel ) ) {
    return ( o ) => {
      const start = src.lastIndexOf( '\n', o - 1 ) + 1;
      const line = src.slice( start, o );
      let q = null;
      for ( const ch of line ) {
        if ( q ) { if ( ch === q ) q = null; } else if ( ch === '"' || ch === '\'' ) q = ch; else if ( ch === '#' ) return true;
      }
      return false;
    };
  }
  return () => false;
}

/**
 * The innermost named function or Express route holding each offset; for
 * an offset in no named range, the outermost anonymous function holding it,
 * by line; else "(top level)".
 *
 * @param {string} src
 * @returns {(offset: number) => string}
 */
export function contextOf( src ) {
  const code = stripComments( src );
  const blank = blankRegexLiterals( code ).replace( /(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, ( m ) => m[ 0 ] + ' '.repeat( m.length - 2 ) + m[ 0 ] );
  const ranges = [];
  for ( const m of blank.matchAll( /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g ) ) {
    const close = matchClose( blank, m.index + m[ 0 ].length - 1 );
    if ( close < 0 ) continue;
    const b = close + 1 + blank.slice( close + 1 ).search( /\S/ );
    if ( blank[ b ] === '{' ) { const e = matchClose( blank, b ); if ( e > b ) ranges.push( { name: m[ 1 ], s: m.index, e } ); }
  }
  for ( const m of blank.matchAll( /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{/g ) ) {
    const b = m.index + m[ 0 ].length - 1;
    const e = matchClose( blank, b );
    if ( e > b ) ranges.push( { name: m[ 1 ], s: m.index, e } );
  }
  for ( const m of code.matchAll( /\bapp\.(get|post|put|patch|delete|all)\(\s*(["'`])([^"'`]+)\2/g ) ) {
    const open = m.index + m[ 0 ].indexOf( '(' );
    const e = matchClose( blank, open );
    if ( e > open ) ranges.push( { name: `${ m[ 1 ].toUpperCase() } ${ m[ 3 ] }`, s: m.index, e } );
  }
  // An anonymous function (an IIFE, a callback) outside every named range is
  // labelled by its line, so top-level code run at load (a boot-time IIFE)
  // never shares the "(top level)" key with declarations and strings.
  const anonymous = [];
  for ( const m of blank.matchAll( /=>\s*\{|\bfunction\s*\*?\s*\(/g ) ) {
    const b = m[ 0 ].startsWith( '=>' ) ? m.index + m[ 0 ].length - 1 : ( () => {
      const close = matchClose( blank, m.index + m[ 0 ].length - 1 );
      return close < 0 ? -1 : close + 1 + blank.slice( close + 1 ).search( /\S/ );
    } )();
    if ( b < 0 || blank[ b ] !== '{' ) continue;
    const e = matchClose( blank, b );
    if ( e > b ) anonymous.push( { name: `(anonymous function at line ${ code.slice( 0, m.index ).split( '\n' ).length })`, s: m.index, e } );
  }
  return ( o ) => {
    let best = null;
    for ( const r of ranges ) if ( r.s <= o && o <= r.e && ( ! best || r.e - r.s < best.e - best.s ) ) best = r;
    if ( best ) return best.name;
    let outer = null;
    for ( const r of anonymous ) if ( r.s <= o && o <= r.e && ( ! outer || r.e - r.s > outer.e - outer.s ) ) outer = r;
    return outer ? outer.name : '(top level)';
  };
}

/**
 * The class of one hit.
 *
 * @param {{ rel: string, onVolume: boolean, inComment: boolean, context: string }} h
 * @returns {{ cls: string|null, basis: string|null }}
 */
export function classifyHit( h, table = CLASSIFICATION ) {
  if ( h.onVolume ) {
    const prompt = h.rel === 'CORE.md' || h.rel.startsWith( 'modules/' );
    return { cls: prompt ? 'prompt_text' : 'volume_text', basis: prompt ? 'injected text that names the file' : 'a volume file that names it' };
  }
  if ( /(^|\/)tests?\//.test( h.rel ) || /\.test\.[cm]?js$/.test( h.rel ) || /(^|\/)fixtures\//.test( h.rel ) || /^scripts\/verify-[\w-]+-mutations\.mjs$/.test( h.rel ) ) {
    return { cls: 'test', basis: 'test, fixture or mutation verifier' };
  }
  if ( /^(CHANGELOG|DELIVERY|DEPLOYMENT)/i.test( basename( h.rel ) ) || h.rel.startsWith( 'docs/' ) || /\.(md|txt)$/i.test( h.rel ) ) return { cls: 'history', basis: 'release history or documentation' };
  if ( h.inComment ) return { cls: 'comment', basis: 'prose in a comment' };
  const entry = table[ `${ h.rel }::${ h.context }` ];
  return entry ? { cls: entry.cls, basis: entry.basis } : { cls: null, basis: null };
}

/**
 * Search one tree (and optionally a volume).
 *
 * @param {string} root
 * @param {{ volume?: string|null }} [opts]
 * @returns {object}
 */
export function searchPersonalityReaders( root, opts = {} ) {
  const readings = opts.readings || '13.69.0';
  const table = READINGS[ readings ];
  if ( ! table ) throw new Error( `no readings for ${ readings } (have ${ Object.keys( READINGS ).join( ', ' ) })` );
  const hits = [];
  const scan = ( base, files, onVolume ) => {
    for ( const f of files ) {
      let src;
      try { src = readFileSync( f, 'utf8' ); } catch { continue; }
      if ( src.includes( '\u0000' ) ) continue;
      HIT.lastIndex = 0;
      if ( ! HIT.test( src ) ) continue;
      const rel = relative( base, f ).split( '\\' ).join( '/' );
      const isCode = ! onVolume && /\.(js|mjs|cjs|ts|py|sh)$/.test( rel );
      const inComment = isCode ? commentTest( src, rel ) : () => false;
      const ctx = isCode && /\.(js|mjs|cjs|ts)$/.test( rel ) ? contextOf( src ) : () => '(top level)';
      HIT.lastIndex = 0;
      for ( const m of src.matchAll( HIT ) ) {
        const line = src.slice( 0, m.index ).split( '\n' ).length;
        const h = { file: rel, rel, line, match: m[ 0 ], onVolume, inComment: inComment( m.index ), context: ctx( m.index ) };
        const c = classifyHit( h, table );
        hits.push( { file: onVolume ? `volume:${ rel }` : rel, line, match: m[ 0 ], context: h.context, class: c.cls, basis: c.basis } );
      }
    }
  };
  // This search's own reports are its output, not the tree: scanning them
  // would count each run's hits again in the next.
  scan( root, walk( root, [] ).filter( ( f ) => ! /[\\/]docs[\\/]R2-PERSONALITY-READERS-[^\\/]+$/.test( f ) ).sort(), false );
  if ( opts.volume ) {
    if ( ! existsSync( opts.volume ) ) throw new Error( `--volume ${ opts.volume } does not exist` );
    scan( opts.volume, walk( opts.volume, [] ).sort(), true );
  }
  const codeKeys = new Set( hits.filter( ( h ) => ! h.file.startsWith( 'volume:' ) && table[ `${ h.file }::${ h.context }` ] && h.class && CODE_CLASSES.includes( h.class ) ).map( ( h ) => `${ h.file }::${ h.context }` ) );
  const unclassified = hits.filter( ( h ) => h.class === null );
  const stale = Object.keys( table ).filter( ( k ) => ! codeKeys.has( k ) );
  const byClass = {};
  for ( const h of hits ) byClass[ h.class || 'unclassified' ] = ( byClass[ h.class || 'unclassified' ] || 0 ) + 1;
  const prompt = hits.filter( ( h ) => h.class === 'reads_for_prompt' );
  const writes = hits.filter( ( h ) => h.class === 'writes' );
  const problems = [];
  if ( unclassified.length ) problems.push( `code hits with no classification: ${ unclassified.map( ( h ) => `${ h.file }:${ h.line } (${ h.context })` ).join( ', ' ) }` );
  if ( stale.length ) problems.push( `classifications no hit uses: ${ stale.join( ', ' ) }` );
  if ( prompt.length ) problems.push( `C5: still read for a prompt at ${ prompt.map( ( h ) => `${ h.file }:${ h.line }` ).join( ', ' ) }` );
  if ( writes.length ) problems.push( `C5: still written at ${ writes.map( ( h ) => `${ h.file }:${ h.line }` ).join( ', ' ) }` );
  return {
    root: opts.label || root,
    readings,
    volume: opts.volume ? ( opts.volumeLabel || opts.volume ) : null,
    summary: { hits: hits.length, files: new Set( hits.map( ( h ) => h.file ) ).size, by_class: byClass, c5_holds: ! prompt.length && ! writes.length },
    problems,
    hits,
  };
}

function printReport( r ) {
  console.log( `hits ${ r.summary.hits } in ${ r.summary.files } files; C5 ${ r.summary.c5_holds ? 'holds' : 'DOES NOT HOLD' }` );
  console.log( `by class: ${ Object.entries( r.summary.by_class ).sort().map( ( [ k, v ] ) => `${ k } ${ v }` ).join( ', ' ) }` );
  console.log( '\nCode hits:' );
  for ( const h of r.hits.filter( ( x ) => CODE_CLASSES.includes( x.class ) || x.class === null || x.class === 'prompt_text' || x.class === 'volume_text' ) ) {
    console.log( `  ${ String( h.class ).padEnd( 18 ) } ${ h.file }:${ h.line }  (${ h.context })` );
  }
  if ( r.problems.length ) {
    console.log( '\nPROBLEMS:' );
    for ( const p of r.problems ) console.log( `  ${ p }` );
  }
}

const isMain = process.argv[ 1 ] && fileURLToPath( import.meta.url ) === process.argv[ 1 ];
if ( isMain ) {
  const args = process.argv.slice( 2 );
  let root = DEFAULT_ROOT;
  let volume = null;
  let jsonOut = null;
  let readings = '13.69.0';
  for ( let i = 0; i < args.length; i++ ) {
    if ( args[ i ] === '--root' && args[ i + 1 ] ) root = args[ ++i ];
    else if ( args[ i ] === '--readings' && args[ i + 1 ] ) readings = args[ ++i ];
    else if ( args[ i ] === '--volume' && args[ i + 1 ] ) volume = args[ ++i ];
    else if ( args[ i ] === '--json' && args[ i + 1 ] ) jsonOut = args[ ++i ];
    else {
      console.error( 'usage: node scripts/wo-2026-12-15-01-personality-reader-search.mjs [--root <dir>] [--readings 13.69.0|13.68.0] [--volume <dir>] [--json <out.json>]' );
      process.exit( 2 );
    }
  }
  let report;
  try {
    report = searchPersonalityReaders( root, { volume, readings } );
  } catch ( err ) {
    console.error( `personality reader search failed: ${ err.message }` );
    process.exit( 1 );
  }
  if ( jsonOut ) writeFileSync( jsonOut, JSON.stringify( report, null, 2 ) + '\n' );
  printReport( report );
  process.exit( report.problems.length ? 1 : 0 );
}
