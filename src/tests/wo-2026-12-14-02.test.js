// src/tests/wo-2026-12-14-02.test.js  (claude-connector v13.62.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-14-02, "the identity that should not be a variable":
// Part A (the account is the gateway's, per call), Part B (the R12 tool and
// the residue search), the read-only census for Part C (C-R6, C-R8) and D-R3
// (compile timing). Part C's one selection change (C-R4) ships in 13.63.0.
//
// Drives the real handlers, scripts and resolver against throwaway volumes
// and stub gateways. Nothing outside temp directories is written.
// ---------------------------------------------------------------------------

import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blank } from './helpers/source-scan.js';

process.env.TS_CLIENT_MODE = 'owner';
process.env.SELF_MODEL_ENABLED = 'false';
process.env.WP_SKILL_URL = '';
process.env.LOG_LEVEL = 'info';

const HERE = dirname( fileURLToPath( import.meta.url ) );
const SRC = join( HERE, '..' );
const ROOT = join( SRC, '..' );

const CTX = await import( '../utils/callContext.js' );
const WPM = await import( '../tools-memory/wp-memory.js' );
const SM = await import( '../tools/skill-modular.js' );
const CS = await import( '../../scripts/wo-2026-12-14-01-ceiling-search.mjs' );
const RS = await import( '../../scripts/wo-2026-12-14-02-residue-search.mjs' );
const SC = await import( '../../scripts/wo-2026-12-14-02-selection-census.mjs' );

/** Source with comment lines removed; string literals kept (blank() empties them). */
const codeOf = ( rel ) => readFileSync( join( SRC, rel ), 'utf8' ).replace( /\r\n/g, '\n' ).split( '\n' ).filter( ( l ) => ! /^\s*(\/\/|\*|\/\*)/.test( l ) ).join( '\n' );

const roots = [];
afterEach( () => { while ( roots.length ) rmSync( roots.pop(), { recursive: true, force: true } ); } );

/** A volume from manifest entries; each entry may carry its body. */
function volume( { modules = [], core = '# Core\n', append = null, tagWeb = {} } ) {
  const root = mkdtempSync( join( tmpdir(), 'wo-121402-' ) );
  roots.push( root );
  const ava = join( root, 'skill', 'ava' );
  const write = ( rel, text ) => { const full = join( ava, rel ); mkdirSync( dirname( full ), { recursive: true } ); writeFileSync( full, text ); };
  write( 'CORE.md', core );
  const entries = modules.map( ( { body, ...e } ) => { const path = e.path || `modules/x/${ e.id }.md`; write( path, body || `# ${ e.id }\n` ); return { path, ...e }; } );
  write( 'MANIFEST.json', JSON.stringify( { budget: {}, tag_web: tagWeb, modules: entries }, null, 2 ) );
  if ( append ) write( 'MANIFEST_APPEND.json', JSON.stringify( append, null, 2 ) );
  write( 'DISPATCH_RULES.json', JSON.stringify( { layer0_mandatory: { rules: [] }, learned_linkages: { rules: [] } } ) );
  process.env.SKILL_FILE_PATH = join( root, 'skill', 'SKILL.md' );
  return ava;
}

async function captured( fn ) {
  const real = process.stderr.write.bind( process.stderr );
  const out = [];
  process.stderr.write = ( chunk ) => { out.push( String( chunk ) ); return true; };
  try { return [ await fn(), out.join( '' ).split( '\n' ).filter( Boolean ) ]; }
  finally { process.stderr.write = real; }
}

// A stub gateway for the memory calls.
const gwCalls = [];
let gw;
before( async () => {
  gw = createServer( ( req, res ) => {
    let body = '';
    req.on( 'data', ( c ) => { body += c; } );
    req.on( 'end', () => {
      gwCalls.push( { method: req.method, path: req.url.split( '?' )[ 0 ], body: body ? JSON.parse( body ) : null } );
      res.writeHead( 200, { 'Content-Type': 'application/json' } );
      res.end( JSON.stringify( { categories: [], entries: [], total: 0, by_category: {} } ) );
    } );
  } );
  await new Promise( ( r ) => gw.listen( 0, '127.0.0.1', r ) );
} );
after( async () => { await new Promise( ( r ) => gw.close( r ) ); } );
const withGateway = async ( fn ) => {
  const keys = [ 'TS_TENANT_GATEWAY_URL', 'TS_CLIENT_API_KEY' ];
  const saved = Object.fromEntries( keys.map( ( k ) => [ k, process.env[ k ] ] ) );
  process.env.TS_TENANT_GATEWAY_URL = `http://127.0.0.1:${ gw.address().port }`;
  process.env.TS_CLIENT_API_KEY = 'test-key-not-a-secret';
  gwCalls.length = 0;
  try { return await fn(); } finally { for ( const k of keys ) { if ( saved[ k ] === undefined ) delete process.env[ k ]; else process.env[ k ] = saved[ k ]; } }
};

// ===========================================================================
// Part A: the identity is the gateway's, per call
// ===========================================================================

describe( 'Part A: the account a memory call acts for', () => {
  test( 'A-R1: no live source file in the connector names the removed variable (derived search)', () => {
    const hits = [];
    for ( const f of CS.walk( ROOT, [], { exts: new Set( [ ...CS.TEXT_EXT, ...CS.CODE_EXT, '.example', '.toml' ] ) } ) ) {
      const rel = f.path.slice( ROOT.length + 1 ).replace( /\\/g, '/' );
      for ( const h of CS.hitsIn( readFileSync( f.path, 'utf8' ), RS.IDENTITY_PATTERNS ) ) hits.push( { rel, kind: RS.identityHitKind( rel ), line: h.line } );
    }
    assert.deepEqual( hits.filter( ( h ) => h.kind === 'live' ), [] );
    assert.ok( hits.every( ( h ) => /^(CHANGELOG-|DELIVERY-)/.test( h.rel ) ), JSON.stringify( hits ) );
  } );

  test( 'A-R2, A-R3: every memory call site in the transport names its caller, and the identity is resolved before the configuration is read (comment-free source)', () => {
    const code = codeOf( 'tools-memory/wp-memory.js' );
    const calls = [ ...code.matchAll( /\bwpFetch\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g ) ].map( ( m ) => m[ 1 ] ).filter( ( a ) => ! /^path, options/.test( a ) );
    // The derived search found ten call sites in 13.61.0; the tenth was the
    // health snapshot's account-less /stats call, removed by A-R5.
    assert.equal( calls.length, 9, 'the nine memory call sites' );
    for ( const c of calls ) assert.match( c, /'memory_[a-z_]+'\s*$/, c );
    const fetchFn = code.slice( code.indexOf( 'async function wpFetch(' ) );
    assert.ok( fetchFn.indexOf( 'resolveMemoryUserId(caller)' ) < fetchFn.indexOf( 'getGatewayConfig()' ), 'identity first' );
    assert.doesNotMatch( code, /getWpMemoryHealthSnapshot|process\.env\.[A-Z_]*USER/ );
  } );

  test( 'A-R2: inside a gateway context the call names that user; the tenant is required with it', async () => {
    await withGateway( async () => {
      await CTX.runWithCallContext( { tenant_id: 'ava', user_id: '38' }, () => WPM.handleWpMemoryList( {} ) );
      assert.deepEqual( gwCalls.map( ( c ) => [ c.path, c.body.user_id ] ), [ [ '/memory/list', 38 ] ] );
    } );
  } );

  test( 'A-R4, P6: memory_write without an identity is refused as itself, not as an unreadable store, and nothing is sent', async () => {
    await withGateway( async () => {
      let err;
      try { await WPM.handleWpMemoryWrite( { category: 'facts', key: 'k', value: 'a fact about the garden shed' } ); } catch ( e ) { err = e; }
      assert.ok( err, 'refused' );
      assert.equal( err.code, 'MEMORY_IDENTITY_UNAVAILABLE' );
      assert.match( err.message, /^memory_write: no identity was available/ );
      assert.match( err.message, /nothing was sent to the gateway\.$/ );
      assert.doesNotMatch( err.message, /gateway returned|gateway refused/i );
      assert.equal( gwCalls.length, 0 );
    } );
  } );

  test( 'A-R4: each refusal code is named and exported', () => {
    assert.deepEqual( { ...CTX.MEMORY_IDENTITY_CODES }, { UNAVAILABLE: 'MEMORY_IDENTITY_UNAVAILABLE', INVALID: 'MEMORY_IDENTITY_INVALID' } );
    assert.equal( CTX.MEMORY_IDENTITY_SOURCE, 'gateway_request_context' );
  } );

  test( 'A-R5, A.3: the probe asks /health/live only, sends no key, and says what it did not verify; a dead gateway is reported, never thrown', async () => {
    const seen = [];
    const ok = await WPM.probeGatewayReachability( { env: { TS_TENANT_GATEWAY_URL: 'http://g.test', TS_CLIENT_API_KEY: 'k' },
      fetchImpl: async ( url, init ) => { seen.push( [ url, init.method, init.body ] ); return { ok: true, status: 200 }; } } );
    assert.deepEqual( seen, [ [ 'http://g.test/health/live', 'GET', undefined ] ] );
    assert.deepEqual( [ ok.kind, ok.health_check_of_an_account, ok.reachable, ok.status ], [ 'reachability', false, true, 200 ] );
    assert.deepEqual( ok.not_verified, [ ...WPM.REACHABILITY_NOT_VERIFIED ] );
    const down = await WPM.probeGatewayReachability( { env: { TS_TENANT_GATEWAY_URL: 'http://g.test', TS_CLIENT_API_KEY: 'k' }, fetchImpl: async () => { throw new Error( 'ECONNREFUSED' ); } } );
    assert.deepEqual( [ down.reachable, down.error ], [ false, 'ECONNREFUSED' ] );
    const unset = await WPM.probeGatewayReachability( { env: {} } );
    assert.equal( unset.reachable, false );
  } );

  test( 'A-R5: /health names the gateway check memory_gateway_reachability and reads the snapshot synchronously (comment-free source)', () => {
    const code = codeOf( 'server-http.js' );
    assert.match( code, /getMemoryHealthSnapshot = \(\) => memMod\.getMemoryHealthSnapshot\(\);/ );
    assert.doesNotMatch( code, /getMemoryHealthSnapshot = async/ );
    assert.match( code, /name: reachability \? 'memory_gateway_reachability' : 'memory'/ );
  } );

  test( 'A-R6, P2: the compile\'s resolveSessionIdentity is the one in ti-tools-client.js, still used by the compile, and not reimplemented', () => {
    const tools = readFileSync( join( SRC, 'tools', 'ti-tools-client.js' ), 'utf8' );
    assert.match( tools, /export function resolveSessionIdentity\(context = null, args = null\)/ );
    const sm = blank( readFileSync( join( SRC, 'tools', 'skill-modular.js' ), 'utf8' ) );
    assert.match( sm, /identity: resolveSessionIdentity\(context, args\)/ );
    const ctx = blank( readFileSync( join( SRC, 'utils', 'callContext.js' ), 'utf8' ) );
    assert.doesNotMatch( ctx, /resolveSessionIdentity|getCurrentUser|process\.env/ );
  } );
} );

// ===========================================================================
// Part B.1: R12
// ===========================================================================

describe( 'Part B.1: the R12 tool', () => {
  // The paragraph as Ava's dry run showed it: it opens and closes with the
  // sentences the 13.60.0 replacement repeated.
  const PARAGRAPH = 'Measurement is wanted: selection counts, last-selected dates, always_load status and tokens per module. '
    + `${ CS.R12_SENTENCE } The report is read-only.`;
  const MODULE = `# meta-dispatch-immutability\n\n## Telemetry carve-out\n\n${ PARAGRAPH }\n\n## Other\nText.\n`;
  const OLD_REPLACEMENT_13_60_0 = 'Measurement is wanted: selection counts, last-selected dates, always_load status, tokens per module, and the aggregate the loaded set costs. '
    + 'The measurement is reported; it is not scored against a ceiling. The 40,000-token always-load figure was a policy number that no code read, '
    + 'and it was removed on 2026-12-14 because a threshold nothing enforces produces a verdict that is always a failure and never a decision. '
    + 'The report is read-only.';
  const RULING = 'Brian, 2026-12-14: apply the corrected sentence to meta-dispatch-immutability.';

  test( 'B-R1, B-R2, B-R3: substituted in place with the corrected sentence; the first and last sentences each occur once; no duplicates', () => {
    const p = CS.planR12( MODULE );
    assert.equal( p.found, 1 );
    const at = MODULE.indexOf( 'We are at 61' );
    assert.equal( p.next, MODULE.slice( 0, at ) + CS.R12_REPLACEMENT + MODULE.slice( at + CS.R12_SENTENCE.length ) );
    assert.deepEqual( p.duplicates, [] );
    assert.deepEqual( [ p.ends.first.count, p.ends.last.count, p.ends.pass, p.safe ], [ 1, 1, true, true ] );
    assert.equal( p.after_paragraph, `Measurement is wanted: selection counts, last-selected dates, always_load status and tokens per module. ${ CS.R12_REPLACEMENT } The report is read-only.` );
  } );

  test( 'fault two, reproduced: the 13.60.0 replacement in the same place repeats both ends, and the B-R3 check refuses it', () => {
    const at = MODULE.indexOf( 'We are at 61' );
    const oldAfter = PARAGRAPH.slice( 0, PARAGRAPH.indexOf( 'We are at 61' ) ) + OLD_REPLACEMENT_13_60_0 + PARAGRAPH.slice( PARAGRAPH.indexOf( 'We are at 61' ) + CS.R12_SENTENCE.length );
    void at;
    const ends = CS.endsOnce( PARAGRAPH, oldAfter );
    assert.equal( ends.pass, false );
    assert.deepEqual( [ ends.first.count, ends.last.count ], [ 1, 2 ], 'the closing sentence appears twice (the opening one differs in wording here)' );
  } );

  test( 'B-R4, P8: --apply-r12 is refused (exit 8) and nothing is written when a pre-write check fails', async () => {
    const dup = MODULE.replace( 'The report is read-only.', 'It is a measurement, not a score against a ceiling.' );
    const ava = volume( { modules: [ { id: 'meta-dispatch-immutability', path: 'modules/meta/meta-dispatch-immutability.md', body: dup } ] } );
    const file = join( ava, 'modules/meta/meta-dispatch-immutability.md' );
    const { code, report } = await CS.runCeilingSearch( { avaDir: ava, skipCompile: true, applyR12: true, ruling: RULING } );
    assert.equal( code, 8 );
    assert.match( report.r12.why, /^--apply-r12 refused, nothing written: duplicates_after_replacement is not empty/ );
    assert.equal( readFileSync( file, 'utf8' ), dup );
  } );

  test( 'P3, B-R7: --apply-r12 without a ruling naming meta-dispatch-immutability is refused (exit 7) and nothing is written', async () => {
    const ava = volume( { modules: [ { id: 'meta-dispatch-immutability', path: 'modules/meta/meta-dispatch-immutability.md', body: MODULE } ] } );
    const file = join( ava, 'modules/meta/meta-dispatch-immutability.md' );
    for ( const ruling of [ null, '', 'Brian: go ahead.' ] ) {
      const { code, report } = await CS.runCeilingSearch( { avaDir: ava, skipCompile: true, applyR12: true, ruling } );
      assert.equal( code, 7, String( ruling ) );
      assert.match( report.r12.why, /must name meta-dispatch-immutability \(P3\)/ );
    }
    assert.equal( readFileSync( file, 'utf8' ), MODULE );
  } );

  test( 'B-R3: applied under the ruling, the paragraph is read back from the file and quoted, with each end once; the ruling is in the report and the ledger', async () => {
    const ava = volume( { modules: [ { id: 'meta-dispatch-immutability', path: 'modules/meta/meta-dispatch-immutability.md', body: MODULE } ] } );
    const { code, report } = await CS.runCeilingSearch( { avaDir: ava, skipCompile: true, applyR12: true, ruling: RULING } );
    assert.equal( code, 0, JSON.stringify( report.r12 ) );
    assert.equal( report.r12.read_back_paragraph, report.r12.after_paragraph );
    assert.deepEqual( [ report.r12.ends_once_read_back.pass, report.r12.ends_once_read_back.first.count, report.r12.ends_once_read_back.last.count ], [ true, 1, 1 ] );
    assert.equal( report.r12.ruling, RULING );
    const ledger = readFileSync( join( ava, '.ledger', 'mutations.jsonl' ), 'utf8' ).trim().split( '\n' ).map( ( l ) => JSON.parse( l ) );
    assert.match( ledger[ 0 ].reason, /under Brian's ruling: Brian, 2026-12-14: apply the corrected sentence to meta-dispatch-immutability\./ );
  } );

  test( 'the dry run says whether --apply-r12 would be refused, and why', async () => {
    const ava = volume( { modules: [ { id: 'meta-dispatch-immutability', path: 'modules/meta/meta-dispatch-immutability.md', body: MODULE } ] } );
    const { code, report } = await CS.runCeilingSearch( { avaDir: ava, skipCompile: true } );
    assert.equal( code, 0 );
    assert.match( report.r12.why, /^dry run: every pre-write check passes/ );
  } );
} );

// ===========================================================================
// Part B.2: the residue search (B-R5, B-R6, B-R8) and A-R1 on the volume
// ===========================================================================

describe( 'Part B.2: the residue search', () => {
  const MODS = [
    { id: 'meta-code-review-protocol', always_load: true, body: '# Review\nKeep the always-load set within 40,000 tokens.\n' },
    { id: 'meta-test-space-discipline', always_load: true, body: '# Tests\nThe 40,000-token figure was removed on 2026-12-14.\n' },
    { id: 'guaranteed-other', mandatory: true, body: '# Other\nSee 40000.\n' },
    { id: 'plain', body: '# Plain\nStay under 40k.\n' },
  ];

  test( 'B-R5, B-R6, P7: every hit is listed with its classification, compile-input mark and whether the order named it', async () => {
    const ava = volume( { modules: MODS, core: '# Core\nNothing here.\n', append: { modules: [], notes: [ 'always-load budget 40000' ] } } );
    const r = await RS.runResidueSearch( { avaDir: ava } );
    const fig = r.b.hits.filter( ( h ) => h.figure );
    const by = Object.fromEntries( fig.map( ( h ) => [ h.module_id || h.file, [ h.assertion, h.compile_input, h.named_by_order ] ] ) );
    assert.deepEqual( by[ 'meta-code-review-protocol' ], [ 'constraint', true, true ] );
    assert.deepEqual( by[ 'meta-test-space-discipline' ], [ 'history', true, true ] );
    assert.deepEqual( by[ 'guaranteed-other' ], [ 'unclassified', true, false ] );
    assert.deepEqual( by.plain, [ 'constraint', false, false ] );
    assert.deepEqual( by[ 'MANIFEST_APPEND.json' ], [ 'constraint', true, true ] );
    assert.equal( r.b.summary.not_named_by_order, r.b.hits.filter( ( h ) => ! h.named_by_order ).length );
    assert.deepEqual( r.b.summary.named_modules_without_a_hit, [ 'meta-content-loss-export', 'meta-dispatch-immutability' ] );
    assert.match( r.b.rule.basis, /heuristic/ );
  } );

  test( 'B-R8: fails while a constraint or unclassified figure is in a compile input, and passes when only history remains', async () => {
    const bad = await RS.runResidueSearch( { avaDir: volume( { modules: MODS } ) } );
    assert.equal( bad.b.b_r8.pass, false );
    assert.deepEqual( bad.b.b_r8.blocking.map( ( h ) => h.module_id ).sort(), [ 'guaranteed-other', 'meta-code-review-protocol' ] );
    const good = await RS.runResidueSearch( { avaDir: volume( { modules: [ MODS[ 1 ], MODS[ 3 ] ] } ) } );
    assert.equal( good.b.b_r8.pass, true, JSON.stringify( good.b.b_r8 ) );
  } );

  test( 'A-R1 on the volume and --also roots: a live mention fails, a versioned record is history', async () => {
    const name = RS.REMOVED_IDENTIFIER;
    const ava = volume( { modules: [], core: `# Core\nSet ${ name } for the account.\n` } );
    const other = mkdtempSync( join( tmpdir(), 'wo-121402-also-' ) );
    roots.push( other );
    writeFileSync( join( other, 'CHANGELOG-v1.0.0.md' ), `${ name } was set here.\n` );
    writeFileSync( join( other, 'provision.mjs' ), `console.log( '${ name }=' );\n` );
    const r = await RS.runResidueSearch( { avaDir: ava, also: [ other ] } );
    const vol = r.a_r1.hits.filter( ( h ) => h.root === 'volume' );
    assert.deepEqual( vol.map( ( h ) => [ h.file, h.kind ] ), [ [ 'CORE.md', 'live' ] ] );
    const al = r.a_r1.hits.filter( ( h ) => h.root !== 'volume' && h.root !== 'connector' ).map( ( h ) => [ h.file, h.kind ] ).sort();
    assert.deepEqual( al, [ [ 'CHANGELOG-v1.0.0.md', 'history' ], [ 'provision.mjs', 'live' ] ] );
    assert.equal( r.a_r1.summary.pass, false );
    assert.equal( r.a_r1.hits.filter( ( h ) => h.root === 'connector' && h.kind === 'live' ).length, 0, 'the connector itself is clean' );
  } );

  test( 'classifyAssertion states its rule in code', () => {
    assert.equal( RS.classifyAssertion( 'Keep it under 40,000.' ), 'constraint' );
    assert.equal( RS.classifyAssertion( 'It was 40,000.' ), 'history' );
    assert.equal( RS.classifyAssertion( 'See 40000.' ), 'unclassified' );
  } );
} );

// ===========================================================================
// Part C census (read-only) and D-R3
// ===========================================================================

describe( 'Part C census and D-R3: measured, nothing moved', () => {
  test( 'D-R3: the summary line carries the compile\'s wall time and the not-reached measurement\'s share', async () => {
    volume( { modules: [
      { id: 'anchor', always_load: true, triggers: { keywords: [ 'fern' ] } },
      { id: 'neighbour', triggers: { keywords: [ 'fern' ] } },
      { id: 'lexical', triggers: { keywords: [ 'moss' ] } },
    ], tagWeb: { plants: [ 'fern' ] } } );
    const [ res, out ] = await captured( () => SM.handleSkillCompile( { query: 'moss' } ) );
    const s = JSON.parse( out.find( ( l ) => l.includes( '[compile] summary ' ) ).split( '[compile] summary ' )[ 1 ] );
    assert.ok( Number.isFinite( s.timing.compile_ms ) && s.timing.compile_ms > 0 );
    assert.ok( s.timing.not_reached_measure_ms >= 0 && s.timing.not_reached_measure_ms <= s.timing.compile_ms );
    assert.deepEqual( JSON.parse( res.content[ 0 ].text ).summary.timing, s.timing );
    volume( { modules: [ { id: 'lexical', triggers: { keywords: [ 'moss' ] } } ] } );
    const [ , out2 ] = await captured( () => SM.handleSkillCompile( { query: 'moss' } ) );
    const s2 = JSON.parse( out2.find( ( l ) => l.includes( '[compile] summary ' ) ).split( '[compile] summary ' )[ 1 ] );
    assert.equal( s2.timing.not_reached_measure_ms, 0, 'nothing dropped, nothing measured' );
  } );

  test( 'C-R6: the earned-score distribution is read from logged admitted lines, per compile, with the threshold ids; fewer than five is said', async () => {
    const line = ( mods ) => `2026-12-14T00:00:00Z [INFO] [claude-connector] [compile] admitted ${ JSON.stringify( { path: 'compile', modules: mods } ) }`;
    const mods = [
      { module_id: 'a', score_earned: 2, admitting_layer: 'layer1', protected: false },
      { module_id: 'b', score_earned: 6, admitting_layer: 'layer1', protected: true },
      { module_id: 'c', score_earned: 0, admitting_layer: 'layer0', protected: true },
      { module_id: 'd', score_earned: 0, admitting_layer: null, dropped_as: 'association_only' },
    ];
    const dir = mkdtempSync( join( tmpdir(), 'wo-121402-log-' ) );
    roots.push( dir );
    const four = join( dir, 'four.txt' );
    writeFileSync( four, [ ...Array( 4 ) ].map( () => line( mods ) ).join( '\n' ) + '\nnoise\n[compile] admitted {broken\n' );
    const r = await SC.runSelectionCensus( { logs: [ four ] } );
    assert.deepEqual( [ r.c_r6.compiles_read, r.c_r6.meets_minimum, r.c_r6.unparsed_lines ], [ 4, false, 1 ] );
    assert.deepEqual( r.c_r6.histogram_all_compiles, { 0: 4, 2: 4, 6: 4 } );
    assert.deepEqual( r.c_r6.per_compile[ 0 ].lexical_at_threshold, [ 'a' ] );
    assert.equal( r.c_r6.per_compile[ 0 ].dropped, 1 );
    const five = join( dir, 'five.txt' );
    writeFileSync( five, [ ...Array( 5 ) ].map( () => line( mods ) ).join( '\n' ) );
    assert.equal( ( await SC.runSelectionCensus( { logs: [ five ] } ) ).c_r6.meets_minimum, true );
    assert.equal( r.d_r3.with_timing, 0 );
  } );

  test( 'C-R8, C-R9: declarations counted across the merged manifest; the scorer reads regex and subjects and not task_class', async () => {
    const ava = volume( { modules: [
      { id: 'r', triggers: { regex: [ 'x+' ] }, task_class: [ 'build' ] },
      { id: 's', triggers: { subjects: [ 'gardening' ] }, task_class: 'review' },
      { id: 't', task_class: [ 'write' ] },
      { id: 'u', triggers: { keywords: [ 'u' ] } },
    ] } );
    const r = await SC.runSelectionCensus( { logs: [], avaDir: ava } );
    assert.deepEqual( [ r.c_r8.registrations, r.c_r8.triggers_regex.modules, r.c_r8.triggers_subjects.modules, r.c_r8.task_class.modules ], [ 4, 1, 1, 3 ] );
    assert.deepEqual( [ r.c_r8.triggers_regex.scored, r.c_r8.triggers_subjects.scored, r.c_r8.task_class.scored ], [ true, true, false ] );
  } );

  test( 'C-R7, P4: no threshold, multiplier or seed moves in this release', () => {
    assert.deepEqual( { ...SM.DISPATCH_CONSTANTS }, { guaranteed_seed: 10, lexical_admit: 2, high_confidence: 5, tag_web_multiplier: 0.5, co_load_score: 0.7, weak_co_load_score: 0.3, person_prior_score: 3.0, learned_linkage_score: 0.5 } );
  } );
} );

void existsSync;
