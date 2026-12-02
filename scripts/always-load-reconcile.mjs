#!/usr/bin/env node
/**
 * scripts/always-load-reconcile.mjs   (claude-connector v13.50.0, WORK-ORDER-2026-12-02-03 A4, A5, D1)
 *
 * Run on the connector (it reads the skill volume through getModularPaths(),
 * so SKILL_FILE_PATH, TS_CLIENT_MODE and TS_TENANT_ID apply exactly as they do
 * to skill_compile). Walks every always-load surface, runs one real
 * skill_compile with a query that selects no specialist, and reconciles the
 * declared, registered and loaded sets in both directions. Prints the three
 * lists, every problem, and the floor measured over what was loaded,
 * including CORE.md.
 *
 *   node scripts/always-load-reconcile.mjs [--json out.json]
 *
 * Exit 0 when the sets reconcile, 1 when they do not, 2 when the check could
 * not run. Side effect: the probe compile appends one selection-telemetry
 * record with session_id "always-load-reconcile", as every skill_compile does.
 */

import { writeFileSync } from 'node:fs';

const outIdx = process.argv.indexOf( '--json' );
const out = -1 !== outIdx ? process.argv[ outIdx + 1 ] : null;
if ( -1 !== outIdx && ! out ) {
  console.error( '--json needs a file path' );
  process.exit( 2 );
}

try {
  const { getModularPaths, handleSkillCompile } = await import( '../src/tools/skill-modular.js' );
  const { runAlwaysLoadCheck } = await import( '../src/tools/always-load-census.js' );
  const r = await runAlwaysLoadCheck( { paths: getModularPaths(), compile: handleSkillCompile } );
  console.log( r.text );
  if ( out ) writeFileSync( out, JSON.stringify( { ok: r.ok, reconciliation: r.reconciliation, floor: r.floor, surfaces: r.surfaces }, null, 2 ) + '\n' );
  process.exit( r.ok ? 0 : 1 );
} catch ( err ) {
  console.error( `[always-load] the check could not run: ${ err && err.message }` );
  process.exit( 2 );
}
