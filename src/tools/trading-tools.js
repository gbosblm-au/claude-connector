// src/tools/trading-tools.js  (claude-connector v13.80.0, WORK-ORDER-2026-12-23-02)
// ---------------------------------------------------------------------------
// The assistant's six trading tools. Each composes a request and hands it to
// the gateway's /ti-trading-service routes (routes/ti-trading.js there), which
// hold the venue credentials, the limits and the risk engine. This service has
// none of them: it never sees a key, cannot set or raise a limit, cannot
// re-arm a halted sleeve, and can turn the kill switch on and not off.
//
// They act for the user the gateway names with the call, and the gateway
// refuses everyone but the owner of the trading desk.
// ---------------------------------------------------------------------------

import { resolveGatewayConfig } from '../utils/gatewayConfig.js';
import { resolveMemoryUserId } from '../utils/callContext.js';

/** Long enough for the gateway to ask a venue and hear back; a session's own work is done there, not here. */
const TIMEOUT_MS = 60_000;

const reply = ( data, isError = false ) => ( { content: [ { type: 'text', text: JSON.stringify( data ) } ], ...( isError ? { isError: true } : {} ) } );
const fail = ( error_kind, error ) => reply( { ok: false, error_kind, error }, true );

/**
 * Ask the gateway, for the user of this call.
 * @param {string} tool  this tool's name, for the refusal when no user came with the call
 * @param {string} path  under /ti-trading-service
 * @param {object} body
 * @param {{ fetchImpl?: typeof fetch }} [deps]
 */
async function ask( tool, path, body, { fetchImpl = fetch } = {} ) {
  const who = resolveMemoryUserId( tool );
  if ( ! who.ok ) return fail( 'no_user', `${ tool } works only in its owner's signed-in chat.` );
  const cfg = resolveGatewayConfig( process.env, { quiet: true } );
  if ( ! cfg.configured ) return fail( 'gateway_unconfigured', `Not set on this service: ${ cfg.missing.join( ', ' ) }.` );
  let res;
  try {
    res = await fetchImpl( `${ cfg.url }/ti-trading-service${ path }`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Key': cfg.admin_key },
      body: JSON.stringify( { ...body, user_id: String( who.userId ), tenant_id: String( who.tenantId ) } ), signal: AbortSignal.timeout( TIMEOUT_MS ) } );
  } catch {
    // An order may have been taken before the line went quiet. Asking again with the same quote_id is the same order.
    return fail( 'gateway_unreachable', path === '/order' ? 'The gateway did not answer, so whether the order was placed is not known. Look with trading_status. Sending exactly the same call again is safe: it cannot place a second order.' : 'The gateway did not answer.' );
  }
  const out = await res.json().catch( () => null );
  if ( ! out ) return fail( 'gateway_refused', `The gateway answered ${ res.status }.` );
  if ( res.status === 403 ) return fail( 'not_the_owner', out.error || 'Trading is not set up for this user.' );
  // A refusal by the risk engine is an answer, not a fault of the tool: it is given as it stands, with its numbers.
  return reply( out, res.status >= 500 || ( out.ok === false && ! out.refusals ) );
}

const SLEEVE = { type: 'string', enum: [ 'equities', 'crypto' ], description: 'equities (shares and funds, at Interactive Brokers) or crypto (at OKX).' };

// ---------------------------------------------------------------------------
// Definitions
// ---------------------------------------------------------------------------

export const tradingStatusToolDefinition = {
  name: 'trading_status',
  description: 'How the owner\'s trading desk stands: each sleeve\'s phase, envelope, limits, positions, open orders, profit for the day and month, rules, any halt, and the kill switch. The limits come from the risk engine and are the ones that count: read them here before stating one, and do not go by memory. Read only.',
  inputSchema: { type: 'object', properties: {}, required: [] },
};

export const tradingResearchToolDefinition = {
  name: 'trading_research',
  description: 'What the desk knows of the instruments on a sleeve\'s list: the latest quote with its quote_id, time and age, daily indicators worked out from stored history, average volume, holdings, stops and rules. Use before any trading_order: an order must name the quote_id it rests on. A quote marked stale or delayed must be described as such. For news use news_search, after checking sources already ingested.',
  inputSchema: { type: 'object', properties: { sleeve: SLEEVE, symbol: { type: 'string', description: 'One instrument, with more of its history. Leave out for the whole list.' } }, required: [ 'sleeve' ] },
};

export const tradingOrderToolDefinition = {
  name: 'trading_order',
  description: 'Put a decision to the desk: buy, sell, raise_stop, or cancel an open buy. No approval is asked for; the risk engine judges it and either sends it or refuses with the limit and both numbers. Do not try again with a different size to get round a refusal: say what was refused and why. '
    + 'A buy is a limit order with a stop, sized from the distance between them. A sale is at the market. A stop is only ever moved up. The decision is written to a permanent record before anything is sent, and its confidence and claims are scored later, so write what you think and not what sounds sure. Use public information only.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [ 'buy', 'sell', 'raise_stop', 'cancel' ] },
      sleeve: SLEEVE,
      symbol: { type: 'string', description: 'As it is on the list, such as BHP or BTC-USDT.' },
      exchange: { type: 'string', description: 'Only when the same symbol is on the list twice.' },
      quote_id: { type: 'string', description: 'The quote this rests on, from trading_research. Needed for all but cancel.' },
      limit_price: { type: 'number', description: 'buy: the most to pay.' },
      stop_price: { type: 'number', description: 'buy: where it is sold if it goes wrong. raise_stop: the new, higher level.' },
      risk_fraction: { type: 'number', minimum: 0.01, maximum: 1, description: 'buy: the share of the risk allowed on one trade to use. Default 1. The size follows from it and the stop.' },
      qty: { type: 'number', description: 'buy or sell: an exact quantity instead. It is refused if it breaks a limit.' },
      fraction: { type: 'number', minimum: 0.01, maximum: 1, description: 'sell: the share of the holding. Default all of it.' },
      decision: {
        type: 'object',
        description: 'The decision record. thesis always. For a buy, all of it.',
        properties: {
          thesis: { type: 'string', description: 'Why, in two or three sentences.' },
          expected: { type: 'object', properties: { target_price: { type: 'number' }, by: { type: 'string', description: 'YYYY-MM-DD' } }, required: [ 'target_price', 'by' ] },
          confidence: { type: 'number', minimum: 0.05, maximum: 0.99, description: 'The chance the target is reached by then.' },
          wrong_if: { type: 'string', description: 'What would prove it wrong.' },
          predictors: { type: 'array', maxItems: 8, description: 'The indicators it rests on. Their values are worked out and recorded by the desk.', items: { type: 'object', properties: { name: { type: 'string', enum: [ 'sma', 'ema', 'rsi', 'atr', 'high', 'low', 'change_pct', 'volume_ratio' ] }, n: { type: 'integer', minimum: 1, maximum: 250 }, span: { type: 'string', enum: [ '1d', '5m' ] } }, required: [ 'name', 'n', 'span' ] } },
          claims: { type: 'array', maxItems: 6, description: 'The facts it rests on that can be checked later.', items: { type: 'object', properties: { claim: { type: 'string' }, check_on: { type: 'string', description: 'YYYY-MM-DD' } }, required: [ 'claim', 'check_on' ] } },
        },
        required: [ 'thesis' ],
      },
      believes: { type: 'object', description: 'What you take the position, envelope or a limit to be. The engine uses its own number and records any difference.', properties: { position: { type: 'number' }, envelope: { type: 'number' }, limits: { type: 'object' } } },
      order_id: { type: 'integer', description: 'cancel: the order.' },
      why: { type: 'string', description: 'cancel: the reason.' },
    },
    required: [ 'action' ],
  },
};

export const tradingRuleToolDefinition = {
  name: 'trading_rule',
  description: 'List, save or retire the rules that code watches between sessions, with nobody present. A rule buys on a crossing, sells at a level, or trails a stop. When it fires its order goes through the same risk engine and counts against the same daily limits. Saving with a key makes a new version of that rule.',
  inputSchema: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: [ 'list', 'save', 'retire' ] },
      sleeve: SLEEVE,
      symbol: { type: 'string', description: 'save: the instrument it watches.' },
      key: { type: 'string', description: 'retire: the rule. save: the rule this is a new version of.' },
      why: { type: 'string', description: 'retire: the reason.' },
      spec: {
        type: 'object',
        description: 'save: watch is { what: "price", above or below }, { what: "indicator" or "price_vs_indicator" (per cent), indicator: { name, n, span }, above or below } or { what: "trail", pct }. do is buy, sell or raise_stop (with trail). buy needs stop_pct and may give risk_fraction and limit_over_ask_pct. sell may give fraction. Any may give band_pct, max_fires_per_day, min_interval_s and until. reason says why it exists.',
        properties: { watch: { type: 'object' }, do: { type: 'string', enum: [ 'buy', 'sell', 'raise_stop' ] }, stop_pct: { type: 'number' }, risk_fraction: { type: 'number' }, limit_over_ask_pct: { type: 'number' }, fraction: { type: 'number' }, band_pct: { type: 'number' }, max_fires_per_day: { type: 'integer' }, min_interval_s: { type: 'integer' }, until: { type: 'string' }, reason: { type: 'string' } },
        required: [ 'watch', 'do', 'reason' ],
      },
    },
    required: [ 'op' ],
  },
};

export const tradingKillToolDefinition = {
  name: 'trading_kill',
  description: 'Turn the kill switch ON: from the next moment no order of any kind is sent, by anyone, in either sleeve, and open buys are cancelled. Positions stay, and so do the stops already resting at the venue. Use at once when the owner says stop, or when something looks wrong. Only the owner can turn it off, on the Trading page.',
  inputSchema: { type: 'object', properties: { reason: { type: 'string' } }, required: [ 'reason' ] },
};

export const tradingReportToolDefinition = {
  name: 'trading_report',
  description: 'The desk\'s own records, newest first: daily (one a day), monthly (return against the benchmark, turnover, hit rate, slippage, drawdown, refusals by limit, calibration), decisions (with refusals), breaches, sessions, scores. The record is the authority on what was decided and why: quote it and do not reconstruct it.',
  inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: [ 'daily', 'monthly', 'decisions', 'breaches', 'sessions', 'scores' ] }, sleeve: SLEEVE, limit: { type: 'integer', minimum: 1, maximum: 50 } }, required: [ 'kind' ] },
};

export const tradingToolDefinitions = [ tradingStatusToolDefinition, tradingResearchToolDefinition, tradingOrderToolDefinition, tradingRuleToolDefinition, tradingKillToolDefinition, tradingReportToolDefinition ];

// ---------------------------------------------------------------------------
// Handlers: only the fields a tool names are passed on
// ---------------------------------------------------------------------------

const pick = ( args, keys ) => Object.fromEntries( keys.filter( ( k ) => args?.[ k ] !== undefined && args[ k ] !== null ).map( ( k ) => [ k, args[ k ] ] ) );

export const handleTradingStatus = ( args, deps ) => ask( 'trading_status', '/status', {}, deps );
export const handleTradingResearch = ( args, deps ) => ask( 'trading_research', '/research', pick( args, [ 'sleeve', 'symbol', 'exchange' ] ), deps );
export const handleTradingOrder = ( args, deps ) => ask( 'trading_order', '/order', pick( args, [ 'action', 'sleeve', 'symbol', 'exchange', 'quote_id', 'limit_price', 'stop_price', 'risk_fraction', 'qty', 'fraction', 'decision', 'believes', 'order_id', 'why' ] ), deps );
export const handleTradingRule = ( args, deps ) => ask( 'trading_rule', '/rule', pick( args, [ 'op', 'sleeve', 'symbol', 'exchange', 'key', 'why', 'spec' ] ), deps );
export const handleTradingKill = ( args, deps ) => ask( 'trading_kill', '/kill', pick( args, [ 'reason' ] ), deps );
export const handleTradingReport = ( args, deps ) => ask( 'trading_report', '/report', pick( args, [ 'kind', 'sleeve', 'limit' ] ), deps );
