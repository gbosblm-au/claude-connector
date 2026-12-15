#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-14-05-mutations.mjs   (claude-connector v13.66.0)
 *
 * WORK-ORDER-2026-12-14-05: one access filter (B1 closed, B2 stated, lists
 * unchanged), applied by skill_recompile and skill_load_specialist at the
 * level the gateway supplies; a proxied call without a level is refused; a
 * withheld module is answered as not found (O3); the compile reports the
 * budget's charge before the filter (O2); the R11 caller search.
 *
 * Each mutation breaks the shipped code on a scratch copy; its probe must go
 * red there and be green on the unmutated tree (scripts/mutation-verifier.mjs).
 *
 *   node scripts/verify-wo-2026-12-14-05-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-14-05.test.js';
const S = 'src/tests/wo-2026-12-14-05-search.test.js';
const SM = 'src/tools/skill-modular.js';
const CS = 'scripts/wo-2026-12-14-05-compile-caller-search.mjs';

const m = ( claim, name, pattern, file, find, replace, test = T ) => ( { claim, name, test, pattern, edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  m( 'C5', 'a module with no path is kept again (B1)', 'no resolved path is hidden at restricted and standard', SM,
    "  if (!path) return { visible: false, reason: 'no_path' };", "  if (!path) return { visible: true, reason: 'no_path' };" ),
  m( 'C1', 'skill_recompile compiles at full again', 'returns no module outside the allowlist', SM,
    '    result = compileSkill(newQuery, contextHint, paths, personPrior, accessLevel);', '    result = compileSkill(newQuery, contextHint, paths, personPrior);' ),
  m( 'C1', 'the recompile answer keeps its diagnostics below full', 'returns no module outside the allowlist', SM,
    "    if (accessLevel === 'full') return answer;", '    return answer;' ),
  m( 'C2', 'skill_load_specialist applies no filter (B4)', 'exactly the not-found answer', SM,
    '  if (!decision.visible) {', '  if (false) {' ),
  m( 'C2', 'a withheld module is answered as denied', 'exactly the not-found answer', SM,
    '    return notFound();\n  }\n',
    "    return { content: [{ type: 'text', text: JSON.stringify({ error: `Module '${moduleId}' is not available at access level ${accessLevel}.` }, null, 2) }], isError: true };\n  }\n" ),
  m( 'C2', 'the not-found answer lists every module', 'lists only modules the level can see', SM,
    '        available_modules: (manifest.modules || []).filter(visibleAt).map(m => m.id),', '        available_modules: (manifest.modules || []).map(m => m.id),' ),
  m( 'C3', 'the compile applies no filter', 'returns nothing under the blocked prefixes', SM,
    // CHANGED 13.67.0 (Amendment 1, A1-R2): the filter is given the loader's resolution.
    '  const accessFilter = filterModuleAccess(survivingIds, (id) => resolveModulePath(id, { paths, manifest }).resolved_path, moduleAccessLevel);', '  const accessFilter = { kept: survivingIds, removed: [] };' ),
  m( 'C4', 'a proxied call with no level defaults', 'skill_load_specialist', SM,
    "  if (proxied && (raw === undefined || raw === null || raw === '')) {", '  if (false) {' ),
  m( 'P4', 'the model\'s level wins on the proxied path', 'a level in the arguments is the model', SM,
    '  const raw = proxied ? context.module_access_level : (args ? args.module_access_level : undefined);',
    '  const raw = (args && args.module_access_level) || (proxied ? context.module_access_level : undefined);' ),
  m( 'C4', 'an invalid level is accepted', 'an invalid level is refused', SM,
    '  if (!MODULE_ACCESS_LEVELS.includes(level)) {', '  if (false) {' ),
  m( 'R7', 'the stated default flips at standard', 'an unlisted category follows the stated default', SM,
    "export const UNLISTED_CATEGORY_DEFAULT = Object.freeze({ standard: 'visible', restricted: 'hidden' });",
    "export const UNLISTED_CATEGORY_DEFAULT = Object.freeze({ standard: 'hidden', restricted: 'hidden' });" ),
  m( 'R7', 'an unknown level sees every module', 'an unknown level hides everything but the self-check', SM,
    "  if (level !== 'standard' && level !== 'restricted') return { visible: false, reason: 'unknown_level' };",
    "  if (level !== 'standard' && level !== 'restricted') return { visible: true, reason: 'unknown_level' };" ),
  m( 'R7', 'a tool description loses the direction', 'the direction is stated in all three tool descriptions', SM,
    "A module the level excludes is answered as not available. ' + MODULE_ACCESS_DIRECTION,", "A module the level excludes is answered as not available.'," ),
  m( 'P3', 'a category list changes', 'the category lists are the lists 13.65.0 carried', SM,
    "  'modules/ifa-arc/',\n]);", "  'modules/ifa-arc/',\n  'modules/aml-ctf/',\n]);" ),
  m( 'R8', 'the charge removed by the filter is not reported', 'the part the filter removed', SM,
    '      charged_then_removed_tokens:   accessRemovedCharge,', '      charged_then_removed_tokens:   0,' ),
  m( 'R11', 'every call is reported as passing the level', 'calls are found with whether they pass the level', CS,
    '        arguments: args.map( ( a ) => squash( a, 80 ) ), passes_access_level: args.length >= 5,',
    '        arguments: args.map( ( a ) => squash( a, 80 ) ), passes_access_level: true,', S ),
  m( 'R11', 'comments are searched as code', 'comments and the definition are not calls', CS,
    "  const parsed = sourceFiles( root ).map( ( f ) => ( { file: relative( root, f ), code: blankStrings( stripComments( readFileSync( f, 'utf8' ) ) ) } ) );",
    "  const parsed = sourceFiles( root ).map( ( f ) => ( { file: relative( root, f ), code: blankStrings( readFileSync( f, 'utf8' ) ) } ) );", S ),
  m( 'C7', 'a call inside a string is counted', 'every compileSkill call passes an access level', CS,
    "  const parsed = sourceFiles( root ).map( ( f ) => ( { file: relative( root, f ), code: blankStrings( stripComments( readFileSync( f, 'utf8' ) ) ) } ) );",
    "  const parsed = sourceFiles( root ).map( ( f ) => ( { file: relative( root, f ), code: stripComments( readFileSync( f, 'utf8' ) ) } ) );", S ),
  m( 'C7', 'a loader call without context is reported as with', 'an explicit loader called without the context is counted', CS,
    "arguments: args.map( ( a ) => squash( a, 60 ) ), passes_context: args.length >= 2 && /context/.test( args[ 1 ] ) } );",
    'arguments: args.map( ( a ) => squash( a, 60 ) ), passes_context: true } );', S ),
];

const only = process.argv[ 2 ] || null;
process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-14-05-', only } ) );
