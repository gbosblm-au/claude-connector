// src/tests/wo-2026-12-15-01.test.js  (claude-connector v13.69.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-15-01, the profile that stopped being a file, with
// Brian's rulings: "Delete the file read" (R3), "Delete sync, refuse all
// writers" (R4), "the connector's own personality_write SHOULD WRITE ONLY TO
// THE POSTGRES TABLE", and "Absent fine, present stale" (R5).
//
//   R4  the startup sync is gone: loading the module with a PERSONALITY.md
//       on the volume and the gateway configured sends nothing;
//   R4  personality_write writes only the gateway's per-user row
//       (POST /ti-tools/profile-write) with the call's identity, never the
//       file; its refusals, discards and failures say so;
//   R4  a /restore-modules push naming PERSONALITY.md is skipped, and
//       POST /restore-personality refuses (410) without writing;
//   R3  the compile does not read a PERSONALITY.md that is on the volume;
//   R5  skill_consistency_audit reports a present file as stale, not injected.
//
// Drives the real handlers against a temporary volume, with fetch stubbed.
// ---------------------------------------------------------------------------

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = mkdtempSync( join( tmpdir(), 'wo-121501-' ) );
const AVA = join( ROOT, 'skill', 'ava' );
const PERSONALITY = join( AVA, 'PERSONALITY.md' );
const STALE = '# Ava Personality Record\n\nLast updated: 2026-09-27\nSession count: 107\n\nSTALE-PROFILE-MARKER\n';

function seed() {
  rmSync( AVA, { recursive: true, force: true } );
  mkdirSync( join( AVA, 'modules', 'meta' ), { recursive: true } );
  writeFileSync( join( AVA, 'CORE.md' ), '# Core\nCareful and direct.\n' );
  writeFileSync( PERSONALITY, STALE );
  writeFileSync( join( AVA, 'modules', 'meta', 'self-check.md' ), '# Self check\nDid I answer?\n' );
  writeFileSync( join( AVA, 'MANIFEST.json' ), JSON.stringify( { budget: {}, modules: [
    { id: 'meta-self-check', path: 'modules/meta/self-check.md', always_load: true, line_count_estimate: 2 } ] } ) );
  writeFileSync( join( AVA, 'MANIFEST_APPEND.json' ), JSON.stringify( { modules: [] } ) );
  writeFileSync( join( AVA, 'DISPATCH_RULES.json' ), JSON.stringify( { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } } ) );
}

// Environment before the first import: the sync read these at load time.
process.env.SKILL_FILE_PATH = join( ROOT, 'skill', 'SKILL.md' );
process.env.TS_CLIENT_MODE = 'owner';
process.env.AVA_PERSON_PRIOR_ENABLED = 'false';
process.env.TS_TENANT_GATEWAY_URL = 'https://gw.example';
process.env.TS_CLIENT_API_KEY = 'k'.repeat( 32 );
process.env.GATEWAY_ADMIN_KEY = 'admin-key-for-test';
delete process.env.TS_TENANT_ID;
seed();

const realFetch = globalThis.fetch;
const sent = [];
let reply = () => ( { status: 200, body: { ok: true, changed: true, outcome: 'written', revision: 27, updated_at: '2026-12-15T05:00:00Z', added: [ 'Tone' ], discarded: [] } } );
globalThis.fetch = async ( url, init = {} ) => {
  sent.push( { url: String( url ), body: init.body ? JSON.parse( init.body ) : null } );
  const r = reply( String( url ) );
  return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body, text: async () => JSON.stringify( r.body ) };
};

const SM = await import( '../tools/skill-modular.js' );
const MC = await import( '../tools/module-consistency.js' );
// Let any load-time promise run before the first assertion.
await new Promise( ( r ) => setTimeout( r, 50 ) );
const sentAtLoad = sent.length;

after( () => { globalThis.fetch = realFetch; rmSync( ROOT, { recursive: true, force: true } ); } );
beforeEach( () => { sent.length = 0; seed(); reply = () => ( { status: 200, body: { ok: true, changed: true, outcome: 'written', revision: 27, updated_at: '2026-12-15T05:00:00Z', added: [ 'Tone' ], discarded: [] } } ); } );

const parse = ( r ) => JSON.parse( r.content[ 0 ].text );
const CTX = { tenant_id: 'truesource', user_id: '7' };

describe( 'R4: the startup sync', () => {
  test( 'loading the module with a PERSONALITY.md and the gateway configured sends nothing', () => {
    assert.equal( sentAtLoad, 0, 'a request was sent when the module loaded' );
  } );
} );

describe( 'R4: personality_write writes only the gateway row', () => {
  test( 'a merge goes to /ti-tools/profile-write with the call\'s tenant and user, and the file is untouched', async () => {
    const r = await SM.handlePersonalityWrite( { mode: 'merge', content: '## Tone\nWarm.', reason: 'tone observed' }, CTX );
    const out = parse( r );
    assert.notEqual( r.isError, true, JSON.stringify( out ) );
    assert.equal( sent.length, 1 );
    assert.equal( sent[ 0 ].url, 'https://gw.example/ti-tools/profile-write' );
    assert.deepEqual( sent[ 0 ].body, { tenant_id: 'truesource', user_id: '7', mode: 'merge', content: '## Tone\nWarm.', reason: 'tone observed', source: 'ai_auto', writer: 'connector:personality_write' } );   // CHANGED (13.73.0, WORK-ORDER-2026-12-20-01 C5): the body names the writer
    assert.deepEqual( [ out.written, out.outcome, out.store, out.revision ], [ true, 'written', 'gateway_postgres', 27 ] );
    assert.equal( readFileSync( PERSONALITY, 'utf8' ), STALE, 'PERSONALITY.md was written' );
  } );

  test( 'with no file on the volume, none is created', async () => {
    rmSync( PERSONALITY );
    await SM.handlePersonalityWrite( { mode: 'append_section', section: 'Pace', content: 'Slow.', reason: 'pace' }, CTX );
    assert.equal( existsSync( PERSONALITY ), false );
    assert.equal( sent.length, 1 );
  } );

  test( 'the legacy observation form is an append_section', async () => {
    const out = parse( await SM.handlePersonalityWrite( { observation: 'Notices pauses.', observation_label: 'On pauses' }, CTX ) );
    assert.deepEqual( sent[ 0 ].body, { tenant_id: 'truesource', user_id: '7', mode: 'append_section', content: 'Notices pauses.', section: 'On pauses', reason: 'personality_write observation: On pauses', source: 'ai_auto', writer: 'connector:personality_write' } );
    assert.match( out.legacy_form, /append_section/ );
  } );

  test( 'a replace carries base_revision and remove_sections; a calibration carries its entry', async () => {
    await SM.handlePersonalityWrite( { mode: 'replace', content: '## A\nx', reason: 'reset', base_revision: 26, remove_sections: [ 'Old' ] }, CTX );
    assert.equal( sent[ 0 ].body.base_revision, 26 );
    assert.deepEqual( sent[ 0 ].body.remove_sections, [ 'Old' ] );
    const cal = { outcome: 'landed', what: 'the joke', evidence: '"ha, yes"' };
    await SM.handlePersonalityWrite( { mode: 'calibration', calibration: cal, reason: 'calibration' }, CTX );
    assert.deepEqual( sent[ 1 ].body.calibration, cal );
    assert.equal( sent[ 1 ].body.mode, 'calibration' );
  } );

  for ( const [ name, args, outcome ] of [
    [ 'replace without base_revision', { mode: 'replace', content: '## A', reason: 'r' }, 'refused_base_revision_required' ],
    [ 'no reason', { mode: 'merge', content: '## A' }, 'refused_reason_required' ],
    [ 'an unknown mode', { mode: 'overwrite', content: '## A', reason: 'r' }, 'refused_invalid_mode' ],
    [ 'append_section without a heading', { mode: 'append_section', content: 'x', reason: 'r' }, 'refused_section_required' ],
    [ 'calibration without its entry', { mode: 'calibration', reason: 'r' }, 'refused_calibration_required' ],
    [ 'a negative base_revision', { mode: 'replace', content: '## A', reason: 'r', base_revision: -1 }, 'refused_invalid_request' ],
    [ 'the retired replace_entry', { observation: 'x', observation_label: 'y', mode: 'replace_entry' }, 'refused_invalid_request' ],
  ] ) {
    test( `${ name } is refused before any request`, async () => {
      const r = await SM.handlePersonalityWrite( args, CTX );
      assert.equal( r.isError, true );
      assert.equal( parse( r ).outcome, outcome );
      assert.equal( sent.length, 0 );
      assert.equal( readFileSync( PERSONALITY, 'utf8' ), STALE );
    } );
  }

  test( 'no user: nothing is written anywhere', async () => {
    const r = await SM.handlePersonalityWrite( { mode: 'merge', content: '## A', reason: 'r' }, { tenant_id: 'truesource' } );
    const out = parse( r );
    assert.equal( r.isError, true );
    assert.equal( out.outcome, 'refused_user_scope_required' );
    assert.match( out.note, /no user_id/ );
    assert.equal( sent.length, 0 );
    assert.equal( readFileSync( PERSONALITY, 'utf8' ), STALE );
  } );

  test( 'a direct call may name its tenant and user', async () => {
    await SM.handlePersonalityWrite( { mode: 'merge', content: '## A', reason: 'r', tenant_id: 'truesource', user_id: '9' } );
    assert.equal( sent[ 0 ].body.user_id, '9' );
  } );

  test( 'a discarded merge is reported as discarded, not as written', async () => {
    reply = () => ( { status: 200, body: { ok: true, changed: false, outcome: 'no_change_superseded_by_merge', revision: 26, discarded: [ 'Tone' ], added: [] } } );
    const r = await SM.handlePersonalityWrite( { mode: 'merge', content: '## Tone\nCool.', reason: 'r' }, CTX );
    const out = parse( r );
    assert.equal( out.written, false );
    assert.equal( out.outcome, 'no_change_superseded_by_merge' );
    assert.deepEqual( out.discarded, [ 'Tone' ] );
    assert.match( out.note, /^DISCARDED: "Tone"/ );
  } );

  test( 'a store refusal comes back with its outcome and the current revision', async () => {
    reply = () => ( { status: 409, body: { ok: false, error: 'refused_stale_base_revision', outcome: 'refused_stale_base_revision', message: 'stale', base_revision: 20, current_revision: 26 } } );
    const r = await SM.handlePersonalityWrite( { mode: 'replace', content: '## A', reason: 'r', base_revision: 20 }, CTX );
    const out = parse( r );
    assert.equal( r.isError, true );
    assert.deepEqual( [ out.written, out.outcome, out.status, out.current_revision ], [ false, 'refused_stale_base_revision', 409, 26 ] );
    assert.match( out.note, /no file is written in its place/ );
    assert.equal( readFileSync( PERSONALITY, 'utf8' ), STALE );
  } );

  test( 'an unreachable gateway writes nothing anywhere', async () => {
    reply = () => { throw new Error( 'ECONNREFUSED' ); };
    const r = await SM.handlePersonalityWrite( { mode: 'merge', content: '## A', reason: 'r' }, CTX );
    assert.equal( r.isError, true );
    assert.equal( parse( r ).outcome, 'unreachable' );
    assert.equal( readFileSync( PERSONALITY, 'utf8' ), STALE );
  } );
} );

describe( 'R4: the WordPress restore paths do not write the file', () => {
  test( 'a /restore-modules push naming PERSONALITY.md skips it and writes the rest', async () => {
    rmSync( PERSONALITY );
    const r = await SM.handleModulesRestoreFromWp( { files: { 'PERSONALITY.md': STALE, 'modules/meta/pushed.md': '# pushed\n' }, source: 'test' } );
    assert.equal( existsSync( PERSONALITY ), false );
    assert.ok( existsSync( join( AVA, 'modules', 'meta', 'pushed.md' ) ) );
    const skip = r.skipped.find( ( s ) => s.path === 'PERSONALITY.md' );
    assert.ok( skip, JSON.stringify( r.skipped ) );
    assert.equal( skip.code, 'PERSONALITY_FILE_RETIRED' );
  } );

  test( 'POST /restore-personality answers 410 after its token check and writes nothing (source)', () => {
    const src = readFileSync( new URL( '../server-http.js', import.meta.url ), 'utf8' ).replace( /\r\n/g, '\n' );
    const start = src.indexOf( 'app.post("/restore-personality"' );
    assert.ok( start > 0 );
    const route = src.slice( start, src.indexOf( '\n});\n', start ) );
    const code = route.split( '\n' ).filter( ( l ) => ! /^\s*\/\//.test( l ) ).join( '\n' );
    assert.ok( code.indexOf( 'constantTimeEquals(providedToken, RAILWAY_RESTORE_TOKEN)' ) < code.indexOf( 'res.status(410)' ) );
    assert.match( code, /return res\.status\(410\)\.json\(\{ success: false, \.\.\.PERSONALITY_FILE_RETIRED \}\);/ );
    assert.ok( ! /handleModulesRestoreFromWp|writeFileSync/.test( code ), 'the route still writes' );
  } );
} );

describe( 'R3: the compile does not read the file', () => {
  test( 'a PERSONALITY.md on the volume is not in the compiled skill or its parts', async () => {
    const r = parse( await SM.handleSkillCompile( { query: 'hello there', session_id: 's1' } ) );
    assert.ok( r.content.startsWith( '# Core\nCareful and direct.\n' ) );
    assert.ok( ! r.content.includes( 'STALE-PROFILE-MARKER' ), 'the stale profile was injected' );
    assert.ok( ! r.occupancy.modules.some( ( m ) => m.id === 'PERSONALITY' || m.role === 'personality' ) );
  } );
} );

describe( 'R5: skill_consistency_audit', () => {
  test( 'a present PERSONALITY.md is stale, not always injected; an absent one is not mentioned', () => {
    const e = MC.runConsistencyAudit( { checks: [ 'C-E' ] } ).advisory[ 'C-E' ];
    assert.ok( ! e.also_always_injected_not_in_aggregate.some( ( x ) => x.name === 'PERSONALITY.md' ) );
    assert.equal( e.stale_personality_file.stale, true );
    assert.equal( e.stale_personality_file.bytes, STALE.length );
    rmSync( PERSONALITY );
    const g = MC.runConsistencyAudit( { checks: [ 'C-E' ] } ).advisory[ 'C-E' ];
    assert.equal( g.stale_personality_file, undefined );
  } );
} );
