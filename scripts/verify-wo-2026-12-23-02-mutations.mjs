#!/usr/bin/env node
// scripts/verify-wo-2026-12-23-02-mutations.mjs   (connector v13.80.0)
// ---------------------------------------------------------------------------
// The assistant's trading tools: what keeps them to their owner, and to what
// the gateway allows, taken away one thing at a time in a scratch copy
// (scripts/mutation-verifier.mjs). The test that holds it has to fail.
//
// Usage: node scripts/verify-wo-2026-12-23-02-mutations.mjs [CLAIM]
// ---------------------------------------------------------------------------

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-23-02-trading.test.js';
const F = 'src/tools/trading-tools.js';
const m = ( claim, name, find, replace, file = F ) => ( { claim, name, test: T, pattern: '.', edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  m( 'WHO', 'a call that names nobody is asked anyway', "if ( ! who.ok ) return fail( 'no_user',", "if ( false ) return fail( 'no_user'," ),
  m( 'WHO', 'every argument is passed on', "pick( args, [ 'sleeve', 'symbol', 'exchange' ] )", 'args' ),
  m( 'WHO', 'someone else is told it worked', "if ( res.status === 403 ) return fail(", 'if ( false ) return fail(' ),
  m( 'KILL', 'the switch can be asked off', "'/kill', pick( args, [ 'reason' ] )", "'/kill', pick( args, [ 'reason', 'on' ] )" ),
  m( 'ANSWER', 'a refusal is reported as a fault', '( out.ok === false && ! out.refusals )', 'out.ok === false' ),
  m( 'ANSWER', 'a fault is reported as an answer', 'res.status >= 500 || (', 'false && (' ),
  m( 'ANSWER', 'an order with no answer says nothing of it', "path === '/order' ?", 'false ?' ),
  m( 'WIRE', 'a tool is offered with nothing behind it', 'case "trading_order":                return await handleTradingOrder(args);', '', 'src/server-http.js' ),
  m( 'WIRE', 'the tools are not offered', '  ...tradingToolDefinitions,', '', 'src/server-http.js' ),
  m( 'WIRE', 'the decision is dropped from an order', "'fraction', 'decision', 'believes',", "'fraction', 'believes'," ),
  m( 'HOLD', 'this service reads a venue key', "const TIMEOUT_MS = 60_000;", "const TIMEOUT_MS = 60_000;\nexport const key = process.env.TRADING_OKX_LIVE_KEY;" ),
];

const code = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo1223t-cc-', only: process.argv[ 2 ] || null } );
console.log( `${ MUTATIONS.length } named mutations (connector 13.80.0, the trading tools).` );
process.exit( code );
