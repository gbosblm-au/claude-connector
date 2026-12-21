// src/tests/wo-2026-12-21-01.test.js  (claude-connector v13.74.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-21-01 Part E item 5 (and 2026-12-18-03 F1, F3): the
// compile orders the loaded modules by a stable key, every-compile modules
// first, and says so in module_order, which /ti-skill-compile passes on. The
// gateway's frozen block ends after CORE and the every-compile group.
//
// Drives the real compile on a temporary skill volume. Layer 0 is off.
// ---------------------------------------------------------------------------

import { test, before, after } from 'node:test';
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

// Registered in no particular order, so the manifest's order cannot be what puts them in order.
const MODULES = [
  { id: 'zeta-always', path: 'modules/m/zeta-always.md', always_load: true, triggers: { keywords: [] } },
  { id: 'topic-garden', path: 'modules/t/topic-garden.md', triggers: { keywords: [ 'garden', 'compost' ] } },
  { id: 'mid-mandatory', path: 'modules/m/mid-mandatory.md', mandatory: true, triggers: { keywords: [] } },
  { id: 'Topic-tides', path: 'modules/t/topic-tides.md', triggers: { keywords: [ 'tides', 'harbour' ] } },
  { id: 'alpha-always', path: 'modules/m/alpha-always.md', always_load: true, triggers: { keywords: [] } },
  { id: 'topic-violin', path: 'modules/t/topic-violin.md', triggers: { keywords: [ 'violin', 'scales' ] } },
  { id: 'meta-self-check', path: 'modules/meta/meta-self-check.md', triggers: { keywords: [] } },
];
const BODY = ( id ) => `# ${ id }\r\nBODY-OF-${ id }\r\n`;

let root = null;
before( () => {
  root = mkdtempSync( join( tmpdir(), 'wo-122101-' ) );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  write( 'CORE.md', '# Core\nThe core.\n' );
  for ( const m of MODULES ) write( m.path, BODY( m.id ) );
  write( 'MANIFEST.json', JSON.stringify( { budget: {}, modules: MODULES } ) );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
} );
after( () => rmSync( root, { recursive: true, force: true } ) );

const compile = async ( query ) => JSON.parse( ( await SM.handleSkillCompile( { query, context_hint: query.slice( 0, 60 ), session_id: 's1', module_access_level: 'full' } ) ).content[ 0 ].text );

test( 'cacheOrder: every-compile first, then the rest, each by code unit; the input order does not matter', () => {
  const every = new Set( [ 'b', 'a' ] );
  const want = [ 'a', 'b', 'Z', 'c' ];
  for ( const ids of [ [ 'c', 'b', 'Z', 'a' ], [ 'a', 'Z', 'c', 'b' ], [ 'Z', 'c', 'a', 'b', 'c' ] ] ) assert.deepEqual( SM.cacheOrder( ids, every ), want, ids.join( ',' ) );
  assert.deepEqual( SM.cacheOrder( [] ), [] );
  assert.deepEqual( SM.cacheOrder( [ 'é', 'e', 'f' ] ), [ 'e', 'f', 'é' ], 'by code unit, not by locale' );
  assert.match( SM.CACHE_ORDER_KEY, /by module id/ );
} );

test( 'E5: the compile loads every-compile modules first, then the selected, each by id, and names the two groups', async () => {
  const r = await compile( 'how are the tides at the harbour, and the garden compost?' );
  assert.deepEqual( r.modules_loaded, [ 'alpha-always', 'mid-mandatory', 'zeta-always', 'Topic-tides', 'topic-garden', 'meta-self-check' ] );
  assert.deepEqual( r.module_order.every_compile, [ 'alpha-always', 'mid-mandatory', 'zeta-always' ] );
  assert.deepEqual( r.module_order.selected, [ 'Topic-tides', 'topic-garden' ] );
  assert.equal( r.module_order.key, SM.CACHE_ORDER_KEY );
  const at = ( id ) => r.content.indexOf( `BODY-OF-${ id }` );
  assert.ok( [ 'alpha-always', 'mid-mandatory', 'zeta-always', 'Topic-tides', 'topic-garden' ].every( ( id, i, a ) => i === 0 || at( a[ i - 1 ] ) < at( id ) ), 'the text is in the same order' );
} );

test( 'F3: two compiles of different questions share CORE and the every-compile group byte for byte', async () => {
  const a = await compile( 'how are the tides at the harbour?' );
  const b = await compile( 'which violin scales should I practise?' );
  const end = ( r ) => { const i = r.content.indexOf( 'BODY-OF-zeta-always' ); return r.content.indexOf( '\n', i ) + 1; };
  assert.equal( end( a ), end( b ) );
  assert.equal( a.content.slice( 0, end( a ) ), b.content.slice( 0, end( b ) ) );
  assert.notEqual( a.content, b.content, 'the selected modules differ' );
  assert.match( a.content.slice( 0, end( a ) ), /\r\n/, 'a module\'s own line endings are carried as they are, the same each time' );
  const again = await compile( 'how are the tides at the harbour?' );
  assert.equal( again.content, a.content, 'the same question compiles to the same bytes' );
} );

test( 'the endpoint passes module_order on to the gateway', () => {
  const src = readFileSync( join( ROOT, 'src', 'server-http.js' ), 'utf8' ).replace( /\r\n/g, '\n' );
  const handler = src.slice( src.indexOf( 'app.post("/ti-skill-compile"' ), src.indexOf( '\n});', src.indexOf( 'app.post("/ti-skill-compile"' ) ) );
  const code = handler.replace( /^\s*\/\/.*$/gm, '' );
  assert.match( code, /module_order:\s+parsed\.module_order\s+\|\| null,/ );
} );
