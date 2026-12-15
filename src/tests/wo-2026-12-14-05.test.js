// src/tests/wo-2026-12-14-05.test.js  (claude-connector v13.66.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-14-05, the access level that travels with the call,
// with Brian's rulings: O1 "Keep today's directions, stated", O2 "Report both
// figures first", O3 "Unavailable to the model, named in the log".
//
//   C1  a restricted proxied skill_recompile returns no module outside the
//       restricted allowlist (by name, on a query that selects one);
//   C2  the same for skill_load_specialist, by id (tested on its own, R9);
//   C3  standard: nothing under the blocked prefixes, nothing path-unknown;
//   C4  a proxied call with no level is refused, not defaulted;
//   C5  a module with no resolved path is hidden at restricted and standard;
//   R4  one filter: compileSkill and both tools call filterModuleAccess /
//       moduleAccessDecision; the category lists are unchanged (P3);
//   R7  the direction for an unlisted category is a stated value;
//   R8  the compile reports the budget's charge before the filter and what
//       the filter removed from it.
//
// Drives the real handlers on a temporary skill volume. Layer 0 is off.
// ---------------------------------------------------------------------------

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.TS_CLIENT_MODE = 'owner';
process.env.SELF_MODEL_ENABLED = 'false';
process.env.WP_SKILL_URL = '';
process.env.LOG_LEVEL = 'error';
process.env.AVA_PERSON_PRIOR_ENABLED = 'false';

const SM = await import( '../tools/skill-modular.js' );
const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );

const MODULES = [
  { id: 'phil-moral-luck', path: 'modules/philosophy/phil-moral-luck.md', triggers: { keywords: [ 'moral', 'luck', 'ethics' ] } },
  { id: 'code-py-parse', path: 'modules/code-syntax/code-py-parse.md', triggers: { keywords: [ 'python', 'function', 'parse' ] } },
  { id: 'aml-program', path: 'modules/aml-ctf/aml-program.md', triggers: { keywords: [ 'austrac', 'aml', 'program' ] } },
  { id: 'ghost-unpathed', triggers: { keywords: [ 'ghost', 'phantom' ] } },
  { id: 'meta-self-check', path: 'modules/meta/meta-self-check.md', triggers: { keywords: [] } },
];
const BODY = ( id ) => `# ${ id }\nBODY-OF-${ id }\n`;

let root = null;
before( () => {
  root = mkdtempSync( join( tmpdir(), 'wo-121405-' ) );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  write( 'CORE.md', '# Core\n' );
  for ( const m of MODULES ) if ( m.path ) write( m.path, BODY( m.id ) );
  // A file exists for the unpathed module's id, so only the missing path decides.
  write( 'modules/x/ghost-unpathed.md', BODY( 'ghost-unpathed' ) );
  write( 'MANIFEST.json', JSON.stringify( { budget: {}, modules: MODULES } ) );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
} );
after( () => rmSync( root, { recursive: true, force: true } ) );

const PROXY = ( level ) => ( { tenant_id: 't1', user_id: 'u1', ...( level === undefined ? {} : { module_access_level: level } ) } );
const parse = ( r ) => JSON.parse( r.content[ 0 ].text );
const recompile = async ( query, level ) => parse( await SM.handleSkillRecompile( { new_query: query, current_modules: [] }, PROXY( level ) ) );
const load = async ( id, level, args = {} ) => {
  const r = await SM.handleSkillLoadSpecialist( { module_id: id, ...args }, PROXY( level ) );
  return { isError: !! r.isError, body: parse( r ) };
};

describe( 'C1: skill_recompile at restricted', () => {
  test( 'a query that selects a code module returns no module outside the allowlist, and names none', async () => {
    const full = await recompile( 'write a python function to parse this, and the moral luck ethics of it', 'full' );
    assert.ok( full.new_modules.includes( 'code-py-parse' ), 'at full the query selects the code module' );
    const r = await recompile( 'write a python function to parse this, and the moral luck ethics of it', 'restricted' );
    assert.deepEqual( r.new_modules.filter( ( id ) => id !== 'meta-self-check' ), [ 'phil-moral-luck' ] );
    assert.doesNotMatch( JSON.stringify( r ), /code-py-parse|BODY-OF-code/ );
    assert.equal( r.occupancy, undefined );
    assert.equal( r.summary, undefined );
    assert.match( r.diagnostics, /not returned at this access level/ );
  } );

  test( 'at full the answer keeps its diagnostics', async () => {
    const r = await recompile( 'moral luck ethics', 'full' );
    assert.ok( r.occupancy && r.summary );
  } );
} );

describe( 'C2: skill_load_specialist at restricted (R9: tested on its own)', () => {
  test( 'an id outside the allowlist gets exactly the not-found answer', async () => {
    const denied = await load( 'code-py-parse', 'restricted' );
    const missing = await load( 'no-such-module', 'restricted' );
    assert.equal( denied.isError, true );
    assert.deepEqual( Object.keys( denied.body ).sort(), Object.keys( missing.body ).sort() );
    assert.equal( denied.body.error.replace( 'code-py-parse', 'X' ), missing.body.error.replace( 'no-such-module', 'X' ) );
    assert.deepEqual( denied.body.available_modules, missing.body.available_modules );
    assert.doesNotMatch( JSON.stringify( denied.body ), /BODY-OF-code/ );
  } );

  test( 'the not-found answer lists only modules the level can see', async () => {
    const { body } = await load( 'no-such-module', 'restricted' );
    assert.deepEqual( body.available_modules.sort(), [ 'meta-self-check', 'phil-moral-luck' ] );
  } );

  test( 'an id inside the allowlist loads', async () => {
    const { isError, body } = await load( 'phil-moral-luck', 'restricted' );
    assert.equal( isError, false );
    assert.match( body.content, /BODY-OF-phil-moral-luck/ );
  } );
} );

describe( 'C3: standard', () => {
  test( 'skill_load_specialist refuses a blocked-prefix module and loads an unlisted category', async () => {
    assert.equal( ( await load( 'code-py-parse', 'standard' ) ).isError, true );
    const aml = await load( 'aml-program', 'standard' );
    assert.equal( aml.isError, false, 'unlisted categories stay visible at standard (O1)' );
  } );

  test( 'skill_recompile at standard returns nothing under the blocked prefixes', async () => {
    const r = await recompile( 'write a python function to parse austrac aml program', 'standard' );
    assert.ok( r.new_modules.includes( 'aml-program' ) );
    assert.ok( ! r.new_modules.includes( 'code-py-parse' ) );
    assert.doesNotMatch( JSON.stringify( r ), /code-py-parse/ );
  } );
} );

describe( 'C4: a proxied call with no level is refused', () => {
  test( 'skill_recompile', async () => {
    const r = await SM.handleSkillRecompile( { new_query: 'moral luck' }, PROXY( undefined ) );
    assert.equal( r.isError, true );
    assert.equal( parse( r ).code, 'MODULE_ACCESS_LEVEL_REQUIRED' );
  } );

  test( 'skill_load_specialist', async () => {
    const r = await SM.handleSkillLoadSpecialist( { module_id: 'phil-moral-luck' }, PROXY( undefined ) );
    assert.equal( r.isError, true );
    assert.equal( parse( r ).code, 'MODULE_ACCESS_LEVEL_REQUIRED' );
  } );

  test( 'on the proxied path a level in the arguments is the model\'s and is ignored (P4)', async () => {
    const r = await load( 'code-py-parse', 'restricted', { module_access_level: 'full' } );
    assert.equal( r.isError, true );
    const none = await SM.handleSkillLoadSpecialist( { module_id: 'phil-moral-luck', module_access_level: 'full' }, PROXY( undefined ) );
    assert.equal( parse( none ).code, 'MODULE_ACCESS_LEVEL_REQUIRED' );
  } );

  test( 'an invalid level is refused', async () => {
    const r = await SM.handleSkillLoadSpecialist( { module_id: 'phil-moral-luck' }, PROXY( 'admin' ) );
    assert.equal( parse( r ).code, 'MODULE_ACCESS_LEVEL_INVALID' );
  } );

  test( 'a direct call with no context (the owner over MCP) runs at full', async () => {
    const r = await SM.handleSkillLoadSpecialist( { module_id: 'code-py-parse' }, null );
    assert.equal( r.isError, undefined );
    assert.match( parse( r ).content, /BODY-OF-code-py-parse/ );
  } );
} );

describe( 'C5 and R7: the decision', () => {
  test( 'a module with no resolved path is hidden at restricted and standard, visible at full', () => {
    // CHANGED 13.67.0 (Amendment 1, A1-R2): the decision takes the loader's resolved path, not an entry.
    assert.deepEqual( SM.moduleAccessDecision( 'ghost-unpathed', null, 'restricted' ), { visible: false, reason: 'no_path' } );
    assert.deepEqual( SM.moduleAccessDecision( 'ghost-unpathed', '', 'standard' ), { visible: false, reason: 'no_path' } );
    assert.deepEqual( SM.moduleAccessDecision( 'ghost-unpathed', null, 'standard' ), { visible: false, reason: 'no_path' } );
    assert.equal( SM.moduleAccessDecision( 'ghost-unpathed', null, 'full' ).visible, true );
  } );

  test( 'skill_load_specialist answers an unpathed module as not found at standard', async () => {
    const r = await load( 'ghost-unpathed', 'standard' );
    assert.equal( r.isError, true );
    assert.match( r.body.error, /not found/ );
  } );

  test( 'an unlisted category follows the stated default', () => {
    assert.deepEqual( SM.UNLISTED_CATEGORY_DEFAULT, { standard: 'visible', restricted: 'hidden' } );
    const aml = 'modules/aml-ctf/aml-program.md'; // CHANGED 13.67.0: a resolved path
    assert.deepEqual( SM.moduleAccessDecision( 'aml-program', aml, 'standard' ), { visible: true, reason: 'unlisted_default' } );
    assert.deepEqual( SM.moduleAccessDecision( 'aml-program', aml, 'restricted' ), { visible: false, reason: 'unlisted_default' } );
  } );

  test( 'an unknown level hides everything but the self-check', () => {
    assert.equal( SM.moduleAccessDecision( 'phil-moral-luck', 'modules/philosophy/x.md', 'admin' ).visible, false );
    assert.equal( SM.moduleAccessDecision( 'meta-self-check', null, 'admin' ).visible, true );
  } );

  test( 'the direction is stated in all three tool descriptions', () => {
    for ( const def of [ SM.skillCompileToolDefinition, SM.skillRecompileToolDefinition, SM.skillLoadSpecialistToolDefinition ] ) {
      assert.ok( def.inputSchema.properties.module_access_level.description.includes( SM.MODULE_ACCESS_DIRECTION ), def.name );
    }
    for ( const def of [ SM.skillRecompileToolDefinition, SM.skillLoadSpecialistToolDefinition ] ) {
      assert.deepEqual( def.inputSchema.properties.module_access_level.enum, [ 'full', 'standard', 'restricted' ] );
    }
  } );
} );

describe( 'R4 and P3: one filter, lists unchanged', () => {
  const code = readFileSync( join( ROOT, 'src', 'tools', 'skill-modular.js' ), 'utf8' ).replace( /\r\n/g, '\n' )
    .split( '\n' ).filter( ( l ) => ! /^\s*\/\//.test( l ) ).join( '\n' );

  // CHANGED 13.67.0 (Amendment 1, A2, Brian's ruling "Keep it and add selfgov"):
  // 'modules/frontier/' corrected to 'modules/frontiers-emotional/', and
  // 'modules/selfgov/' added beside 'modules/self-governance/'. Same name, so
  // the 13.66.0 verifier's P3 probe still finds it.
  test( 'the category lists are the lists 13.65.0 carried', () => {
    assert.deepEqual( SM.STANDARD_BLOCKED_PREFIXES, [ 'modules/code-integrity/', 'modules/code-syntax/', 'modules/skill-creator/', 'modules/appforge/' ] );
    assert.deepEqual( SM.RESTRICTED_ALLOWED_PREFIXES, [ 'modules/philosophy/', 'modules/alignment/', 'modules/self-governance/', 'modules/selfgov/', 'modules/frontiers-emotional/',
      'modules/existential/', 'modules/voice/', 'modules/writing/', 'modules/reading/', 'modules/humour/', 'modules/meta/',
      'modules/anti-patterns/', 'modules/tutor/', 'modules/ifa-arc/' ] );
  } );

  test( 'compileSkill calls filterModuleAccess and carries no second list', () => {
    const fn = code.slice( code.indexOf( 'function compileSkill(' ), code.indexOf( 'export async function handleSkillCompile(' ) );
    // CHANGED 13.67.0 (A1-R2): the filter is given the assembly loop's resolution.
    assert.match( fn, /const accessFilter = filterModuleAccess\(survivingIds, \(id\) => resolveModulePath\(id, \{ paths, manifest \}\)\.resolved_path, moduleAccessLevel\);/ );
    assert.doesNotMatch( fn, /_PREFIXES = \[/ );
    assert.equal( ( code.match( /modules\/code-syntax\//g ) || [] ).length, 1, 'one list in the file' );
  } );

  test( 'skill_recompile compiles at the call\'s level', () => {
    const fn = code.slice( code.indexOf( 'export async function handleSkillRecompile(' ) );
    assert.match( fn, /result = compileSkill\(newQuery, contextHint, paths, personPrior, accessLevel\);/ );
  } );
} );

describe( 'R8: both figures', () => {
  test( 'the compile reports the charge before the filter and the part the filter removed', async () => {
    const r = parse( await SM.handleSkillCompile( { query: 'python function parse moral luck ethics', module_access_level: 'restricted' } ) );
    const a = r.summary.access;
    assert.equal( a.level, 'restricted' );
    assert.ok( a.removed_by_filter.ids.includes( 'code-py-parse' ) );
    assert.ok( a.charged_then_removed_by_filter_tokens > 0 );
    assert.equal( a.budget_charged_before_filter_tokens, a.charged_then_removed_by_filter_tokens + a.charged_and_delivered_tokens );
  } );

  test( 'at full nothing is removed', async () => {
    const r = parse( await SM.handleSkillCompile( { query: 'python function parse moral luck ethics', module_access_level: 'full' } ) );
    assert.equal( r.summary.access.removed_by_filter.count, 0 );
    assert.equal( r.summary.access.charged_then_removed_by_filter_tokens, 0 );
  } );
} );
