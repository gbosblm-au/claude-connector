#!/usr/bin/env node
/**
 * scripts/wo-2026-12-14-06-tool-surface-search.mjs   (claude-connector v13.68.0; v13.69.0 readings)
 *
 * WORK-ORDER-2026-12-14-06 R1 and C1: a derived search over the connector's
 * whole tool registry, so the set of tools that touch the module tree is read
 * from the code rather than from a list anybody remembers. Read only.
 *
 * THE REGISTRY
 *   Every `case "<tool>":` label of dispatchToolCallCore (src/server-http.js),
 *   plus every name in MEMORY_TOOL_NAMES (src/tools-memory/index.js), which the
 *   switch's default branch routes to dispatchMemoryTool. Those are all the
 *   names a caller can dispatch; a name in neither answers "Unknown tool".
 *
 * THE MODULE TREE
 *   What the functions below build paths to, each read at source:
 *     getSkillPaths          src/tools/skill.js         SKILL.md, versions/, SKILL_PENDING.md,
 *                                                       SKILL_ADDITIONS.md, skill_history.json
 *     getModularPaths        src/tools/skill-modular.js CORE.md, PERSONALITY.md, MANIFEST.json,
 *                                                       MANIFEST_APPEND.json, DISPATCH_RULES.json, modules/
 *     modularPathsForAvaDir  src/tools/module-files.js  the same, for another ava directory
 *     moduleFilePaths        src/tools/module-files.js  modules/, quarantine/modules/, the event log
 *     fragmentsDirFor        src/tools/manifest-fragments.js  references/manifest/ (registrations)
 *     getContentPaths        src/tools/skill-content.js modules/ and references/, which holds
 *                                                       references/manifest/
 *   plus, as a backstop for code that spells a path out, any function whose
 *   comment-free, regex-free source names modules/, MANIFEST(_APPEND).json,
 *   CORE.md, DISPATCH_RULES, a "quarantine" or "manifest" path segment, or a
 *   SKILL.md path other than the '/data/skill/SKILL.md' environment default.
 *
 * THE SEARCH
 *   Functions are indexed over src/ (tests excluded): declarations, const/let
 *   arrow and function expressions, and class or object methods. A function's
 *   edges are every name it mentions that is an indexed function (a member
 *   access `.name` may be any indexed function of that name). A name shared
 *   by several functions links to all of them, so the search over-approximates:
 *   it can name a tool that does not touch the tree (every such tool is read
 *   and recorded as none below), and it does not miss one through an
 *   unresolved name. A tool is a CANDIDATE when a function reachable from its
 *   case touches the tree.
 *
 * WHAT A STATIC SEARCH CANNOT SEE
 *   A tool that runs code the caller wrote. script_execute runs a .py from the
 *   scripts directory, which script_write writes; the renderers and the code
 *   validators run scripts from the same directory. What that code does is not
 *   in the connector's source, so no search over the source can classify it.
 *   Those tools are listed in ARBITRARY_CODE with the reading that put them
 *   there, and counted apart from the derivation (C1's "unclassifiable").
 *
 * THE CLASSIFICATION
 *   Each candidate is classified by reading its handler, in CLASSIFICATION.
 *   The search fails (exit 1) when a candidate has no entry (a new tool that
 *   touches the tree has not been classified) or an entry is not a candidate
 *   (the table names a tool the derivation no longer reaches). A tool that is
 *   not a candidate is classified none by the derivation.
 *
 *   node scripts/wo-2026-12-14-06-tool-surface-search.mjs [--root <dir>] [--gateway <dir>] [--json <out.json>]
 *
 *   --gateway <dir>  a Tenax Gateway tree: each tool is marked with whether it
 *                    is in that gateway's CONNECTOR_TOOL_CHAT_WHITELIST and in
 *                    its MODULE_MUTATION_TOOLS (lib/module-mutation-tools.js),
 *                    so the caller path of R3 is read rather than asserted.
 *
 * Exit 0 with the report; 1 when the classification and the derivation
 * disagree or a source file cannot be parsed; 2 on a usage error.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments, blankStrings, sourceFiles } from './wo-2026-12-14-05-compile-caller-search.mjs';

const DEFAULT_ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );

export const CLASSES = Object.freeze( [ 'mutates_modules', 'reads_module_content', 'leaks_module_enumeration', 'none' ] );

/** The functions that build module-tree paths (see the header). */
export const TREE_ROOTS = Object.freeze( [
  'getSkillPaths', 'getModularPaths', 'modularPathsForAvaDir', 'moduleFilePaths', 'fragmentsDirFor', 'getContentPaths',
] );

/** The backstop path patterns, tested on comment-free source with regex literals blanked. */
export const TREE_PATTERNS = Object.freeze( [
  [ /['"`/]modules['"`/]/, 'modules/' ],
  [ /MANIFEST(_APPEND)?\.json/, 'MANIFEST' ],
  [ /['"`](?!\/data\/skill\/SKILL\.md['"`])[^'"`\n]*SKILL\.md/, 'SKILL.md' ],
  [ /CORE\.md/, 'CORE.md' ],
  [ /DISPATCH_RULES/, 'DISPATCH_RULES' ],
  [ /['"`]quarantine['"`]/, 'quarantine/' ],
  [ /['"`]manifest['"`]/, 'references/manifest/' ],
] );

/**
 * Each candidate, classified by reading its handler. `primary` is the most
 * severe class (mutates, then reads content, then enumerates, then none);
 * `also` lists the others the tool carries.
 */
export const CLASSIFICATION = Object.freeze( {
  skill_write: { primary: 'mutates_modules', basis: 'src/tools/skill.js handleSkillWrite: canonicalWrite replaces SKILL.md and archives the previous version.' },
  skill_write_addition: { primary: 'mutates_modules', basis: 'src/tools/skill.js handleSkillWriteAddition: appends to SKILL_ADDITIONS.md and additions_meta.json.' },
  skill_merge_additions: { primary: 'mutates_modules', basis: 'src/tools/skill.js handleSkillMergeAdditions: merges SKILL_ADDITIONS.md into SKILL.md through canonicalWrite.' },
  skill_rollback: { primary: 'mutates_modules', basis: 'src/tools/skill.js handleSkillRollback: replaces SKILL.md with an archived version through canonicalWrite.' },
  module_write: { primary: 'mutates_modules', basis: 'src/tools/skill-content.js handleModuleWrite: writes a file under modules/ and its registration (references/manifest/ fragment).' },
  module_delete: { primary: 'mutates_modules', basis: 'src/tools/module-file-tools.js handleModuleDelete: quarantineModuleFile and purgeQuarantinedFile move or remove module files.' },
  module_restore: { primary: 'mutates_modules', basis: 'src/tools/module-file-tools.js handleModuleRestore: restoreModuleFile moves a quarantined file back under modules/.' },
  dispatch_rule_add: { primary: 'mutates_modules', basis: 'src/tools/skill-modular.js handleDispatchRuleAdd: rewrites DISPATCH_RULES.json, which the compile reads (layer 0 mandatory rules).' },
  reference_write: { primary: 'mutates_modules', basis: 'src/tools/skill-content.js handleReferenceWrite: writes any .md/.txt/.json under references/, including references/manifest/*.json, which loadManifestFragments (src/tools/manifest-fragments.js) reads as module registrations.' },
  // personality_write was mutates_modules in 13.68.0 (it rewrote PERSONALITY.md,
  // then a compile input). Retired in 13.69.0 (WORK-ORDER-2026-12-15-01): it
  // writes nothing and the derivation no longer reaches the tree from it.
  module_read: { primary: 'reads_module_content', basis: 'src/tools/skill-content.js handleModuleRead: returns module bodies by path under modules/.' },
  skill_read: { primary: 'reads_module_content', basis: 'src/tools/skill.js handleSkillRead: returns SKILL.md, SKILL_PENDING.md, SKILL_ADDITIONS.md or an archived version, whole.' },
  skill_consistency_audit: { primary: 'reads_module_content', also: [ 'leaks_module_enumeration' ], basis: 'src/tools/module-consistency.js runConsistencyAudit: findings carry first_differing_line (body text) and every registered id and path.' },
  module_file_events: { primary: 'reads_module_content', also: [ 'leaks_module_enumeration' ], basis: 'src/tools/module-files.js readModuleFileEvents: include_snapshot true returns content_snapshot, the quarantined file\'s body; every event names an id and path.' },
  module_ledger: { primary: 'reads_module_content', also: [ 'leaks_module_enumeration' ], basis: 'src/tools/hermes-admin-tools.js handleModuleLedger: returns the module\'s mutation ledger and its intake record, whose commands_referenced holds command lines taken from the body (src/tools/module-intake.js runIntake).' },
  skill_compile: { primary: 'reads_module_content', basis: 'src/tools/skill-modular.js handleSkillCompile: the compiled skill; filtered by module_access_level since 13.66.0 (filterModuleAccess).', level_applied: true },
  skill_recompile: { primary: 'reads_module_content', basis: 'src/tools/skill-modular.js handleSkillRecompile: the compiled skill; filtered by the call\'s level since 13.66.0 (explicitLoadAccessLevel).', level_applied: true },
  skill_load_specialist: { primary: 'reads_module_content', basis: 'src/tools/skill-modular.js handleSkillLoadSpecialist: one module body; decided by moduleAccessDecision since 13.66.0.', level_applied: true },
  skill_audit: { primary: 'leaks_module_enumeration', basis: 'src/tools/skill.js handleSkillAudit: walks modules/ and returns path, lines, size and mtime per file.' },
  module_resolve: { primary: 'leaks_module_enumeration', basis: 'src/tools/skill-content.js handleModuleResolve: existence, resolved path, size, lines, sha256 and shadow copies for each requested path.' },
  reference_list: { primary: 'leaks_module_enumeration', basis: 'src/tools/skill-content.js handleReferenceList: lists references/, including the references/manifest/ fragment files (one per category).' },
  reference_read: { primary: 'leaks_module_enumeration', basis: 'src/tools/skill-content.js handleReferenceRead: returns any references/ file, including a references/manifest/ fragment (module ids, paths, triggers).' },
  skill_selection_report: { primary: 'leaks_module_enumeration', basis: 'src/tools/selection-telemetry.js selectionReport: the module ids every compile received, with each compile\'s person and session_id, across users.' },
  store_discipline: { primary: 'leaks_module_enumeration', basis: 'src/tools/hermes-admin-tools.js handleStoreDiscipline: list and forensics name refused write targets, modules/ paths among them; declare and release gate writes and change no module.' },
  skill_history: { primary: 'none', basis: 'src/tools/skill.js handleSkillHistory: SKILL.md version metadata (version ids, timestamps, line counts, change summaries); no module id, path or body.' },
  bundle_ingest: { primary: 'none', basis: 'src/tools/bundle-tools.js handleBundleIngest: reached the tree only through a function named walk in another file (a shared name); it reads uploads and writes the bundle store.' },
  archive_list: { primary: 'none', basis: 'src/tools/skill-content.js handleArchiveList: lists archive/ only; no module-tree file is written there (archiveDir is used by the archive tools alone).' },
  archive_read: { primary: 'none', basis: 'src/tools/skill-content.js handleArchiveRead: reads archive/ only.' },
  archive_write: { primary: 'none', basis: 'src/tools/skill-content.js handleArchiveWrite: writes archive/ only.' },
  script_list: { primary: 'none', basis: 'src/tools/skill-content.js handleScriptList: lists scripts/ only.' },
  script_read: { primary: 'none', basis: 'src/tools/skill-content.js handleScriptRead: reads scripts/ only.' },
  script_write: { primary: 'none', basis: 'src/tools/skill-content.js handleScriptWrite: writes scripts/ only. It writes the code ARBITRARY_CODE runs; see there.' },
} );

/**
 * Tools whose effect is code the caller wrote, which no search of the
 * connector's source can classify (C1's unclassifiable set). Read at source.
 */
export const ARBITRARY_CODE = Object.freeze( {
  script_execute: 'src/tools/script-execute.js handleScriptExecute: runs a .py from the scripts directory (SCRIPTS_DIR, default /data/skill/ava/scripts), which script_write writes. src/guards/proc_guard_boot.py interposes on process control only, not on file access, so the script can read and write the whole module tree.',
  document_render: 'src/tools/render-tools.js resolveRenderer/runRenderer: runs document_render.py from scriptsBase(), the directory script_write writes.',
  pdf_render: 'src/tools/render-tools.js: runs convert_docx_to_pdf.py (or docx_to_pdf_faithful.py) from scriptsBase().',
  xlsx_render: 'src/tools/render-tools.js: runs xlsx_render.py from scriptsBase().',
  pptx_render: 'src/tools/render-tools.js: runs pptx_render.py from scriptsBase().',
  xlsx_edit: 'src/tools/edit-tools.js: resolveRenderer/runRenderer from scriptsBase().',
  docx_edit: 'src/tools/edit-tools.js: resolveRenderer/runRenderer from scriptsBase().',
  pptx_edit: 'src/tools/edit-tools.js: resolveRenderer/runRenderer from scriptsBase().',
  homework_render: 'src/tools/homeworkTools.js: runs homework_render.py from SCRIPTS_BASE, the same directory.',
  code_syntax: 'src/tools/validation-tools.js: runRenderer on scripts/code-syntax-check.py under scriptsBase().',
  code_integrity: 'src/tools/validation-tools.js: runRenderer on scripts/code-integrity-check.py under scriptsBase().',
  erp_config_validator: 'src/tools/validation-tools.js: runRenderer on scripts/erp-config-validator.py under scriptsBase().',
} );

const KEYWORDS = new Set( [ 'if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with', 'typeof', 'new', 'await', 'async',
  'else', 'do', 'try', 'finally', 'delete', 'void', 'in', 'of', 'super', 'import', 'export', 'constructor' ] );

/**
 * Replace the body of every regular expression literal with spaces, keeping
 * offsets and newlines. Run on comment-free code with strings intact: the
 * regex-start rule is the one stripComments applies, and string contents are
 * skipped so a slash inside a string is not read as a regex.
 *
 * @param {string} code
 * @returns {string}
 */
export function blankRegexLiterals( code ) {
  const out = code.split( '' );
  let prev = '';
  let i = 0;
  const canStart = () => prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test( prev )
    || /\b(return|typeof|case|in|of|delete|void|throw|new|yield|await)$/.test( code.slice( Math.max( 0, i - 8 ), i ).trimEnd() );
  while ( i < code.length ) {
    const c = code[ i ];
    if ( c === '\'' || c === '"' || c === '`' ) {
      let j = i + 1;
      while ( j < code.length && code[ j ] !== c ) {
        if ( c !== '`' && code[ j ] === '\n' ) break;
        j += code[ j ] === '\\' ? 2 : 1;
      }
      i = j + 1;
      prev = c;
      continue;
    }
    if ( c === '/' && canStart() ) {
      let j = i + 1;
      let inClass = false;
      while ( j < code.length && code[ j ] !== '\n' ) {
        if ( code[ j ] === '\\' ) { j += 2; continue; }
        if ( code[ j ] === '[' ) inClass = true;
        else if ( code[ j ] === ']' ) inClass = false;
        else if ( code[ j ] === '/' && ! inClass ) break;
        j++;
      }
      if ( code[ j ] === '/' ) {
        for ( let k = i + 1; k < j; k++ ) out[ k ] = ' ';
        j++;
        while ( /[a-z]/i.test( code[ j ] || '' ) ) j++;
        i = j;
        prev = '/';
        continue;
      }
    }
    if ( ! /\s/.test( c ) ) prev = c;
    i++;
  }
  return out.join( '' );
}

/**
 * The offset of the bracket that closes the one at `open`, or -1.
 *
 * @param {string} code   strings, comments and regex literals blanked
 * @param {number} open
 * @returns {number}
 */
export function matchClose( code, open ) {
  const o = code[ open ];
  const c = o === '{' ? '}' : o === '(' ? ')' : ']';
  let depth = 0;
  for ( let i = open; i < code.length; i++ ) {
    if ( code[ i ] === o ) depth++;
    else if ( code[ i ] === c ) {
      depth--;
      if ( depth === 0 ) return i;
    }
  }
  return -1;
}

/**
 * The two views of a file: `raw` (comments and regex literals blanked,
 * strings kept, for path patterns) and `code` (strings blanked as well, for
 * structure and names). Offsets are the source's.
 *
 * @param {string} src
 * @returns {{ raw: string, code: string, balanced: boolean }}
 */
export function views( src ) {
  const raw = blankRegexLiterals( stripComments( src ) );
  const code = blankStrings( raw );
  let depth = 0;
  let floor = 0;
  for ( const ch of code ) {
    if ( ch === '{' ) depth++;
    else if ( ch === '}' ) { depth--; if ( depth < floor ) floor = depth; }
  }
  return { raw, code, balanced: depth === 0 && floor === 0 };
}

/**
 * Index every function in the files.
 *
 * @param {string} root
 * @param {string[]} files  absolute paths
 * @returns {{ fns: object[], unbalanced: string[] }}
 */
export function indexFunctions( root, files ) {
  const fns = [];
  const unbalanced = [];
  for ( const f of files ) {
    const v = views( readFileSync( f, 'utf8' ) );
    const rel = relative( root, f ).split( '\\' ).join( '/' );
    if ( ! v.balanced ) { unbalanced.push( rel ); continue; }
    const { raw, code } = v;
    const add = ( name, kind, s, e ) => {
      if ( s < 0 || e < s ) return;
      fns.push( { name, kind, file: rel, raw: raw.slice( s, e + 1 ), code: code.slice( s, e + 1 ) } );
    };
    for ( const m of code.matchAll( /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g ) ) {
      const close = matchClose( code, m.index + m[ 0 ].length - 1 );
      if ( close < 0 ) continue;
      const b = close + 1 + code.slice( close + 1 ).search( /\S/ );
      if ( code[ b ] === '{' ) add( m[ 1 ], 'function', b, matchClose( code, b ) );
    }
    const exprRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b\s*\*?\s*[A-Za-z_$]*\s*(\()|(\()|([A-Za-z_$][\w$]*)\s*=>)/g;
    for ( const m of code.matchAll( exprRe ) ) {
      let i = m.index + m[ 0 ].length;
      if ( m[ 2 ] || m[ 3 ] ) {
        const close = matchClose( code, i - 1 );
        if ( close < 0 ) continue;
        i = close + 1;
        const rest = code.slice( i );
        const arrow = rest.match( /^\s*=>\s*/ );
        if ( m[ 3 ] && ! arrow ) continue;
        i += arrow ? arrow[ 0 ].length : rest.search( /\S/ );
      } else {
        i += code.slice( i ).search( /\S/ );
      }
      if ( code[ i ] === '{' ) { add( m[ 1 ], 'function', i, matchClose( code, i ) ); continue; }
      let depth = 0;
      let j = i;
      for ( ; j < code.length; j++ ) {
        const ch = code[ j ];
        if ( '([{'.includes( ch ) ) depth++;
        else if ( ')]}'.includes( ch ) ) { if ( depth === 0 ) break; depth--; }
        else if ( depth === 0 && ( ch === ';' || ch === ',' ) ) break;
        else if ( depth === 0 && ch === '\n' && ! /^\s*[.?:+\-*/&|]/.test( code.slice( j + 1, j + 40 ) ) ) break;
      }
      add( m[ 1 ], 'function', i, j - 1 );
    }
    for ( const m of code.matchAll( /(?<=[{};,\n]\s*)(?:(?:static|async|get|set)\s+)*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g ) ) {
      if ( KEYWORDS.has( m[ 1 ] ) ) continue;
      const close = matchClose( code, m.index + m[ 0 ].length - 1 );
      if ( close < 0 ) continue;
      const b = close + 1 + code.slice( close + 1 ).search( /\S/ );
      if ( code[ b ] === '{' ) add( m[ 1 ], 'method', b, matchClose( code, b ) );
    }
  }
  return { fns, unbalanced };
}

const NAME_RE = /(?:(?<!\.)(\.)\s*)?\b([A-Za-z_$][\w$]*)\b/g;

/**
 * The indexed functions a stretch of code mentions: a plain name links to
 * functions of that name, a member access to functions or methods of it.
 *
 * @param {string} code
 * @param {Map<string, object[]>} byName
 * @returns {Set<object>}
 */
export function mentioned( code, byName ) {
  const out = new Set();
  for ( const m of code.matchAll( NAME_RE ) ) {
    const list = byName.get( m[ 2 ] );
    if ( ! list ) continue;
    for ( const t of list ) if ( m[ 1 ] || t.kind === 'function' ) out.add( t );
  }
  return out;
}

/**
 * Where a function touches the tree: a root by name, or a backstop pattern.
 *
 * @param {object} fn
 * @returns {string[]}
 */
export function treeTouches( fn ) {
  const hits = TREE_PATTERNS.filter( ( [ re ] ) => re.test( fn.raw ) ).map( ( [ , label ] ) => label );
  if ( TREE_ROOTS.includes( fn.name ) ) hits.unshift( `root:${ fn.name }` );
  return hits;
}

/**
 * The registry: dispatch cases with the code each runs, and the memory tools.
 *
 * @param {object[]} fns
 * @param {string} root
 * @returns {{ tools: { tool: string, source: string, code: string }[] }}
 */
export function registry( fns, root ) {
  const core = fns.find( ( f ) => f.name === 'dispatchToolCallCore' && f.file === 'src/server-http.js' );
  if ( ! core ) throw new Error( 'dispatchToolCallCore was not found in src/server-http.js' );
  const labels = [ ...core.raw.matchAll( /case\s+"([a-z0-9_]+)"\s*:/g ) ];
  if ( ! labels.length ) throw new Error( 'dispatchToolCallCore has no case labels' );
  const tools = labels.map( ( m, k ) => {
    const s = m.index + m[ 0 ].length;
    const e = k + 1 < labels.length ? labels[ k + 1 ].index : core.raw.length;
    return { tool: m[ 1 ], source: 'dispatchToolCallCore', code: blankStrings( core.raw.slice( s, e ) ) };
  } );
  for ( let k = tools.length - 2; k >= 0; k-- ) if ( ! tools[ k ].code.trim() ) tools[ k ].code = tools[ k + 1 ].code;
  const memFile = join( root, 'src', 'tools-memory', 'index.js' );
  if ( ! existsSync( memFile ) ) throw new Error( 'src/tools-memory/index.js was not found' );
  const mem = stripComments( readFileSync( memFile, 'utf8' ) ).match( /export const MEMORY_TOOL_NAMES = new Set\(\[([\s\S]*?)\]\)/ );
  if ( ! mem ) throw new Error( 'MEMORY_TOOL_NAMES was not found in src/tools-memory/index.js' );
  for ( const m of mem[ 1 ].matchAll( /'([a-z0-9_]+)'/g ) ) tools.push( { tool: m[ 1 ], source: 'MEMORY_TOOL_NAMES', code: 'dispatchMemoryTool' } );
  return { tools };
}

/**
 * The names in a gateway's CONNECTOR_TOOL_CHAT_WHITELIST and
 * MODULE_MUTATION_TOOLS, read from its source (comments removed).
 *
 * @param {string} gw
 * @returns {{ whitelist: string[], mutation: string[]|null }}
 */
export function gatewaySurface( gw ) {
  const chat = stripComments( readFileSync( join( gw, 'routes', 'ti-chat.js' ), 'utf8' ) );
  const start = chat.indexOf( 'const CONNECTOR_TOOL_CHAT_WHITELIST = new Set( [' );
  if ( start < 0 ) throw new Error( 'CONNECTOR_TOOL_CHAT_WHITELIST was not found in routes/ti-chat.js' );
  const body = chat.slice( start, chat.indexOf( '] );', start ) );
  const whitelist = [ ...body.matchAll( /'([a-z0-9_]+)'/g ) ].map( ( m ) => m[ 1 ] );
  const lib = join( gw, 'lib', 'module-mutation-tools.js' );
  let mutation = null;
  if ( existsSync( lib ) ) {
    const src = stripComments( readFileSync( lib, 'utf8' ) );
    const m = src.match( /export const MODULE_MUTATION_TOOLS = Object\.freeze\( \[([\s\S]*?)\] \)/ );
    if ( m ) mutation = [ ...m[ 1 ].matchAll( /'([a-z0-9_]+)'/g ) ].map( ( x ) => x[ 1 ] );
  }
  return { whitelist, mutation };
}

/**
 * Run the search.
 *
 * @param {string} root
 * @param {{ gateway?: string|null }} [opts]
 * @returns {object}
 */
export function searchToolSurface( root, opts = {} ) {
  const files = sourceFiles( root ).filter( ( f ) => /[\\/]src[\\/]/.test( f ) && ! /\.test\.(js|mjs)$/.test( f ) );
  const { fns, unbalanced } = indexFunctions( root, files );
  const byName = new Map();
  for ( const fn of fns ) {
    if ( ! byName.has( fn.name ) ) byName.set( fn.name, [] );
    byName.get( fn.name ).push( fn );
  }
  for ( const fn of fns ) fn.touches = treeTouches( fn );
  const edges = new Map( fns.map( ( fn ) => [ fn, [ ...mentioned( fn.code, byName ) ].filter( ( t ) => t !== fn ) ] ) );
  const reg = registry( fns, root );
  const surface = opts.gateway ? gatewaySurface( opts.gateway ) : null;

  const tools = reg.tools.map( ( t ) => {
    const parent = new Map();
    const queue = [];
    for ( const s of mentioned( t.code, byName ) ) { parent.set( s, null ); queue.push( s ); }
    while ( queue.length ) {
      const x = queue.shift();
      for ( const y of edges.get( x ) ) if ( ! parent.has( y ) ) { parent.set( y, x ); queue.push( y ); }
    }
    const touching = [ ...parent.keys() ].filter( ( f ) => f.touches.length );
    const chain = ( f ) => { const out = []; for ( let x = f; x; x = parent.get( x ) ) out.unshift( `${ x.name } (${ x.file })` ); return out; };
    const entry = {
      tool: t.tool,
      registered_by: t.source,
      functions_reached: parent.size,
      candidate: touching.length > 0,
      touches: [ ...new Set( touching.flatMap( ( f ) => f.touches ) ) ].sort(),
      first_chain: touching.length ? chain( touching[ 0 ] ) : [],
      arbitrary_code: Object.prototype.hasOwnProperty.call( ARBITRARY_CODE, t.tool ),
    };
    const c = CLASSIFICATION[ t.tool ];
    entry.classification = c ? c.primary : ( entry.candidate ? null : 'none' );
    entry.also = c && c.also ? [ ...c.also ] : [];
    entry.basis = c ? c.basis : ( entry.candidate ? null : 'not reached: no function reachable from its case touches the module tree' );
    if ( entry.arbitrary_code ) entry.arbitrary_code_basis = ARBITRARY_CODE[ t.tool ];
    if ( c && c.level_applied ) entry.level_applied = true;
    if ( surface ) {
      entry.on_chat_whitelist = surface.whitelist.includes( t.tool );
      if ( surface.mutation ) entry.refused_on_model_path = surface.mutation.includes( t.tool );
    }
    return entry;
  } );

  const names = new Set( tools.map( ( t ) => t.tool ) );
  const unclassifiedCandidates = tools.filter( ( t ) => t.candidate && ! CLASSIFICATION[ t.tool ] ).map( ( t ) => t.tool );
  const staleClassifications = Object.keys( CLASSIFICATION ).filter( ( k ) => ! tools.some( ( t ) => t.tool === k && t.candidate ) );
  const staleArbitrary = Object.keys( ARBITRARY_CODE ).filter( ( k ) => ! names.has( k ) );
  const duplicates = tools.map( ( t ) => t.tool ).filter( ( n, i, a ) => a.indexOf( n ) !== i );
  const count = ( cls ) => tools.filter( ( t ) => t.classification === cls ).length;

  const summary = {
    registry: tools.length,
    dispatch_cases: tools.filter( ( t ) => t.registered_by === 'dispatchToolCallCore' ).length,
    memory_tools: tools.filter( ( t ) => t.registered_by === 'MEMORY_TOOL_NAMES' ).length,
    candidates: tools.filter( ( t ) => t.candidate ).length,
    not_reached: tools.filter( ( t ) => ! t.candidate ).length,
    classified: tools.filter( ( t ) => t.classification ).length,
    unclassified: unclassifiedCandidates.length,
    by_class: Object.fromEntries( CLASSES.map( ( c ) => [ c, count( c ) ] ) ),
    arbitrary_code_unclassifiable_by_search: Object.keys( ARBITRARY_CODE ).filter( ( k ) => names.has( k ) ).length,
    files: files.length,
    functions_indexed: fns.length,
    unbalanced_files: unbalanced.length,
  };
  if ( surface ) {
    summary.on_chat_whitelist = tools.filter( ( t ) => t.on_chat_whitelist ).length;
    summary.mutates_modules_on_chat_whitelist = tools.filter( ( t ) => t.classification === 'mutates_modules' && t.on_chat_whitelist ).map( ( t ) => t.tool );
    summary.whitelisted_names_not_in_registry = surface.whitelist.filter( ( n ) => ! names.has( n ) );
    if ( surface.mutation ) {
      summary.refused_on_model_path = surface.mutation;
      summary.refused_names_not_in_registry = surface.mutation.filter( ( n ) => ! names.has( n ) );
    }
  }
  const problems = [];
  if ( unbalanced.length ) problems.push( `unparseable (brackets do not balance): ${ unbalanced.join( ', ' ) }` );
  if ( unclassifiedCandidates.length ) problems.push( `candidates with no classification: ${ unclassifiedCandidates.join( ', ' ) }` );
  if ( staleClassifications.length ) problems.push( `classified but not a candidate: ${ staleClassifications.join( ', ' ) }` );
  if ( staleArbitrary.length ) problems.push( `ARBITRARY_CODE names a tool not in the registry: ${ staleArbitrary.join( ', ' ) }` );
  if ( duplicates.length ) problems.push( `registered twice: ${ duplicates.join( ', ' ) }` );
  return { root, gateway: opts.gateway || null, summary, problems, tools };
}

function printReport( r ) {
  const s = r.summary;
  console.log( `registry ${ s.registry } (dispatch cases ${ s.dispatch_cases }, memory tools ${ s.memory_tools }); files ${ s.files }, functions ${ s.functions_indexed }` );
  console.log( `candidates ${ s.candidates }, not reached ${ s.not_reached }; classified ${ s.classified }, unclassified ${ s.unclassified }` );
  console.log( `by class: ${ CLASSES.map( ( c ) => `${ c } ${ s.by_class[ c ] }` ).join( ', ' ) }` );
  console.log( `arbitrary code (not classifiable by a source search): ${ s.arbitrary_code_unclassifiable_by_search }` );
  if ( r.gateway ) {
    console.log( `gateway ${ r.gateway }: ${ s.on_chat_whitelist } on the chat whitelist; mutates_modules on it: ${ s.mutates_modules_on_chat_whitelist.join( ', ' ) || 'none' }` );
    if ( s.refused_on_model_path ) console.log( `  refused on the model path: ${ s.refused_on_model_path.join( ', ' ) }` );
  }
  console.log( '\nCandidates:' );
  for ( const t of r.tools.filter( ( x ) => x.candidate ) ) {
    const wl = r.gateway ? ( t.on_chat_whitelist ? ' [chat]' : '' ) + ( t.refused_on_model_path ? ' [refused]' : '' ) : '';
    console.log( `  ${ t.tool.padEnd( 26 ) } ${ String( t.classification ).padEnd( 26 ) }${ t.also.length ? ` +${ t.also.join( '+' ) }` : '' }${ wl }` );
  }
  console.log( '\nArbitrary code:' );
  for ( const t of r.tools.filter( ( x ) => x.arbitrary_code ) ) console.log( `  ${ t.tool }${ r.gateway && t.on_chat_whitelist ? ' [chat]' : '' }` );
  if ( r.problems.length ) {
    console.log( '\nPROBLEMS:' );
    for ( const p of r.problems ) console.log( `  ${ p }` );
  }
}

const isMain = process.argv[ 1 ] && fileURLToPath( import.meta.url ) === process.argv[ 1 ];
if ( isMain ) {
  const args = process.argv.slice( 2 );
  let root = DEFAULT_ROOT;
  let gateway = null;
  let jsonOut = null;
  for ( let i = 0; i < args.length; i++ ) {
    if ( args[ i ] === '--root' && args[ i + 1 ] ) root = args[ ++i ];
    else if ( args[ i ] === '--gateway' && args[ i + 1 ] ) gateway = args[ ++i ];
    else if ( args[ i ] === '--json' && args[ i + 1 ] ) jsonOut = args[ ++i ];
    else {
      console.error( 'usage: node scripts/wo-2026-12-14-06-tool-surface-search.mjs [--root <dir>] [--gateway <dir>] [--json <out.json>]' );
      process.exit( 2 );
    }
  }
  let report;
  try {
    report = searchToolSurface( root, { gateway } );
  } catch ( err ) {
    console.error( `tool surface search failed: ${ err.message }` );
    process.exit( 1 );
  }
  if ( jsonOut ) writeFileSync( jsonOut, JSON.stringify( report, null, 2 ) + '\n' );
  printReport( report );
  process.exit( report.problems.length ? 1 : 0 );
}
