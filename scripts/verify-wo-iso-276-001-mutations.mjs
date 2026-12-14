#!/usr/bin/env node
/**
 * scripts/verify-wo-iso-276-001-mutations.mjs   (claude-connector v13.41.0; CHANGED 13.62.0)
 *
 * The named mutations of WO-ISO-276-001 rev 1 A3, connector half (every
 * tenant-mode memory call names the account it acts for), run through
 * scripts/mutation-verifier.mjs: for each, the claim's probe passes on this
 * tree with at least one test executed, the mutation is applied to a scratch
 * copy (each patched text occurring exactly once), and the same probe must
 * then FAIL.
 *
 * Each mutation re-creates a way the connector could fail to name the right
 * account: not sending it, sending without one, replacing a malformed id with
 * a different identity, a process-wide "current user", and a tool call that
 * runs outside its own scope.
 *
 *   npm run wo-iso-276-001:mutations
 *   npm run wo-iso-276-001:mutations -- C-CONN-USER-CONCURRENT
 *
 * CHANGED 13.62.0 (WORK-ORDER-2026-12-14-02 Part A): the process-wide account
 * variable is removed, so the mutations that disabled or preferred it now
 * re-introduce it (each must go red), and the refusal anchors follow the new
 * resolver. The variable's name is assembled at run time in the mutation
 * text, so no source line names it (A-R1).
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );

const T = 'src/tests/memory-user-forwarding.test.js';
const CTX = 'src/utils/callContext.js';
const WPM = 'src/tools-memory/wp-memory.js';
const SERVER = 'src/server-http.js';
const EXPORT = 'src/utils/skillExport.js';
const T_EXPORT = 'src/tests/skill-export-client.test.js';

// The removed variable, as a mutation would read it back.
const READ_REMOVED = "process.env[ [ 'TS', 'CLIENT', 'USER', 'ID' ].join( '_' ) ]";

const MUTATIONS = [
  { claim: 'C-CONN-USER', name: 'the resolved account never put on the request', test: T, pattern: 'forwards the per-call user_id',
    edits: [ { file: WPM, find: '    body.user_id = who.userId;\n', replace: '' } ] },
  // CHANGED 13.62.0: was "the variable never read"; it is now never read by
  // design, so the mutation reads it back as a fallback for a direct call.
  { claim: 'C-CONN-USER-NO-VARIABLE', name: 'the removed variable names the account of a direct call again', test: T, pattern: 'C-CONN-USER-NO-VARIABLE',
    edits: [ { file: CTX, find: '  if ( ! hasTenant || ! hasUser ) {\n',
      replace: `  const fallback = positiveUserId( ${ READ_REMOVED } );\n  if ( ! ctx && fallback !== null ) return { ok: true, tenantId: null, userId: fallback, source: 'env' };\n  if ( ! hasTenant || ! hasUser ) {\n` } ] },
  // CHANGED 13.62.0: was "the configured account preferred over the caller".
  { claim: 'C-CONN-USER', name: 'the removed variable preferred over the gateway context', test: T, pattern: 'tenant and user name the account',
    edits: [ { file: CTX, find: '  const id = positiveUserId( ctx.userId );\n',
      replace: `  const forced = positiveUserId( ${ READ_REMOVED } );\n  if ( forced !== null ) return { ok: true, tenantId: ctx.tenantId, userId: forced, source: 'env' };\n  const id = positiveUserId( ctx.userId );\n` } ] },
  // CHANGED 13.62.0: the refusal is the resolver's own code and reason.
  { claim: 'C-CONN-USER-REFUSE', name: 'a request with no identity sent anyway', test: T, pattern: 'C-CONN-USER-REFUSE',
    edits: [ { file: WPM, find: '    if (!who.ok) {\n      throw new ToolError(who.code, who.reason, 400);', replace: '    if (false) {\n      throw new ToolError(who.code, who.reason, 400);' } ] },
  { claim: 'C-CONN-USER-REFUSE', name: 'the refusal stops saying it never left the process (P6)', test: T, pattern: 'C-CONN-USER-REFUSE',
    edits: [ { file: CTX, find: "const LOCAL = 'Refused in this process before any request: nothing was sent to the gateway.';", replace: "const LOCAL = 'The tenant memory gateway refused the request.';" } ] },
  // CHANGED 13.62.0: anchors follow the new resolver.
  { claim: 'C-CONN-USER-MALFORMED', name: 'a malformed per-call id read as no id at all', test: T, pattern: 'C-CONN-USER-MALFORMED',
    edits: [ { file: CTX, find: "  const hasUser = Boolean( ctx ) && ctx.userId !== null && ctx.userId !== undefined && ctx.userId !== '';",
      replace: '  const hasUser = Boolean( ctx ) && positiveUserId( ctx.userId ) !== null;' } ] },
  { claim: 'C-CONN-USER-GATEWAY-NO-USER', name: 'a gateway call naming a tenant and no user let past the identity check', test: T, pattern: 'C-CONN-USER-GATEWAY-NO-USER',
    edits: [ { file: CTX, find: '  if ( ! hasTenant || ! hasUser ) {\n', replace: '  if ( ! hasTenant ) {\n' } ] },
  { claim: 'C-CONN-USER-NO-TENANT', name: 'a user with no tenant accepted', test: T, pattern: 'C-CONN-USER-NO-TENANT',
    edits: [ { file: CTX, find: '  if ( ! hasTenant || ! hasUser ) {\n', replace: '  if ( ! hasUser ) {\n' } ] },
  { claim: 'C-CONN-USER-CONCURRENT', name: 'a process-wide current user in place of AsyncLocalStorage', test: T, pattern: 'C-CONN-USER-CONCURRENT',
    edits: [
      { file: CTX, find: 'export function runWithCallContext( context, fn ) {\n  return store.run( normalise( context ), fn );\n}',
        replace: 'let processWide = null;\nexport function runWithCallContext( context, fn ) {\n  processWide = normalise( context );\n  return fn();\n}' },
      { file: CTX, find: '  return store.getStore() || null;', replace: '  void store; return processWide;' },
    ] },
  { claim: 'C-EXPORT-CLIENT', name: 'a tenant-mode connector exports the owner directory only (the 13.40.0 export)', test: T_EXPORT, pattern: 'tenant mode: `files` unchanged',
    edits: [ { file: EXPORT, find: '  if ( t && t.isTenantMode && t.tenantId && t.clientDir && existsSync( t.clientDir ) ) {', replace: '  if ( false ) {' } ] },
  { claim: 'C-EXPORT-CLIENT', name: 'the route hands the owner directory as the client directory', test: T_EXPORT, pattern: 'the route builds its body',
    edits: [ { file: SERVER, find: 'clientDir: mp.avaDir.replace(/\\/+$/, "") },', replace: 'clientDir: avaDir },' } ] },
  { claim: 'C-CONN-DISPATCH-SCOPE', name: 'a tool call dispatched outside its own context scope', test: T, pattern: 'C-CONN-DISPATCH-SCOPE',
    edits: [ { file: SERVER, find: '  const result = await runWithCallContext(context, () => dispatchToolCallCore(name, args, context));',
      replace: '  const result = await dispatchToolCallCore(name, args, context);' } ] },
];

const only = process.argv[ 2 ] || null;
const code = verifyMutations( {
  root:          ROOT,
  mutations:     MUTATIONS,
  defaultTest:   T,
  scratchPrefix: 'wo-iso-276-001-mutations-',
  only,
} );
const claims = new Set( MUTATIONS.map( ( m ) => m.claim ) );
console.log( `${ MUTATIONS.length } named mutations over ${ claims.size } claims (WO-ISO-276-001 rev 1 A3, connector half; C-EXPORT-CLIENT for TENAX-2026-10-23-01).` );
process.exit( code );
