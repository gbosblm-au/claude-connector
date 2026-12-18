#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-18-02-mutations.mjs   (claude-connector v13.72.0)
 *
 * The named mutations of WORK-ORDER-2026-12-18-02 R1, connector half (a
 * registration reads true only once it is read back), run through
 * scripts/mutation-verifier.mjs: each claim's probe passes on this tree, the
 * mutation is applied to a scratch copy, and the same probe must then fail.
 *
 *   node scripts/verify-wo-2026-12-18-02-mutations.mjs
 *   node scripts/verify-wo-2026-12-18-02-mutations.mjs C-RB-FALSE
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-18-02-readback.test.js';
const RB = 'src/utils/sidebarReadBack.js';
const GC = 'src/utils/gatewayConfig.js';
const RT = 'src/tools/render-tools.js';
const ET = 'src/tools/edit-tools.js';
const m = ( claim, name, pattern, file, find, replace ) => ( { claim, name, test: T, pattern, edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  m( 'C-RB-FALSE', 'the script\'s claim is believed without a read-back (P1)', 'no row with the id reads false', RB,
    "  if ( ! reg || typeof reg !== 'object' || reg.registered !== true ) return reg;",
    "  if ( ! reg || typeof reg !== 'object' || reg.registered !== true || true ) return reg;" ),
  m( 'C-RB-FALSE', 'a row that is not found reads true', 'no row with the id reads false', RB,
    '  if ( ! out.found ) {', '  if ( false ) {' ),
  m( 'C-RB-FALSE', 'a row outside the sidebar list reads true', 'a row in another tenant', RB,
    "  if ( ! out.sidebar || true !== out.sidebar.listed ) {", "  if ( false ) {" ),
  m( 'C-RB-FALSE', 'the missing route is not named', 'no read-back route', RB,
    "    if ( 404 === res.status && out && 'Not found.' === out.error ) {", "    if ( false ) {" ),
  m( 'C-RB-FALSE', 'a refused read-back reads true', 'a refusal and a closed port', RB,
    '  if ( ! res.ok ) {', '  if ( 500 === res.status && false ) {' ),
  m( 'C-RB-FALSE', 'a registration with no id is read back anyway', 'before any request', RB,
    '  if ( ! id ) {', '  if ( false ) {' ),
  m( 'C-RB-SCOPE', 'the script\'s tenant comes before the intended sidebar', 'C-RB-SCOPE', RB,
    '  const tenantId = pick( opts.tenantId, reg.tenant_id );', '  const tenantId = pick( reg.tenant_id, opts.tenantId );' ),
  m( 'C-RB-LINKS', 'the signed download link is not sent', 'C-RB-LINKS', RB,
    '  if ( opts.downloadUrl ) body.download_url = String( opts.downloadUrl );\n', '' ),
  m( 'C-RB-UNCLAIMED', 'an unclaimed registration is turned into a read-back', 'C-RB-UNCLAIMED', RB,
    "  if ( ! reg || typeof reg !== 'object' || reg.registered !== true ) return reg;",
    "  if ( ! reg || typeof reg !== 'object' ) return reg;" ),
  m( 'C-RB-DIAGNOSIS', 'a read-back failure is diagnosed as a refusal', 'each read-back outcome', GC,
    '  if ( reg.script_reported && reg.script_reported.registered === true && rb ) {', '  if ( false ) {' ),
  m( 'C-RB-DIAGNOSIS', 'an unread registration is diagnosed as read back', 'each read-back outcome', GC,
    '    if ( rb && rb.read === true ) {', '    if ( true ) {' ),
  m( 'C-RB-DRIVEN', 'the reply carries the script\'s registration, unread', 'F1: the renderer says registered', RT,
    '      sidebar_registration: registration,\n', '      sidebar_registration: envelope?.sidebar_registration,\n' ),
  m( 'C-RB-DRIVEN', 'the renderer contract keeps the unread true', 'F1: the renderer says registered', RT,
    '      renderer_contract: envelope ? ( envelope.sidebar_registration ? { ...envelope, sidebar_registration: registration } : envelope ) : undefined,',
    '      renderer_contract: envelope || undefined,' ),
  m( 'C-RB-DRIVEN', 'the render path reads back without the session\'s tenant', 'read back in the session', RT,
    '        ? spec.tenant_id : sessionTenant,', '        ? spec.tenant_id : undefined,' ),
  m( 'C-RB-DRIVEN', 'the render path sends no link', 'the reply\'s own download link', RT,
    '      downloadUrl, previewUrl,\n    } );', '      previewUrl,\n    } );' ),
  m( 'C-RB-SITES', 'the editor passes its registration through unread', 'C-RB-SITES', ET,
    '    sidebar_registration: registration,\n    // v13.70.0 (Part B)', '    sidebar_registration: envelope?.sidebar_registration,\n    // v13.70.0 (Part B)' ),
  m( 'C-RB-SITES', 'the homework render passes its registration through unread', 'C-RB-SITES', ET,
    '      sidebar_registration: registration,\n      ...( registration ?', '      sidebar_registration: envelope?.sidebar_registration,\n      ...( registration ?' ),
];

const only = process.argv[ 2 ] || null;
const code = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-18-02-', only } );
console.log( `${ MUTATIONS.length } named mutations (WORK-ORDER-2026-12-18-02 R1, connector v13.72.0).` );
process.exit( code );
