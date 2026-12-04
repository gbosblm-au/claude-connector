// src/tests/memory-search-report-forwarding.test.js  (claude-connector v13.53.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-03-03 E1.3, E1.4 and E1.5, the connector half (gateway
// 2.405.0): memory_search in tenant mode forwards what the gateway's search
// did with its entries. Until 13.52.0 only entries and count were forwarded,
// so a page of word matches reached the model with nothing to say it was a
// fallback from the phrase, nor how many entries it was drawn from.
//
// A stub gateway answers POST /memory/search with the fields gateway 2.405.0
// sends; the handler's return is checked field by field, the headline first.
// A second reply in the shape an older gateway sends shows that nothing is
// invented when a field is absent.
// ---------------------------------------------------------------------------

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

const { runWithCallContext } = await import( '../utils/callContext.js' );
const { handleWpMemorySearch } = await import( '../tools-memory/wp-memory.js' );

const HEADLINE = 'FALLBACK MATCH [any_term]: the phrase was not found. 468 entries hold some of the words of the query; 2 shown, best match first. This is a word match, not a recall of the phrase.';
const GATEWAY_2_405 = {
  headline: HEADLINE,
  entries: [ { category: 'conversations', key: 'session_x', value: 'a', rung: 'any_term' }, { category: 'facts', key: 'f', value: 'b', rung: 'any_term' } ],
  count: 2, total: 2, population: 468, population_exact: true, query: 'q',
  tier_reached: 'any_term', coverage: 0.5, tokens_matched: [ 'gilead' ], tokens_missed: [ 'xylophone' ], scanned: 1570, norm_version: 4, nearest: [],
  excluded_terms: [ { term: 'conversation', df: 812, of: 1570 } ], df_ceiling: { applied: true, n: 1570 }, unfolded: 0,
};
const GATEWAY_2_404 = { entries: [ { category: 'facts', key: 'f', value: 'b' } ], count: 1, total: 1, query: 'q', tier_reached: 'raw_phrase', scanned: 9 };

let reply = GATEWAY_2_405;
let server;

before( async () => {
  server = createServer( ( req, res ) => {
    req.resume();
    req.on( 'end', () => {
      res.writeHead( 200, { 'Content-Type': 'application/json' } );
      res.end( JSON.stringify( reply ) );
    } );
  } );
  await new Promise( ( r ) => server.listen( 0, '127.0.0.1', r ) );
  process.env.TS_CLIENT_MODE = 'tenant';
  process.env.TS_TENANT_GATEWAY_URL = `http://127.0.0.1:${ server.address().port }`;
  process.env.TS_CLIENT_API_KEY = 'test-key-not-a-secret';
} );

after( async () => {
  await new Promise( ( r ) => server.close( r ) );
  delete process.env.TS_CLIENT_MODE;
  delete process.env.TS_TENANT_GATEWAY_URL;
  delete process.env.TS_CLIENT_API_KEY;
} );

describe( 'memory_search forwards the search report (WORK-ORDER-2026-12-03-03)', () => {
  test( 'E1.3, E1.4, E1.5: the headline leads, and the tier, population and excluded terms travel', async () => {
    reply = GATEWAY_2_405;
    const out = await runWithCallContext( { tenant_id: 't1', user_id: 38 }, () => handleWpMemorySearch( { query: 'gilead xylophone' } ) );
    assert.equal( Object.keys( out )[ 0 ], 'headline', 'the headline is the first field the model reads' );
    assert.equal( out.headline, HEADLINE );
    assert.equal( out.count, 2 );
    assert.equal( out.entries.length, 2 );
    assert.equal( out.query, 'gilead xylophone' );
    assert.deepEqual( [ out.total, out.population, out.population_exact ], [ 2, 468, true ] );
    assert.deepEqual( [ out.tier_reached, out.coverage, out.scanned ], [ 'any_term', 0.5, 1570 ] );
    assert.deepEqual( out.tokens_matched, [ 'gilead' ] );
    assert.deepEqual( out.tokens_missed, [ 'xylophone' ] );
    assert.deepEqual( out.excluded_terms, [ { term: 'conversation', df: 812, of: 1570 } ] );
    assert.equal( 'unfolded' in out, false, 'operational fields stay on the gateway' );
  } );

  test( 'a field an older gateway does not send is left out, never invented', async () => {
    reply = GATEWAY_2_404;
    const out = await runWithCallContext( { tenant_id: 't1', user_id: 38 }, () => handleWpMemorySearch( { query: 'f' } ) );
    assert.equal( 'headline' in out, false );
    assert.equal( 'population' in out, false );
    assert.equal( 'excluded_terms' in out, false );
    assert.deepEqual( [ out.count, out.total, out.tier_reached, out.scanned ], [ 1, 1, 'raw_phrase', 9 ] );
  } );
} );
