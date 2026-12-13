#!/usr/bin/env node
/**
 * scripts/wo-2026-12-13-02-entry-update.mjs   (claude-connector v13.58.0, WORK-ORDER-2026-12-13-02 R1, R2, R3, Part G)
 *
 * Makes the selfgov-self-calibration entry in MANIFEST_APPEND.json follow the
 * module body Ava rewrote on the volume at Brian's direction:
 *
 *   "9: selfgov-self-calibration - please make the required edits"
 *
 * Three fields of that one entry change, and nothing else in the file:
 *
 *   version              1.0.0 -> the body's frontmatter version (1.1.0)
 *   line_count_estimate  65    -> the body's line count, measured from the
 *                                 file here (57), never written from
 *                                 expectation
 *   summary              the clause "adaptive activation (always-on vs
 *                        stakes-triggered)" is replaced by one stating the
 *                        split: guaranteed every session, the activation
 *                        condition deciding which responses the audit fires
 *                        on. The rest of the summary is kept.
 *
 * plus manifest_append_version (one minor version) and a dated note quoting
 * Brian's sentence word for word. triggers, path, category, mandatory, tags
 * and adjacency are not touched, and always_load is not added.
 *
 * The module body is read, never written (R3, Prohibition 5): its sha256 is
 * taken before anything and again after the write, and they must agree.
 *
 * Before anything is written:
 *
 *   G (second falsifier)  The live MANIFEST_APPEND.json must be read and must
 *                         parse. If not, nothing proceeds (exit 3).
 *   State                 The entry must be exactly in the state the order
 *                         describes (1.0.0, 65, the old clause once), or
 *                         exactly in the finished state (exit 0, nothing to
 *                         do). Anything else is a third state and is refused
 *                         (exit 3): a version that moves while a summary does
 *                         not is not a repair.
 *   Body (C5)             The file at the entry's path must read frontmatter
 *                         version 1.1.0 and 57 lines (the order's figures),
 *                         else exit 5 with what was measured.
 *   G (first falsifier)   The id is searched (whole token) across
 *                         MANIFEST.json, MANIFEST_APPEND.json, every fragment,
 *                         DISPATCH_RULES.json and CORE.md, and separately the
 *                         phrase "stakes-triggered". Every hit that is not this
 *                         registration is named. A registration of the id
 *                         anywhere else is refused (exit 4): MANIFEST.json and
 *                         fragments are merged first, so the compile would read
 *                         that entry and this edit would change nothing it
 *                         sees. Any other reference (a co_load, a learned
 *                         linkage, a dispatch rule, CORE.md) is reported and
 *                         stops the write (exit 4) until it has been read and
 *                         --accept-references is passed; none is edited.
 *
 * Dry run by default. --apply copies the original beside it, writes
 * atomically (temp, fsync, rename), re-reads, checks it parses to exactly the
 * planned object and that every other entry is unchanged (C4), re-checks the
 * body's hash, and restores the backup if any check fails (exit 6).
 *
 *   node scripts/wo-2026-12-13-02-entry-update.mjs [--volume /data/skill/ava] \
 *     [--accept-references] [--apply] [--json out.json]
 *
 * Exit: 0 planned, applied, or already done; 2 bad input; 3 the live file is
 * unreadable, the entry is missing or in a third state, or its version
 * cannot be bumped; 4 a reference the edit does not reach (see above); 5 the
 * body is not the body the order describes; 6 the write did not verify and
 * was restored.
 */

import { readFileSync, existsSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readSources, deriveReferenceSet, bumpVersion, serialiseLike, writeAtomic, fileFactsFor } from './wo-2026-12-13-01-remove-module.mjs';

export const ORDER = 'WORK-ORDER-2026-12-13-02';
export const ID = 'selfgov-self-calibration';
export const QUOTE = '9: selfgov-self-calibration - please make the required edits';
export const OLD_CLAUSE = 'adaptive activation (always-on vs stakes-triggered)';
export const NEW_CLAUSE = 'guaranteed every session (mandatory: true), with its activation condition deciding which responses the audit fires on, not whether the module is present';
export const BEFORE = Object.freeze( { version: '1.0.0', line_count_estimate: 65 } );
export const BODY = Object.freeze( { version: '1.1.0', lines: 57 } );
export const CHANGED_KEYS = Object.freeze( [ 'version', 'line_count_estimate', 'summary' ] );

const sha256 = ( b ) => createHash( 'sha256' ).update( b ).digest( 'hex' );

/**
 * The body as the volume holds it: hash, bytes, lines (split on newline, as
 * module_write and the compile count) and frontmatter version. Read only.
 */
export function measureBody( avaDir, entry, parseModuleFrontmatter ) {
  const facts = fileFactsFor( avaDir, entry );
  if ( ! facts || ! facts.present ) return { present: false, path: entry && entry.path };
  const text = readFileSync( join( avaDir, entry.path ), 'utf8' );
  return { ...facts, version: parseModuleFrontmatter( text ).version || null };
}

/**
 * Where the entry stands. Pure.
 * @returns {'before'|'done'|'third'} and the fields read.
 */
export function entryState( entry, measuredLines ) {
  const fields = { version: entry.version, line_count_estimate: entry.line_count_estimate, summary: entry.summary };
  const summary = typeof entry.summary === 'string' ? entry.summary : '';
  const oldTimes = summary.split( OLD_CLAUSE ).length - 1;
  if ( entry.version === BEFORE.version && entry.line_count_estimate === BEFORE.line_count_estimate && oldTimes === 1 ) return { state: 'before', fields };
  if ( entry.version === BODY.version && entry.line_count_estimate === measuredLines && oldTimes === 0 && summary.includes( NEW_CLAUSE ) ) return { state: 'done', fields };
  return { state: 'third', fields, old_clause_occurrences: oldTimes };
}

/**
 * The planned file: a deep copy with three fields of one entry changed, the
 * version bumped and the note appended. Pure. Throws when the version cannot
 * be bumped.
 */
export function planEntryUpdate( append, { index, body, appliedOn } ) {
  const next = structuredClone( append );
  const e = next.modules[ index ];
  e.version = body.version;
  e.line_count_estimate = body.lines;
  e.summary = e.summary.replace( OLD_CLAUSE, NEW_CLAUSE );
  const from = next.manifest_append_version;
  const to = bumpVersion( from );
  if ( ! to ) throw new Error( `manifest_append_version is ${ JSON.stringify( from ) }, not major.minor; refusing to guess the next version` );
  next.manifest_append_version = to;
  const note = `${ appliedOn } (v${ to }, ${ ORDER } R1, R2): ${ ID } follows its module body. Brian's instruction, verbatim: "${ QUOTE }". `
    + `Ava rewrote the body on the volume (frontmatter version ${ body.version }, ${ body.lines } lines measured from the file, sha256 ${ body.sha256 }); `
    + `it now separates load from firing: the module is present every session because mandatory: true says so, and its activation condition governs which responses the audit fires on. `
    + `This entry's version moves from ${ BEFORE.version } to ${ body.version }, line_count_estimate from ${ BEFORE.line_count_estimate } to ${ body.lines } (the measured file), `
    + `and the summary's clause "${ OLD_CLAUSE }" becomes "${ NEW_CLAUSE }". `
    + 'triggers, path, category, mandatory, tags and adjacency are unchanged, always_load is not added, and no other entry in this file is changed. '
    + 'The instruction authorises this module body and this entry, and no other entry.';
  next.notes = typeof next.notes === 'string' && next.notes.length ? `${ next.notes } ${ note }` : note;
  return { next, version_from: from, version_to: to, note };
}

/**
 * C4: every entry and every top-level key compared, not the byte count. Pure.
 * @returns {{ ok:boolean, changed_entries:Array, changed_top_level:string[], problems:string[] }}
 */
export function diffEntries( before, after, { id = ID, allowedKeys = CHANGED_KEYS } = {} ) {
  const problems = [];
  const changed = [];
  const a = before.modules || [];
  const b = after.modules || [];
  if ( a.length !== b.length ) problems.push( `module count ${ a.length } became ${ b.length }` );
  for ( let i = 0; i < Math.max( a.length, b.length ); i++ ) {
    if ( isDeepStrictEqual( a[ i ], b[ i ] ) ) continue;
    const x = a[ i ] || {}; const y = b[ i ] || {};
    const keys = [ ...new Set( [ ...Object.keys( x ), ...Object.keys( y ) ] ) ].filter( ( k ) => ! isDeepStrictEqual( x[ k ], y[ k ] ) );
    changed.push( { index: i, id: y.id || x.id, keys } );
    if ( String( x.id ) !== id || String( y.id ) !== id ) problems.push( `entry ${ i } (${ y.id || x.id }) changed` );
    else if ( keys.some( ( k ) => ! allowedKeys.includes( k ) ) ) problems.push( `${ id } changed ${ keys.filter( ( k ) => ! allowedKeys.includes( k ) ).join( ', ' ) }` );
  }
  const top = [ ...new Set( [ ...Object.keys( before ), ...Object.keys( after ) ] ) ].filter( ( k ) => k !== 'modules' && ! isDeepStrictEqual( before[ k ], after[ k ] ) );
  for ( const k of top ) if ( ! [ 'manifest_append_version', 'notes' ].includes( k ) ) problems.push( `top-level ${ k } changed` );
  return { ok: problems.length === 0, changed_entries: changed, changed_top_level: top, problems };
}

async function main( argv ) {
  const arg = ( n ) => { const i = argv.indexOf( n ); return i >= 0 && i + 1 < argv.length ? argv[ i + 1 ] : null; };
  const flag = ( n ) => argv.includes( n );
  const usage = 'usage: node scripts/wo-2026-12-13-02-entry-update.mjs [--volume AVA_DIR] [--accept-references] [--apply] [--json out.json]';
  if ( flag( '--help' ) ) { console.log( usage ); return 0; }
  const SM = await import( '../src/tools/skill-modular.js' );
  const MF = await import( '../src/tools/manifest-fragments.js' );
  const avaDir = resolve( arg( '--volume' ) || SM.getModularPaths().avaDir );
  if ( ! existsSync( avaDir ) || ! statSync( avaDir ).isDirectory() || ! existsSync( join( avaDir, 'MANIFEST.json' ) ) ) { console.error( `${ avaDir } is not an ava directory with a MANIFEST.json\n${ usage }` ); return 2; }
  const apply = flag( '--apply' );
  const report = { order: ORDER, volume: avaDir, mode: apply ? 'apply' : 'dry_run', instruction_quoted: QUOTE };
  const finish = ( code ) => {
    report.exit = code;
    const out = arg( '--json' );
    if ( out ) writeFileSync( out, JSON.stringify( report, null, 2 ) + '\n' );
    console.log( JSON.stringify( report, null, 2 ) );
    return code;
  };

  // Second falsifier: read before write.
  const appendPath = join( avaDir, 'MANIFEST_APPEND.json' );
  const sources = readSources( avaDir );
  const appendSrc = sources.find( ( s ) => s.file === 'MANIFEST_APPEND.json' );
  if ( ! appendSrc || appendSrc.json === null ) {
    report.verdict = `R1 does not proceed: the live MANIFEST_APPEND.json is ${ appendSrc ? appendSrc.status : 'absent' }. Nothing was written.`;
    return finish( 3 );
  }
  report.append_read = { sha256: sha256( Buffer.from( appendSrc.raw, 'utf8' ) ), bytes: Buffer.byteLength( appendSrc.raw ), version: appendSrc.json.manifest_append_version ?? null, modules: ( appendSrc.json.modules || [] ).length };
  const modules = Array.isArray( appendSrc.json.modules ) ? appendSrc.json.modules : [];
  const hits = modules.map( ( m, i ) => [ i, m ] ).filter( ( [ , m ] ) => m && String( m.id ) === ID );
  if ( hits.length !== 1 ) {
    report.verdict = `R1 does not proceed: MANIFEST_APPEND.json registers ${ ID } ${ hits.length } time(s), not once. Nothing was written.`;
    return finish( 3 );
  }
  const [ index, entry ] = hits[ 0 ];

  // C5, before: the body, read only.
  const body = measureBody( avaDir, entry, MF.parseModuleFrontmatter );
  report.body_before = body;
  if ( ! body.present || body.version !== BODY.version || body.lines !== BODY.lines ) {
    report.verdict = `The body is not the one the order describes (frontmatter ${ BODY.version }, ${ BODY.lines } lines): measured ${ body.present ? `version ${ body.version }, ${ body.lines } lines` : 'no file at the entry\'s path' }. `
      + 'The entry is not written from expectation, and the body is not touched (R3). Nothing was written.';
    return finish( 5 );
  }

  // Where the entry stands.
  const st = entryState( entry, body.lines );
  report.entry_before = { index, ...st.fields, mandatory: entry.mandatory === true, always_load: entry.always_load === true };
  if ( st.state === 'done' ) {
    report.verdict = `${ ID } already reads version ${ BODY.version }, ${ body.lines } lines and the new clause. Nothing was written.`;
    return finish( 0 );
  }
  if ( st.state === 'third' ) {
    report.verdict = `The entry is in neither the state the order describes (version ${ BEFORE.version }, line_count_estimate ${ BEFORE.line_count_estimate }, the old clause once) nor the finished one. `
      + 'Writing over it would make a third state. Nothing was written.';
    return finish( 3 );
  }

  // First falsifier: every place the id or the old phrase appears.
  const refs = deriveReferenceSet( sources, { id: ID, holder: '', keyword: 'stakes-triggered' } );
  const elsewhere = refs.third_references.filter( ( t ) => /^a registration outside|^more than one registration/.test( t.why ) );
  const other = refs.third_references.filter( ( t ) => ! elsewhere.includes( t ) ).map( ( t ) => ( { ...t, why: 'names the id outside its registration; reported, not edited by this script' } ) );
  const phraseOutside = refs.keyword_triggers.concat( refs.keyword_other_mentions ).filter( ( h ) => ! ( h.file === 'MANIFEST_APPEND.json' && h.entry_id === ID ) && h.pointer !== '/notes' );
  report.g_reference_set = {
    searched: refs.searched,
    not_the_registration: refs.id_hits.filter( ( h ) => h.class !== 'registration' ).map( ( h ) => ( { file: h.file, pointer: h.pointer || null, line: h.line || null, class: h.class, value: h.value || h.text } ) ),
    registrations_elsewhere: elsewhere,
    other_references: other,
    old_phrase_outside_this_entry: phraseOutside,
  };
  if ( refs.unreadable.length ) {
    report.verdict = `The search is incomplete: ${ refs.unreadable.map( ( u ) => `${ u.file } (${ u.status })` ).join( ', ' ) }. Nothing was written.`;
    return finish( 4 );
  }
  if ( elsewhere.length ) {
    report.verdict = `${ ID } is also registered outside MANIFEST_APPEND.json. MANIFEST.json and the fragments are merged first, so the compile reads that entry and this edit would change nothing it sees. Nothing was written.`;
    return finish( 4 );
  }
  if ( ( other.length || phraseOutside.length ) && ! flag( '--accept-references' ) ) {
    report.verdict = `${ other.length + phraseOutside.length } place(s) besides this registration name the id or the old phrase (g_reference_set). Read them; none is edited here. Run again with --accept-references to write the entry. Nothing was written.`;
    return finish( 4 );
  }

  let plan;
  try { plan = planEntryUpdate( appendSrc.json, { index, body, appliedOn: new Date().toISOString().slice( 0, 10 ) } ); } catch ( e ) {
    report.verdict = `R1 does not proceed: ${ e.message }. Nothing was written.`;
    return finish( 3 );
  }
  const diff = diffEntries( appendSrc.json, plan.next );
  const laid = serialiseLike( plan.next, appendSrc.raw );
  report.plan = { version_from: plan.version_from, version_to: plan.version_to, entry_after: { version: plan.next.modules[ index ].version, line_count_estimate: plan.next.modules[ index ].line_count_estimate, summary: plan.next.modules[ index ].summary },
    note_appended: plan.note, c4_diff: diff, layout: { indent: laid.indent, line_ending: laid.line_ending, trailing_newline: laid.trailing_newline, formatting_preserved_for_untouched_entries: laid.formatting_preserved_for_untouched_entries } };
  if ( ! diff.ok ) {
    report.verdict = `The plan changes more than the three fields: ${ diff.problems.join( '; ' ) }. Nothing was written.`;
    return finish( 3 );
  }
  if ( ! apply ) {
    report.verdict = 'Dry run: the entry is in the state the order describes, the body is v1.1.0 at 57 lines, and the plan changes three fields of one entry. Run again with --apply to write.';
    return finish( 0 );
  }

  const backup = `${ appendPath }.bak-${ ORDER.toLowerCase() }-${ new Date().toISOString().replace( /[:.]/g, '-' ) }`;
  copyFileSync( appendPath, backup );
  if ( sha256( readFileSync( backup ) ) !== report.append_read.sha256 ) {
    report.verdict = 'The live MANIFEST_APPEND.json changed while this ran (its backup does not match what was read). Nothing was written.';
    return finish( 3 );
  }
  writeAtomic( appendPath, laid.text );
  const written = readFileSync( appendPath, 'utf8' );
  let parsed = null;
  try { parsed = JSON.parse( written ); } catch { parsed = null; }
  const recheck = parsed ? diffEntries( appendSrc.json, parsed ) : { ok: false, problems: [ 'the written file does not parse' ] };
  const bodyAfter = measureBody( avaDir, entry, MF.parseModuleFrontmatter );
  const ok = written === laid.text && parsed !== null && isDeepStrictEqual( parsed, plan.next ) && recheck.ok && bodyAfter.sha256 === body.sha256;
  report.applied = { backup, written_sha256: sha256( Buffer.from( written, 'utf8' ) ), verified: ok, c4_diff: recheck,
    c5_body: { sha256_before: body.sha256, sha256_after: bodyAfter.sha256, unchanged: bodyAfter.sha256 === body.sha256 } };
  if ( ! ok ) {
    copyFileSync( backup, appendPath );
    report.verdict = 'The written file did not verify; the original was put back from the backup.';
    return finish( 6 );
  }
  report.verdict = `Applied: MANIFEST_APPEND.json is ${ plan.version_to }; ${ ID } reads version ${ body.version }, ${ body.lines } lines and the new clause; no other entry changed; the body is unchanged.`;
  return finish( 0 );
}

if ( process.argv[ 1 ] && fileURLToPath( import.meta.url ) === resolve( process.argv[ 1 ] ) ) {
  main( process.argv.slice( 2 ) ).then( ( code ) => { process.exitCode = code; }, ( err ) => { console.error( err && err.stack || String( err ) ); process.exitCode = 1; } );
}
