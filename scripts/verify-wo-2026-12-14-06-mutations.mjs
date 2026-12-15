#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-14-06-mutations.mjs   (claude-connector v13.68.0)
 *
 * WORK-ORDER-2026-12-14-06 R1 and C1: the derived search over the tool
 * registry. Each mutation breaks the search (or its recorded readings) on a
 * scratch copy; its probe in src/tests/wo-2026-12-14-06.test.js must go red
 * there and be green on the unmutated tree (scripts/mutation-verifier.mjs).
 *
 *   node scripts/verify-wo-2026-12-14-06-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-14-06.test.js';
const SEARCH = 'scripts/wo-2026-12-14-06-tool-surface-search.mjs';

const m = ( claim, name, pattern, find, replace ) => ( { claim, name, test: T, pattern, edits: [ { file: SEARCH, find, replace } ] } );

const MUTATIONS = [
  m( 'R1', 'getContentPaths is not a root of the tree', 'a member access, a spread, an arrow and a fall-through case',
    "'moduleFilePaths', 'fragmentsDirFor', 'getContentPaths',", "'moduleFilePaths', 'fragmentsDirFor'," ),
  m( 'R1', 'a member access links nothing', 'a member access, a spread, an arrow and a fall-through case',
    "for ( const t of list ) if ( m[ 1 ] || t.kind === 'function' ) out.add( t );", "for ( const t of list ) if ( ! m[ 1 ] && t.kind === 'function' ) out.add( t );" ),
  m( 'R1', 'arrow functions are not indexed', 'a member access, a spread, an arrow and a fall-through case',
    "      if ( code[ i ] === '{' ) { add( m[ 1 ], 'function', i, matchClose( code, i ) ); continue; }", "      if ( code[ i ] === '{' ) continue;" ),
  m( 'R1', 'a fall-through label runs nothing', 'a member access, a spread, an arrow and a fall-through case',
    '  for ( let k = tools.length - 2; k >= 0; k-- ) if ( ! tools[ k ].code.trim() ) tools[ k ].code = tools[ k + 1 ].code;', '' ),
  m( 'R1', 'the SKILL.md environment default counts as the tree', 'the SKILL.md environment default is not the tree',
    "  [ /['\"`](?!\\/data\\/skill\\/SKILL\\.md['\"`])[^'\"`\\n]*SKILL\\.md/, 'SKILL.md' ],", "  [ /SKILL\\.md/, 'SKILL.md' ]," ),
  m( 'R1', 'regex literals are not blanked', 'a regex literal holding a brace',
    '  const raw = blankRegexLiterals( stripComments( src ) );', '  const raw = stripComments( src );' ),
  m( 'R1', 'the memory tools are left out of the registry', 'the memory tools are in the registry',
    "  for ( const m of mem[ 1 ].matchAll( /'([a-z0-9_]+)'/g ) ) tools.push( { tool: m[ 1 ], source: 'MEMORY_TOOL_NAMES', code: 'dispatchMemoryTool' } );", '' ),
  m( 'C1', 'an unclassified candidate is not reported', 'a candidate with no reading is a problem',
    "  if ( unclassifiedCandidates.length ) problems.push( `candidates with no classification: ${ unclassifiedCandidates.join( ', ' ) }` );", '' ),
  m( 'C1', 'a stale reading is not reported', 'a candidate with no reading is a problem',
    "  if ( staleClassifications.length ) problems.push( `classified but not a candidate: ${ staleClassifications.join( ', ' ) }` );", '' ),
  m( 'C1', 'an unclassified candidate is called none', 'a candidate with no reading is a problem',
    "  entry.classification = c ? c.primary : ( entry.candidate ? null : 'none' );", "  entry.classification = c ? c.primary : 'none';" ),
  m( 'R1', 'reference_write is recorded as a reference tool only', 'the ten mutation tools',
    "  reference_write: { primary: 'mutates_modules',", "  reference_write: { primary: 'none'," ),
  m( 'R1', 'dispatch_rule_add is left out of the mutation class', 'the ten mutation tools',
    "  dispatch_rule_add: { primary: 'mutates_modules',", "  dispatch_rule_add: { primary: 'leaks_module_enumeration'," ),
  m( 'R1', 'module_file_events is recorded as enumeration only', 'the content readers',
    "  module_file_events: { primary: 'reads_module_content', also: [ 'leaks_module_enumeration' ],", "  module_file_events: { primary: 'leaks_module_enumeration'," ),
  m( 'R1', 'a filtered reader loses its mark', 'the content readers',
    "filterModuleAccess).', level_applied: true },", "filterModuleAccess).' }," ),
  m( 'R3', 'the whitelist is read with its comments', 'whitelist and refusal set are read from its source',
    "  const chat = stripComments( readFileSync( join( gw, 'routes', 'ti-chat.js' ), 'utf8' ) );", "  const chat = readFileSync( join( gw, 'routes', 'ti-chat.js' ), 'utf8' );" ),
  m( 'R3', 'the refusal set is not read', 'whitelist and refusal set are read from its source',
    '    if ( m ) mutation = [ ...m[ 1 ].matchAll( /\'([a-z0-9_]+)\'/g ) ].map( ( x ) => x[ 1 ] );', '    void m;' ),
];

const only = process.argv[ 2 ] || null;
process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-14-06-', only } ) );
