// src/tools/skill-occupancy.js  (claude-connector v13.59.0)
// ---------------------------------------------------------------------------
// H-7, TENAX-2026-10-15-01: compile occupancy reporting and body-size listing.
// v13.59.0 (WORK-ORDER-2026-12-13-03 Parts C, D, G): the token ceiling is the
// only ceiling, and it is enforced.
//
// THE CEILING, AND WHERE IT IS DOCUMENTED
// ---------------------------------------
// One ceiling binds the compile: MANIFEST.json budget.max_compiled_tokens, else
// COMPILE_TOKEN_CAP_DEFAULT (700,000). It is a ceiling on the whole assembled
// prompt: CORE, PERSONALITY, every module and the self-check. CORE, PERSONALITY
// and the self-check are charged first; what is left is the specialists'
// allowance, and skill-modular.js layer5Budget demotes whole modules to keep
// the specialists inside it (R11).
//
// Until v13.58.0 the compile had two budgets. The LINE budget
// (budget.max_compiled_lines less core_reserve_lines and frame_lane_lines) was
// the only one that demoted anything; the token cap was measured and reported
// and never enforced. From v13.59.0 no line figure is read for admission and
// nothing is charged in lines (R2 route (b), R5): lines are still counted and
// reported, as lines_returned. There is no always-load ceiling: the policy
// figure skill_consistency_audit C-E once compared the always-load aggregate
// to was read by no compile path and was removed in v13.60.0
// (WORK-ORDER-2026-12-14-01 Part L). C-E still measures that aggregate.
//
// THE ESTIMATOR (R8, R9, R10)
// ---------------------------
// The ceiling is charged on DeepSeek's published ratio, about 0.3 tokens per
// English character (https://api-docs.deepseek.com/quick_start/token_usage:
// "1 English character ≈ 0.3 token"), so a part of c characters is charged
// ceil(c × 0.3) tokens. Until v13.59.0 every figure was ceil(c / 4), four
// characters per token, which counts about a fifth fewer tokens than
// DeepSeek's ratio (1.2 is 0.3 / 0.25). Both are reported on every compile:
// tokens_charged and the occupancy against the ceiling on DeepSeek's basis,
// tokens_quarter on ceil(c / 4) for comparison with earlier figures. Neither
// is a provider count: the model's own count for the whole prompt is what the
// gateway records per turn (token_usage).
//
// TRUNCATION POLICY (written next to the ceiling; the behaviour matches it)
// -------------------------------------------------------------------------
// The compile never cuts text. Over the ceiling, whole modules are demoted, the
// least relevant first (skill-modular.js layer5Budget: own layer-1 score, then
// total score), and each is named on its own log line with its data. The
// protected set (always_load, mandatory, high-confidence, person prior) is
// never demoted: when it alone exceeds the ceiling the body is returned whole
// and over_cap is true, with a marker naming the overrun.
// ---------------------------------------------------------------------------

/** The ceiling when the manifest does not carry budget.max_compiled_tokens (O1). */
export const COMPILE_TOKEN_CAP_DEFAULT = 700000;

/** The arithmetic behind the default, recorded beside it (C5). */
export const COMPILE_TOKEN_CAP_ARITHMETIC = 'Brian, 2026-12-13 (WORK-ORDER-2026-12-13-03 O1): 700,000 = the DeepSeek V4 context window of 1,000,000 tokens '
  + 'less 300,000 held for the largest plausible reply (maximum output 384,000) and system overhead. Charged on DeepSeek\'s published '
  + 'ratio, 0.3 tokens per English character.';

/** DeepSeek's published ratio (R8). */
export const TOKENS_PER_CHAR = 0.3;

/** The estimator the ceiling is charged on, named on every occupancy figure (R8). */
export const TOKEN_ESTIMATOR = 'ceil(chars × 0.3): DeepSeek\'s published ratio, 1 English character ≈ 0.3 token (api-docs.deepseek.com/quick_start/token_usage)';

/** The earlier estimator, still reported for comparison (R9). */
export const QUARTER_ESTIMATOR = 'ceil(chars / 4): four characters per token, about a fifth below DeepSeek\'s ratio';

/** The method label every occupancy figure carries. */
export const OCCUPANCY_METHOD = `assembly_estimate: ${ TOKEN_ESTIMATOR } per assembled part, summed (charged); ${ QUARTER_ESTIMATOR } reported beside it; counted as the compile read each part, not a provider count`;

/** The written policy, returned with every occupancy object. */
export const TRUNCATION_POLICY = 'The compile never cuts text. Over the token ceiling, whole modules are demoted, the least relevant first, and each is named; '
  + 'the protected set is never demoted, so when it alone exceeds the ceiling the body is returned whole and over_cap is true. No line figure is a ceiling. No silent loss.';

/**
 * Tokens charged for a run of characters, on DeepSeek's ratio.
 *
 * @param {number} chars
 * @returns {number}
 */
export function chargeTokens( chars ) {
  const c = Number( chars );
  return Number.isFinite( c ) && c > 0 ? Math.ceil( c * TOKENS_PER_CHAR ) : 0;
}

/**
 * Tokens on the earlier ceil(chars / 4) estimator.
 *
 * @param {number} chars
 * @returns {number}
 */
export function quarterTokens( chars ) {
  const c = Number( chars );
  return Number.isFinite( c ) && c > 0 ? Math.ceil( c / 4 ) : 0;
}

/**
 * Size one assembled part.
 *
 * tokens_est keeps its meaning (ceil(chars / 4)) for every reader built on it;
 * tokens_charged is what the ceiling charges.
 *
 * @param {string} id
 * @param {'core'|'personality'|'module'|'self_check'} role
 * @param {string} text   The exact text appended to the compile.
 * @param {string|null} [path]
 * @returns {{ id: string, role: string, path: string|null, chars: number, lines: number, tokens_est: number, tokens_charged: number }}
 */
export function measurePart( id, role, text, path = null ) {
  const t = String( text ?? '' );
  return {
    id,
    role,
    path,
    chars: t.length,
    lines: t ? t.split( '\n' ).length : 0,
    tokens_est: quarterTokens( t.length ),
    tokens_charged: chargeTokens( t.length ),
  };
}

/**
 * The token ceiling in force and where it came from.
 *
 * @param {object} manifest   The merged manifest.
 * @returns {{ cap: number, source: string, basis: string, arithmetic: string|null }}
 */
export function compileTokenCap( manifest ) {
  const raw = manifest && manifest.budget ? Number( manifest.budget.max_compiled_tokens ) : NaN;
  if ( Number.isFinite( raw ) && raw > 0 ) {
    const note = manifest.budget.max_compiled_tokens_note;
    return { cap: Math.floor( raw ), source: 'MANIFEST.json budget.max_compiled_tokens', basis: TOKEN_ESTIMATOR, arithmetic: typeof note === 'string' && note.trim() ? note.trim() : null };
  }
  return { cap: COMPILE_TOKEN_CAP_DEFAULT, source: 'default (700,000, WORK-ORDER-2026-12-13-03 O1; no budget.max_compiled_tokens in the manifest)', basis: TOKEN_ESTIMATOR, arithmetic: COMPILE_TOKEN_CAP_ARITHMETIC };
}

const pct = ( used, cap ) => ( cap ? Math.round( ( used / cap ) * 1000 ) / 10 : null );

/**
 * The aggregate demotion line (R4, R35): the count, the ceiling that fired,
 * what was charged against it on both bases. The ids are on the per-module
 * lines, not here.
 *
 * @param {{ count: number, cap: number, allowance: number, fixed: number, charged: number, quarter: number }} d
 * @returns {string}
 */
export function demotionMarker( { count, cap, allowance, fixed, charged, quarter } ) {
  return `[compile] ${ count } module(s) demoted by the token ceiling: ${ charged } of ${ cap } tokens charged (${ pct( charged, cap ) }%) on DeepSeek's ratio, `
    + `${ quarter } on ceil(chars / 4) (${ pct( quarter, cap ) }%); CORE, PERSONALITY and the self-check take ${ fixed }, leaving ${ allowance } for specialists; `
    + 'no line figure is a ceiling (lines are counted, not charged)';
}

/**
 * Build the occupancy report for one compile.
 *
 * @param {object} o
 * @param {Array<ReturnType<typeof measurePart>>} o.parts   Every assembled part, in order.
 * @param {ReturnType<typeof compileTokenCap>} o.tokenCap
 * @param {number} o.lineCount     Lines in the returned body.
 * @param {string[]} [o.demoted]   Modules demoted by the token ceiling.
 * @param {string[]} [o.filtered]  Modules removed by the access-level filter.
 * @param {{ allowance: number, fixed: number }|null} [o.ceiling]  The specialists' allowance this compile was held to.
 * @param {'compile'|'recompile'} o.path
 * @returns {object}
 */
export function buildOccupancy( { parts, tokenCap, lineCount, demoted = [], filtered = [], ceiling = null, path } ) {
  const charged = parts.reduce( ( n, p ) => n + ( Number.isFinite( p.tokens_charged ) ? p.tokens_charged : chargeTokens( p.chars ) ), 0 );
  const quarter = parts.reduce( ( n, p ) => n + p.tokens_est, 0 );
  const overCap = charged > tokenCap.cap;
  const markers = [];
  if ( demoted.length ) {
    markers.push( demotionMarker( { count: demoted.length, cap: tokenCap.cap, allowance: ceiling ? ceiling.allowance : null, fixed: ceiling ? ceiling.fixed : null, charged, quarter } ) );
  }
  if ( overCap ) markers.push( `[compile] ${ charged } tokens charged (DeepSeek's ratio) exceeds the ${ tokenCap.cap }-token ceiling by ${ charged - tokenCap.cap }; the protected set is never demoted, so the body is returned whole, not truncated` );
  return {
    path,
    tokens_used: charged,
    tokens_quarter: quarter,
    cap: tokenCap.cap,
    cap_source: tokenCap.source,
    cap_arithmetic: tokenCap.arithmetic || null,
    basis: TOKEN_ESTIMATOR,
    pct_of_cap: pct( charged, tokenCap.cap ),
    pct_of_cap_quarter: pct( quarter, tokenCap.cap ),
    over_cap: overCap,
    method: OCCUPANCY_METHOD,
    ceiling: {
      binding: 'tokens',
      cap: tokenCap.cap,
      ...( ceiling ? { fixed_tokens: ceiling.fixed, specialist_allowance_tokens: ceiling.allowance } : {} ),
    },
    line_budget: {
      enforced: false,
      lines_returned: lineCount,
    },
    modules: [ ...parts ].sort( ( a, b ) => b.tokens_est - a.tokens_est || a.id.localeCompare( b.id ) ),
    truncation: {
      policy: TRUNCATION_POLICY,
      text_truncated: false,
      demoted: [ ...demoted ],
      filtered_by_access: [ ...filtered ],
      markers,
    },
  };
}

/**
 * The occupancy log line (R8, R9): the figure, the estimator it is charged
 * on and its ratio, and the same figure on ceil(chars / 4), on one line.
 *
 * @param {ReturnType<typeof buildOccupancy>} o
 * @returns {string}
 */
export function occupancyLine( o ) {
  const tool = o.path === 'recompile' ? 'skill_recompile' : 'skill_compile';
  return `${ tool }: occupancy ${ o.tokens_used }/${ o.cap } tokens (${ o.pct_of_cap }%) charged as ceil(chars × 0.3), DeepSeek's published 0.3 tokens per character; `
    + `${ o.tokens_quarter } (${ o.pct_of_cap_quarter }%) on ceil(chars / 4), which counts about a fifth fewer; ${ o.modules.length } parts; the token ceiling is the only ceiling`
    + `${ o.truncation.markers.length ? `; ${ o.truncation.markers.join( ' ; ' ) }` : '' }`;
}

export default {
  COMPILE_TOKEN_CAP_DEFAULT, COMPILE_TOKEN_CAP_ARITHMETIC, TOKENS_PER_CHAR, TOKEN_ESTIMATOR, QUARTER_ESTIMATOR,
  OCCUPANCY_METHOD, TRUNCATION_POLICY, chargeTokens, quarterTokens, measurePart, compileTokenCap, demotionMarker, buildOccupancy, occupancyLine,
};
