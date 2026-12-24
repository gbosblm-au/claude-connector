// src/tools/ti-relational-principles-client.js
// fetches relational principles from the gateway for system prompt assembly
// called during session init, at position 2 (after TVRL, before skill content)
//
// v13.82.0: with the admin key, over the same settings as every other call to
// the gateway. Its route took no key until Gateway 2.465.0, so anyone could read
// these, and write them; it now asks for the one this service already holds.

import { resolveGatewayConfig } from '../utils/gatewayConfig.js';

export async function fetchRelationalPrinciples(tenantId, userId, { fetchImpl = fetch } = {}) {
  if (!tenantId || !userId) {
    console.warn('[ti-relational-principles] no tenantId/userId: skipping');
    return null;
  }
  const cfg = resolveGatewayConfig(process.env, { quiet: true });
  if (!cfg.configured) {
    console.warn(`[ti-relational-principles] not set on this service: ${cfg.missing.join(', ')}. Skipping`);
    return null;
  }

  try {
    const url = `${cfg.url}/ti-relational-principles/${encodeURIComponent(tenantId)}/${encodeURIComponent(userId)}`;
    const res = await fetchImpl(url, {
      headers: { 'Accept': 'application/json', 'X-Admin-Key': cfg.admin_key },
      signal: AbortSignal.timeout(5000),
    });

    if (res.status === 204) return null;          // no principles configured
    if (!res.ok) {
      console.error(`[ti-relational-principles] gateway returned ${res.status}`);
      return null;
    }

    const data = await res.json();
    return data;
  } catch (err) {
    console.error('[ti-relational-principles] fetch failed:', err.message);
    return null;
  }
}
