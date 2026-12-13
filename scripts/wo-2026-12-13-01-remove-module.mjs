#!/usr/bin/env node
/**
 * scripts/wo-2026-12-13-01-remove-module.mjs   (claude-connector v13.57.0, WORK-ORDER-2026-12-13-01 Part A)
 *
 * Steps (a) and (b) of R1, run on the live volume, in that order, from the
 * file as it is on the volume and never from a reconstruction:
 *
 *   (a) delete the id's entry from MANIFEST_APPEND.json, bump
 *       manifest_append_version, and append the reason, the date and the
 *       authorising sentence to its notes;
 *   (b) remove the id from the holder's adjacency.co_load
 *       (meta-tenax-tool-priority by default).
 *
 * Step (c), the quarantine of the module file, is NOT done here: it is
 * module_delete's job (dry run, then confirmed, with expected_sha256), and
 * this script prints the exact call once (a) and (b) are in place.
 *
 * Before anything is written:
 *
 *   R2   The reference set is DERIVED, not listed: MANIFEST.json,
 *        MANIFEST_APPEND.json, references/manifest/*.json, DISPATCH_RULES.json
 *        and CORE.md are searched for the id (whole token), and separately for
 *        "gemini" (or --keyword) as a keyword or phrase trigger. Every hit is
 *        named with its file, JSON pointer and line.
 *   H    The falsifier. The expected references are exactly one registration
 *        in MANIFEST_APPEND.json and the id in the holder's co_load in
 *        MANIFEST_APPEND.json. A third reference anywhere (another
 *        registration, a DISPATCH_RULES rule, CORE.md, another co_load or
 *        field) means R1 is incomplete: nothing is written, exit 4. The
 *        top-level `notes` history string is not a reference and is reported
 *        as such.
 *   H    The live MANIFEST_APPEND.json must be read and parse. If it cannot,
 *        R1(a) does not proceed: exit 3, nothing written.
 *   R3   Keyword or phrase triggers for "gemini" outside the removed entry
 *        (provider detection in meta-llm-environment, for one) are reported
 *        and left exactly as they are.
 *   R4   The guaranteed set (always_load or mandatory: true) is measured from
 *        the files before and after, with its population in the sentence.
 *   D4   The default queries plus a provider-tagged one are compiled on a
 *        temporary copy of the volume, before and after: every module loaded
 *        before must load after, except the removed id. A failure is exit 5
 *        and nothing is written. --skip-compile turns this off and says so.
 *
 * Dry run by default. --apply writes MANIFEST_APPEND.json atomically (temp
 * file, fsync, rename) after copying the original beside it, re-reads it,
 * checks it parses to exactly the planned object, and re-runs the search; if
 * that check fails the backup is put back and the exit is 6.
 *
 *   node scripts/wo-2026-12-13-01-remove-module.mjs \
 *     [--volume /data/skill/ava] [--id meta-gemini-counterpull] \
 *     [--holder meta-tenax-tool-priority] [--keyword gemini] \
 *     [--authorised-by "Brian"] [--quote "remove the meta-gemini-counterpul - gemini will not be needed"] \
 *     [--decided 2026-12-13] [--expected-sha256 d590cc...] [--skip-compile] [--apply] [--json out.json]
 *
 * Exit: 0 the plan is clean (dry run) or applied, or the id is already gone;
 * 2 bad input; 3 the live MANIFEST_APPEND.json cannot be read or parsed;
 * 4 the falsifier found a reference the plan does not remove; 5 the compile
 * check failed; 6 the written file did not verify and was restored.
 */

import { readFileSync, readdirSync, existsSync, statSync, writeFileSync, copyFileSync, openSync, writeSync, fsyncSync, closeSync, renameSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const DEFAULTS = Object.freeze( {
  id: 'meta-gemini-counterpull',
  holder: 'meta-tenax-tool-priority',
  keyword: 'gemini',
  authorisedBy: 'Brian',
  quote: 'remove the meta-gemini-counterpul - gemini will not be needed',
  decided: '2026-12-13',
  expectedSha256: 'd590ccb66ed0cfe517232ac8d90e306e5e949340bc8cbd740aab352f5d2dc42a',
  order: 'WORK-ORDER-2026-12-13-01',
} );

const sha256 = ( b ) => createHash( 'sha256' ).update( b ).digest( 'hex' );
const escapeRe = ( s ) => s.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' );

/** A whole-token matcher for a module id: "x" does not match "x-v2" or "ax". */
export function tokenMatcher( id ) {
  return new RegExp( `(^|[^A-Za-z0-9_-])${ escapeRe( id ) }($|[^A-Za-z0-9_-])` );
}

/** Every string under `value`, with its JSON pointer. */
function* strings( value, pointer = '' ) {
  if ( typeof value === 'string' ) { yield [ pointer, value ]; return; }
  if ( Array.isArray( value ) ) { for ( let i = 0; i < value.length; i++ ) yield* strings( value[ i ], `${ pointer }/${ i }` ); return; }
  if ( value && typeof value === 'object' ) for ( const [ k, v ] of Object.entries( value ) ) yield* strings( v, `${ pointer }/${ k.replace( /~/g, '~0' ).replace( /\//g, '~1' ) }` );
}

/** 1-based line numbers of `text` on which `re` matches. */
function linesMatching( text, re ) {
  const out = [];
  text.split( '\n' ).forEach( ( l, i ) => { if ( re.test( l ) ) out.push( i + 1 ); } );
  return out;
}

/**
 * The five sources R2 names, read from the volume. A JSON file that is absent
 * is reported absent; one that does not parse is reported unparseable.
 *
 * @param {string} avaDir
 * @returns {Array<{file:string, kind:'json'|'text', raw:string|null, json:any, status:string}>}
 */
export function readSources( avaDir ) {
  const out = [];
  const json = ( rel ) => {
    const full = join( avaDir, rel );
    if ( ! existsSync( full ) ) return { file: rel, kind: 'json', raw: null, json: null, status: 'absent' };
    const raw = readFileSync( full, 'utf8' );
    try { return { file: rel, kind: 'json', raw, json: JSON.parse( raw ), status: 'read' }; } catch ( e ) { return { file: rel, kind: 'json', raw, json: null, status: `unparseable: ${ e.message }` }; }
  };
  out.push( json( 'MANIFEST.json' ) );
  out.push( json( 'MANIFEST_APPEND.json' ) );
  const fragDir = join( avaDir, 'references', 'manifest' );
  if ( existsSync( fragDir ) ) {
    for ( const name of readdirSync( fragDir ).filter( ( n ) => n.endsWith( '.json' ) ).sort() ) out.push( json( `references/manifest/${ name }` ) );
  }
  out.push( json( 'DISPATCH_RULES.json' ) );
  const core = join( avaDir, 'CORE.md' );
  out.push( existsSync( core ) ? { file: 'CORE.md', kind: 'text', raw: readFileSync( core, 'utf8' ), json: null, status: 'read' } : { file: 'CORE.md', kind: 'text', raw: null, json: null, status: 'absent' } );
  return out;
}

/** The module entry a pointer sits under, for files whose top level has `modules`. */
function entryOf( json, pointer ) {
  const m = /^\/modules\/(\d+)(\/.*)?$/.exec( pointer );
  if ( ! m || ! json || ! Array.isArray( json.modules ) ) return null;
  return { index: Number( m[ 1 ] ), entry: json.modules[ Number( m[ 1 ] ) ], rest: m[ 2 ] || '' };
}

/**
 * R2 and the falsifier: every hit for the id, classified, and every keyword
 * or phrase trigger for `keyword`. Pure over the sources.
 *
 * Classes: 'registration' (a field of an entry whose id is the id),
 * 'holder_co_load' (an element of the holder's adjacency.co_load),
 * 'history_note' (the top-level notes string), 'other' (anything else).
 * The plan is clean only when MANIFEST_APPEND.json holds exactly one
 * registration and at most one holder_co_load, and there is no 'other' hit and
 * no registration or holder_co_load in any other file.
 *
 * @returns {object}
 */
export function deriveReferenceSet( sources, { id, holder, keyword } ) {
  const tok = tokenMatcher( id );
  const kw = new RegExp( escapeRe( keyword ), 'i' );
  const idHits = [];
  const keywordTriggers = [];
  const keywordOther = [];
  for ( const s of sources ) {
    if ( s.raw === null ) continue;
    if ( s.kind === 'text' ) {
      for ( const line of linesMatching( s.raw, tok ) ) idHits.push( { file: s.file, pointer: null, line, class: 'other', text: s.raw.split( '\n' )[ line - 1 ].trim().slice( 0, 200 ) } );
      for ( const line of linesMatching( s.raw, kw ) ) keywordOther.push( { file: s.file, line, text: s.raw.split( '\n' )[ line - 1 ].trim().slice( 0, 200 ) } );
      continue;
    }
    if ( s.json === null ) {
      // Unparseable: searched as text so a hit is still named, and classed
      // 'other' so the falsifier cannot pass on a file it could not read.
      for ( const line of linesMatching( s.raw, tok ) ) idHits.push( { file: s.file, pointer: null, line, class: 'other', text: `(file unparseable) ${ s.raw.split( '\n' )[ line - 1 ].trim().slice( 0, 160 ) }` } );
      continue;
    }
    const idLines = linesMatching( s.raw, tok );
    for ( const [ pointer, value ] of strings( s.json ) ) {
      if ( tok.test( value ) ) {
        const e = entryOf( s.json, pointer );
        let cls = 'other';
        if ( pointer === '/notes' ) cls = 'history_note';
        else if ( e && e.entry && String( e.entry.id ) === id ) cls = 'registration';
        else if ( e && e.entry && String( e.entry.id ) === holder && /^\/adjacency\/co_load\/\d+$/.test( e.rest ) && value === id ) cls = 'holder_co_load';
        idHits.push( { file: s.file, pointer, class: cls, entry_id: e && e.entry ? String( e.entry.id ) : null, value: value.length > 200 ? `${ value.slice( 0, 200 ) }...` : value } );
      }
      if ( kw.test( value ) ) {
        const e = entryOf( s.json, pointer );
        const isTrigger = /^\/triggers\//.test( e ? e.rest : '' ) || ( s.file === 'DISPATCH_RULES.json' && /(trigger|pattern|keyword|phrase|condition)/i.test( pointer ) );
        const hit = { file: s.file, pointer, entry_id: e && e.entry ? String( e.entry.id ) : null, value: value.length > 160 ? `${ value.slice( 0, 160 ) }...` : value,
          removed_with_entry: Boolean( e && e.entry && String( e.entry.id ) === id ) };
        ( isTrigger ? keywordTriggers : keywordOther ).push( hit );
      }
    }
    // Lines, so each file's hits can be found by eye.
    for ( const h of idHits.filter( ( x ) => x.file === s.file && x.line === undefined ) ) h.lines_in_file = idLines;
  }
  const append = sources.find( ( s ) => s.file === 'MANIFEST_APPEND.json' );
  const regs = idHits.filter( ( h ) => h.class === 'registration' );
  const regEntries = new Set( regs.map( ( h ) => `${ h.file }#${ h.pointer.split( '/' ).slice( 0, 3 ).join( '/' ) }` ) );
  const co = idHits.filter( ( h ) => h.class === 'holder_co_load' );
  const third = [];
  for ( const key of regEntries ) if ( ! key.startsWith( 'MANIFEST_APPEND.json#' ) ) third.push( { why: 'a registration outside MANIFEST_APPEND.json', where: key } );
  if ( [ ...regEntries ].filter( ( k ) => k.startsWith( 'MANIFEST_APPEND.json#' ) ).length > 1 ) third.push( { why: 'more than one registration in MANIFEST_APPEND.json', where: [ ...regEntries ].join( ', ' ) } );
  for ( const h of co ) if ( h.file !== 'MANIFEST_APPEND.json' ) third.push( { why: `the holder's co_load outside MANIFEST_APPEND.json, which this order does not authorise writing`, where: `${ h.file }${ h.pointer }` } );
  if ( co.filter( ( h ) => h.file === 'MANIFEST_APPEND.json' ).length > 1 ) third.push( { why: 'the id appears more than once in the holder\'s co_load', where: co.map( ( h ) => h.pointer ).join( ', ' ) } );
  for ( const h of idHits.filter( ( x ) => x.class === 'other' ) ) third.push( { why: 'a reference the plan does not remove', where: `${ h.file }${ h.pointer || `:${ h.line }` }`, value: h.value || h.text } );
  const unreadable = sources.filter( ( s ) => s.status.startsWith( 'unparseable' ) ).map( ( s ) => ( { file: s.file, status: s.status } ) );
  return {
    searched: sources.map( ( s ) => ( { file: s.file, status: s.status } ) ),
    id, holder, keyword,
    id_hits: idHits,
    registration_in_append: [ ...regEntries ].filter( ( k ) => k.startsWith( 'MANIFEST_APPEND.json#' ) ).length,
    holder_co_load_in_append: co.filter( ( h ) => h.file === 'MANIFEST_APPEND.json' ).length,
    keyword_triggers: keywordTriggers,
    keyword_other_mentions: keywordOther,
    third_references: third,
    unreadable,
    append_readable: Boolean( append && append.json ),
  };
}

/** "1.5" -> "1.6". Null when the version is not major.minor. */
export function bumpVersion( v ) {
  const m = /^(\d+)\.(\d+)$/.exec( String( v ?? '' ).trim() );
  return m ? `${ m[ 1 ] }.${ Number( m[ 2 ] ) + 1 }` : null;
}

/**
 * The planned MANIFEST_APPEND.json: a deep copy with the id's entry removed,
 * the id removed from the holder's co_load, the version bumped and the notes
 * extended. Pure. Throws when the version cannot be bumped.
 */
export function planAppend( append, { id, holder, authorisedBy, quote, decided, order, appliedOn, fileFacts } ) {
  const next = structuredClone( append );
  const before = Array.isArray( next.modules ) ? next.modules.length : 0;
  const removed = ( next.modules || [] ).filter( ( m ) => m && String( m.id ) === id );
  next.modules = ( next.modules || [] ).filter( ( m ) => ! ( m && String( m.id ) === id ) );
  let coLoadBefore = null;
  let coLoadAfter = null;
  const h = next.modules.find( ( m ) => m && String( m.id ) === holder );
  if ( h && h.adjacency && Array.isArray( h.adjacency.co_load ) ) {
    coLoadBefore = [ ...h.adjacency.co_load ];
    h.adjacency.co_load = h.adjacency.co_load.filter( ( x ) => x !== id );
    coLoadAfter = [ ...h.adjacency.co_load ];
  }
  const from = next.manifest_append_version;
  const to = bumpVersion( from );
  if ( ! to ) throw new Error( `manifest_append_version is ${ JSON.stringify( from ) }, not major.minor; refusing to guess the next version` );
  next.manifest_append_version = to;
  const facts = fileFacts ? ` Its file ${ fileFacts.path } (${ fileFacts.bytes } bytes, ${ fileFacts.lines } lines, sha256 ${ fileFacts.sha256 } on the volume when this ran) stays on disk until step (c), module_delete, quarantines it.` : '';
  const note = `${ appliedOn } (v${ to }, ${ order } R1 steps (a) and (b)): ${ id } removed. Its entry is deleted from this file and the id is removed from ${ holder }'s adjacency.co_load`
    + `${ coLoadBefore ? ` (was ${ JSON.stringify( coLoadBefore ) }, now ${ JSON.stringify( coLoadAfter ) })` : '' }. `
    + `Reason: the Gemini provider is not used, so its counterpull is not needed. Decided ${ decided } by ${ authorisedBy }: "${ quote }".${ facts } `
    + `Provider detection (a [TENAX-PROVIDER: gemini] tag seen by meta-llm-environment) is unchanged; detection without a counterpull is harmless and its removal is a separate change (R3). `
    + `No other entry in this file is changed.`;
  next.notes = typeof next.notes === 'string' && next.notes.length ? `${ next.notes } ${ note }` : note;
  return { next, version_from: from, version_to: to, removed_entries: removed, modules_before: before, modules_after: next.modules.length, co_load_before: coLoadBefore, co_load_after: coLoadAfter, note };
}

/**
 * Serialise the way the file is laid out now: its indent (the first indented
 * line's leading whitespace, default two spaces), its line ending, and whether
 * it ends in a newline. Says whether the original was already in that form,
 * so a reader knows when untouched entries were re-laid out.
 */
export function serialiseLike( obj, raw ) {
  const crlf = raw.includes( '\r\n' );
  const m = /\n([ \t]+)\S/.exec( raw );
  const indent = m ? m[ 1 ] : '  ';
  const trailing = /\r?\n$/.test( raw );
  const lay = ( o ) => {
    let t = JSON.stringify( o, null, indent );
    if ( crlf ) t = t.replace( /\n/g, '\r\n' );
    return trailing ? t + ( crlf ? '\r\n' : '\n' ) : t;
  };
  let formattingPreserved = false;
  try { formattingPreserved = lay( JSON.parse( raw ) ) === raw; } catch { formattingPreserved = false; }
  return { text: lay( obj ), indent: JSON.stringify( indent ), line_ending: crlf ? 'CRLF' : 'LF', trailing_newline: trailing, formatting_preserved_for_untouched_entries: formattingPreserved };
}

/** Write durably: temp file in the same directory, fsync, rename. */
export function writeAtomic( path, text ) {
  const tmp = join( dirname( path ), `.${ basename( path ) }.tmp-${ randomUUID() }` );
  const fd = openSync( tmp, 'w' );
  try { writeSync( fd, text ); fsyncSync( fd ); } finally { closeSync( fd ); }
  renameSync( tmp, path );
}

/** D4: every module loaded before loads after, except the removed id. Pure. */
export function judgeCompiles( before, after, id ) {
  const failures = [];
  const added = [];
  for ( let i = 0; i < before.length; i++ ) {
    const b = new Set( before[ i ].loaded );
    const a = new Set( ( after[ i ] || { loaded: [] } ).loaded );
    const lost = [ ...b ].filter( ( x ) => x !== id && ! a.has( x ) );
    if ( lost.length ) failures.push( { query: before[ i ].query, lost } );
    if ( a.has( id ) ) failures.push( { query: before[ i ].query, still_loaded: id } );
    const gained = [ ...a ].filter( ( x ) => ! b.has( x ) );
    if ( gained.length ) added.push( { query: before[ i ].query, gained } );
  }
  return { pass: failures.length === 0, failures, added,
    rule: 'every module a compile loaded before loads after, except the removed id, which no compile loads after; modules gained (budget given back) are listed, not failed' };
}

/** The module file's facts on the volume, for R4 and step (c). */
export function fileFactsFor( avaDir, entry ) {
  if ( ! entry || ! entry.path ) return null;
  const full = join( avaDir, entry.path );
  if ( ! existsSync( full ) ) return { path: entry.path, present: false };
  const bytes = readFileSync( full );
  const text = bytes.toString( 'utf8' );
  return { path: entry.path, present: true, bytes: bytes.length, lines: text ? text.split( '\n' ).length : 0, sha256: sha256( bytes ) };
}

async function main( argv ) {
  const arg = ( name ) => { const i = argv.indexOf( name ); return i >= 0 && i + 1 < argv.length ? argv[ i + 1 ] : null; };
  const flag = ( name ) => argv.includes( name );
  const usage = 'usage: node scripts/wo-2026-12-13-01-remove-module.mjs [--volume AVA_DIR] [--id ID] [--holder ID] [--keyword WORD] [--authorised-by NAME] [--quote TEXT] [--decided YYYY-MM-DD] [--expected-sha256 HEX] [--skip-compile] [--apply] [--json out.json]';
  if ( flag( '--help' ) ) { console.log( usage ); return 0; }

  const SM = await import( '../src/tools/skill-modular.js' );
  const MF = await import( '../src/tools/manifest-fragments.js' );
  const FILES = await import( '../src/tools/module-files.js' );
  const GATE = await import( './mandatory-load-gate.mjs' );
  const LC = await import( './wo-2026-12-12-06-live-check.mjs' );

  const opts = {
    id: arg( '--id' ) || DEFAULTS.id,
    holder: arg( '--holder' ) || DEFAULTS.holder,
    keyword: arg( '--keyword' ) || DEFAULTS.keyword,
    authorisedBy: arg( '--authorised-by' ) || DEFAULTS.authorisedBy,
    quote: arg( '--quote' ) || DEFAULTS.quote,
    decided: arg( '--decided' ) || DEFAULTS.decided,
    order: DEFAULTS.order,
    appliedOn: new Date().toISOString().slice( 0, 10 ),
  };
  const expectedSha = ( arg( '--expected-sha256' ) || DEFAULTS.expectedSha256 ).toLowerCase();
  if ( ! /^[a-z0-9][a-z0-9_-]*$/i.test( opts.id ) || ! /^[a-z0-9][a-z0-9_-]*$/i.test( opts.holder ) ) { console.error( `--id and --holder must be module ids\n${ usage }` ); return 2; }
  if ( ! /^\d{4}-\d{2}-\d{2}$/.test( opts.decided ) ) { console.error( `--decided must be YYYY-MM-DD\n${ usage }` ); return 2; }
  const avaDir = resolve( arg( '--volume' ) || SM.getModularPaths().avaDir );
  if ( ! existsSync( avaDir ) || ! statSync( avaDir ).isDirectory() || ! existsSync( join( avaDir, 'MANIFEST.json' ) ) ) { console.error( `${ avaDir } is not an ava directory with a MANIFEST.json\n${ usage }` ); return 2; }
  const apply = flag( '--apply' );
  const report = { order: DEFAULTS.order, volume: avaDir, mode: apply ? 'apply' : 'dry_run', options: opts };
  const finish = ( code ) => {
    report.exit = code;
    const out = arg( '--json' );
    if ( out ) writeFileSync( out, JSON.stringify( report, null, 2 ) + '\n' );
    console.log( JSON.stringify( report, null, 2 ) );
    return code;
  };

  // Falsifier, second assumption: the live file is read before it is written.
  const appendPath = join( avaDir, 'MANIFEST_APPEND.json' );
  const sources = readSources( avaDir );
  const appendSrc = sources.find( ( s ) => s.file === 'MANIFEST_APPEND.json' );
  if ( ! appendSrc || appendSrc.json === null ) {
    report.verdict = `R1(a) does not proceed: the live MANIFEST_APPEND.json is ${ appendSrc ? appendSrc.status : 'absent' }. Nothing was written.`;
    return finish( 3 );
  }
  report.append_read = { path: appendPath, sha256: sha256( Buffer.from( appendSrc.raw, 'utf8' ) ), bytes: Buffer.byteLength( appendSrc.raw ), version: appendSrc.json.manifest_append_version ?? null, modules: ( appendSrc.json.modules || [] ).length };

  // R2 and the first falsifier assumption.
  const refs = deriveReferenceSet( sources, opts );
  report.r2_reference_set = refs;
  const entry = ( appendSrc.json.modules || [] ).find( ( m ) => m && String( m.id ) === opts.id ) || null;
  report.r4_file = fileFactsFor( avaDir, entry || { path: `modules/meta/${ opts.id }.md` } );
  if ( report.r4_file && report.r4_file.present ) report.r4_file.matches_order_sha256 = report.r4_file.sha256 === expectedSha;

  if ( refs.registration_in_append === 0 && refs.holder_co_load_in_append === 0 && refs.third_references.length === 0 ) {
    report.verdict = `${ opts.id } has no registration and no co_load reference left: steps (a) and (b) are already in place. Nothing was written.`;
    report.next_step_c = stepC( report.r4_file, opts, expectedSha );
    return finish( 0 );
  }
  if ( refs.third_references.length || refs.unreadable.length ) {
    report.verdict = `Falsifier: R1 is incomplete. ${ refs.third_references.length } reference(s) the plan does not remove${ refs.unreadable.length ? ` and ${ refs.unreadable.length } unreadable source(s)` : '' }. Nothing was written.`;
    return finish( 4 );
  }

  let plan;
  try {
    plan = planAppend( appendSrc.json, { ...opts, fileFacts: report.r4_file && report.r4_file.present ? report.r4_file : null } );
  } catch ( e ) {
    report.verdict = `R1(a) does not proceed: ${ e.message }. Nothing was written.`;
    return finish( 3 );
  }
  const laid = serialiseLike( plan.next, appendSrc.raw );
  report.plan = { version_from: plan.version_from, version_to: plan.version_to, modules_before: plan.modules_before, modules_after: plan.modules_after,
    removed_entries: plan.removed_entries, co_load_before: plan.co_load_before, co_load_after: plan.co_load_after, note_appended: plan.note,
    layout: { indent: laid.indent, line_ending: laid.line_ending, trailing_newline: laid.trailing_newline, formatting_preserved_for_untouched_entries: laid.formatting_preserved_for_untouched_entries } };

  // R4: the guaranteed set, before and after, measured from the files.
  const pathsBase = SM.getModularPaths();
  const paths = LC.pathsFor( pathsBase, avaDir );
  const merge = ( appendObj ) => {
    const base = MF.loadMergedManifest( paths, ( p, fb ) => {
      if ( p === paths.manifestAppendFile ) return structuredClone( appendObj );
      try { return JSON.parse( readFileSync( p, 'utf8' ) ); } catch { return fb; }
    }, { quiet: true } );
    return base.manifest;
  };
  const gBefore = LC.measureGuaranteed( avaDir, merge( appendSrc.json ), FILES.resolveModulePath, paths, 'always_load_or_mandatory' );
  const gAfter = LC.measureGuaranteed( avaDir, merge( plan.next ), FILES.resolveModulePath, paths, 'always_load_or_mandatory' );
  report.r4_guaranteed_set = {
    before: { summary: gBefore.summary, modules: gBefore.modules, module_lines: gBefore.module_lines, module_bytes: gBefore.module_bytes, aggregate_bytes: gBefore.aggregate_bytes, estimated_tokens: gBefore.estimated_tokens, unmeasured: gBefore.unmeasured },
    after: { summary: gAfter.summary, modules: gAfter.modules, module_lines: gAfter.module_lines, module_bytes: gAfter.module_bytes, aggregate_bytes: gAfter.aggregate_bytes, estimated_tokens: gAfter.estimated_tokens, unmeasured: gAfter.unmeasured },
    given_back: { modules: gBefore.modules - gAfter.modules, lines: gBefore.module_lines - gAfter.module_lines, bytes: gBefore.module_bytes - gAfter.module_bytes, estimated_tokens: gBefore.estimated_tokens - gAfter.estimated_tokens },
    // CHANGED 13.60.0 (WORK-ORDER-2026-12-14-01 R10): token_ceiling removed;
    // measureGuaranteed no longer reports an always-load ceiling.
  };

  // D4: compile before and after on a temporary copy of the volume.
  if ( flag( '--skip-compile' ) ) {
    report.d4_compile = { ran: false, why: '--skip-compile was given; D4 is not measured by this run' };
  } else {
    const queries = [ ...GATE.DEFAULT_QUERIES, `[TENAX-PROVIDER: ${ opts.keyword }] good morning, can you check the tool routing for me` ];
    const before = await GATE.compileQueries( { compile: SM.handleSkillCompile, append: appendSrc.json, volume: avaDir, queries } );
    const after = await GATE.compileQueries( { compile: SM.handleSkillCompile, append: plan.next, volume: avaDir, queries } );
    const judged = judgeCompiles( before, after, opts.id );
    report.d4_compile = { ran: true, budget: ( JSON.parse( readFileSync( join( avaDir, 'MANIFEST.json' ), 'utf8' ) ).budget ) || null,
      queries, before: before.map( ( r ) => ( { query: r.query, loaded: r.loaded } ) ), after: after.map( ( r ) => ( { query: r.query, loaded: r.loaded } ) ), ...judged };
    if ( ! judged.pass ) {
      report.verdict = 'D4 failed: a compile after the change does not load everything it loaded before, minus the removed id. Nothing was written.';
      return finish( 5 );
    }
  }

  if ( ! apply ) {
    report.verdict = 'Dry run: the reference set is the two expected references and the plan removes both. Run again with --apply to write MANIFEST_APPEND.json.';
    report.next_step_c = stepC( report.r4_file, opts, expectedSha );
    return finish( 0 );
  }

  // Apply: back up, write atomically, verify, re-search.
  const backup = `${ appendPath }.bak-${ DEFAULTS.order.toLowerCase() }-${ new Date().toISOString().replace( /[:.]/g, '-' ) }`;
  copyFileSync( appendPath, backup );
  if ( sha256( readFileSync( backup ) ) !== report.append_read.sha256 ) {
    report.verdict = 'The live MANIFEST_APPEND.json changed while this ran (its backup does not match what was read). Nothing was written.';
    return finish( 3 );
  }
  writeAtomic( appendPath, laid.text );
  const written = readFileSync( appendPath, 'utf8' );
  let ok = written === laid.text;
  try { ok = ok && isDeepStrictEqual( JSON.parse( written ), plan.next ); } catch { ok = false; }
  const recheck = deriveReferenceSet( readSources( avaDir ), opts );
  ok = ok && recheck.registration_in_append === 0 && recheck.holder_co_load_in_append === 0 && recheck.third_references.length === 0;
  report.applied = { backup, written_sha256: sha256( Buffer.from( written, 'utf8' ) ), verified: ok,
    remaining_id_hits: recheck.id_hits.map( ( h ) => ( { file: h.file, pointer: h.pointer, class: h.class } ) ) };
  if ( ! ok ) {
    copyFileSync( backup, appendPath );
    report.verdict = 'The written file did not verify; the original was put back from the backup.';
    return finish( 6 );
  }
  report.verdict = `Steps (a) and (b) applied: MANIFEST_APPEND.json is ${ plan.version_to }, ${ opts.id } has no registration and no co_load. The only remaining mentions are the history notes. Step (c) follows.`;
  report.next_step_c = stepC( report.r4_file, opts, expectedSha );
  return finish( 0 );
}

/** The module_delete calls for step (c), dry run first. */
function stepC( file, opts, expectedSha ) {
  if ( ! file || ! file.present ) return { note: 'The module file is not on the volume at its registered path; step (c) has nothing to quarantine. Check skill_audit for other copies.' };
  const reason = `${ DEFAULTS.order } R1(c): ${ opts.id } removed, decided ${ opts.decided } by ${ opts.authorisedBy }: "${ opts.quote }"`;
  return {
    hash_on_volume: file.sha256,
    order_hash: expectedSha,
    hash_matches_order: file.sha256 === expectedSha,
    note: file.sha256 === expectedSha ? 'The file on the volume is the file the order measured.' : 'The file on the volume is NOT the file the order measured: read it again before quarantining, and pass the hash you read.',
    dry_run: { tool: 'module_delete', args: { file: file.path, expected_sha256: file.sha256, reason, dry_run: true } },
    confirmed: { tool: 'module_delete', args: { file: file.path, expected_sha256: file.sha256, reason, confirm: true, dry_run: false } },
  };
}

if ( process.argv[ 1 ] && fileURLToPath( import.meta.url ) === resolve( process.argv[ 1 ] ) ) {
  main( process.argv.slice( 2 ) ).then( ( code ) => { process.exitCode = code; }, ( err ) => { console.error( err && err.stack || String( err ) ); process.exitCode = 1; } );
}
