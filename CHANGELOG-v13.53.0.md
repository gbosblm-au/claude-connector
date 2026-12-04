# claude-connector 13.53.0

WORK-ORDER-2026-12-03-03 rev 3, Phase 2, items E1.3, E1.4 and E1.5: the connector half. Companion to Gateway 2.405.0. One change, to `src/tools-memory/wp-memory.js`. No other file changes behaviour.

## Changed (`src/tools-memory/wp-memory.js`)

- **`memory_search` in tenant mode forwards what the gateway's search did.**
  - **The defect:** `handleWpMemorySearch` returned `entries`, `count` and `query` and dropped every other field of the gateway's `POST /memory/search` response. A page of word matches reached the model with nothing to say it was a fallback from the phrase, nor how many entries it was drawn from: the shape the order's A2 measured (468 any_term matches presented as a result set).
  - **The fix:** `headline` leads the returned object (Gateway 2.405.0 sets it when the answer is a fallback, `all_terms` or `any_term`, and sends null for a phrase answer). Then `entries`, `count` and `query` as before, then `total`, `population`, `population_exact`, `tier_reached`, `coverage`, `tokens_matched`, `tokens_missed`, `excluded_terms` and `scanned`.
  - **Against an older gateway:** a field the gateway does not send is left out, never set to null or invented. Operational fields (`unfolded`, `norm_version`, `df_ceiling`, `nearest`) stay on the gateway.
  - **Unchanged:** the request (query, category, limit), the per-call user forwarding, and redaction of the entries before injection.

## Tests

- **Added:** `src/tests/memory-search-report-forwarding.test.js`, two tests against a stub gateway: the 2.405.0 response forwarded field by field with the headline first, and a 2.404.0-shaped response forwarded with nothing invented.
- **Mutations:** `scripts/verify-wo-2026-12-03-03-mutations.mjs` (`npm run wo-2026-12-03-03:mutations`): four named mutations (headline, population, excluded terms not forwarded; an absent field invented as null), each demonstrated red with its control green.

## Files

- **Modified:** `src/tools-memory/wp-memory.js`; `package.json` and `package-lock.json` (13.53.0; the mutation script entry)
- **Added:** `src/tests/memory-search-report-forwarding.test.js`; `scripts/verify-wo-2026-12-03-03-mutations.mjs`; this file; `DELIVERY-v13.53.0.json`
