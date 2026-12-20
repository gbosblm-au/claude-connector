#!/usr/bin/env node
/**
 * scripts/verify-wo-2026-12-15-01-mutations.mjs   (claude-connector v13.69.0)
 *
 * WORK-ORDER-2026-12-15-01, with Brian's rulings "Delete the file read",
 * "Delete sync, refuse all writers", "the connector's own personality_write
 * SHOULD WRITE ONLY TO THE POSTGRES TABLE" and "Absent fine, present stale".
 * Each mutation puts back one thing the order removed, or breaks one thing it
 * added, on a scratch copy; its probe must go red there and be green on the
 * unmutated tree (scripts/mutation-verifier.mjs).
 *
 *   node scripts/verify-wo-2026-12-15-01-mutations.mjs [claim]
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-15-01.test.js';
const TS = 'src/tests/wo-2026-12-15-01-search.test.js';
const TA = 'src/tests/skill-audit-personality.test.js';
const SM = 'src/tools/skill-modular.js';
const SH = 'src/server-http.js';
const SEARCH = 'scripts/wo-2026-12-15-01-personality-reader-search.mjs';

const m = ( claim, name, test, pattern, file, find, replace ) => ( { claim, name, test, pattern, edits: [ { file, find, replace } ] } );

const SYNC_BACK = '// ---------------------------------------------------------------------------\n'
  + '// Layer 0: Person Prior (v11.3.0; v13.59.0, WORK-ORDER-2026-12-13-03 Part E)\n';

const MUTATIONS = [
  m( 'R4', 'the startup sync is put back', T, 'sends nothing', SM, SYNC_BACK,
    '( async () => { const p = getModularPaths(); if ( existsSync( p.personalityFile ) ) await fetch( `${ process.env.TS_TENANT_GATEWAY_URL }/personality/write`, { method: \'POST\', body: JSON.stringify( { api_key: process.env.TS_CLIENT_API_KEY, content: readFileSync( p.personalityFile, \'utf8\' ) } ) } ); } )();\n' + SYNC_BACK ),
  m( 'R3', 'the compile reads the file again', T, 'is not in the compiled skill or its parts', SM,
    '  const parts = [core];\n',
    "  const parts = existsSync(paths.personalityFile) ? [core, '\\n\\n' + cachedReadFile(paths.personalityFile).trim()] : [core];\n" ),
  m( 'R4', 'personality_write writes the file as well', T, 'the file is untouched', SM,
    '    const res = await profileWriteRemote({\n',
    "    writeFileSync(getModularPaths().personalityFile, String(content || ''), 'utf8');\n    const res = await profileWriteRemote({\n" ),
  m( 'R4', 'the call\'s identity is ignored', T, 'with the call\'s tenant and user', SM,
    '  const { tenantId, userId } = resolveSessionIdentity(context, a);\n', '  const { tenantId, userId } = resolveSessionIdentity(null, a);\n' ),
  m( 'R4', 'a write with no user is sent anyway', T, 'no user: nothing is written anywhere', SM,
    '  if (!gatewayConfigured() || !tenantId || !userId) {\n', '  if (!gatewayConfigured() || !tenantId) {\n' ),
  // CHANGED (13.73.0, WORK-ORDER-2026-12-20-01): the anchor follows the code; what is mutated is the same.
  m( 'R4', 'the write is not marked as the model\'s', T, 'with the call\'s tenant and user', SM,
    "      reason, source: 'ai_auto', writer", "      reason, source: 'user_edit', writer" ),
  m( 'R4', 'a replace without base_revision is sent', T, 'replace without base_revision is refused', SM,
    "  if (mode === 'replace' && !hasBase) {\n", "  if (mode === 'replace' && !hasBase && false) {\n" ),
  m( 'R8', 'a discarded merge is reported as written', T, 'a discarded merge is reported as discarded', SM,
    '    const written = res.changed === true;\n', '    const written = true;\n' ),
  m( 'R4', 'the legacy heading is dropped', T, 'the legacy observation form is an append_section', SM,
    "  const section = legacy ? a.observation_label.trim() : (typeof a.section === 'string' ? a.section.trim() : '');\n",
    "  const section = typeof a.section === 'string' ? a.section.trim() : '';\n" ),
  m( 'R4', 'the calibration entry is not sent', T, 'a calibration carries its entry', 'src/tools/ti-tools-client.js',
    "  if (calibration && typeof calibration === 'object' && !Array.isArray(calibration)) body.calibration = calibration;\n", '' ),
  m( 'R4', 'a /restore-modules push writes PERSONALITY.md again', T, 'skips it and writes the rest', SM,
    "    if (logForm.toLowerCase() === 'personality.md') {\n", "    if (logForm.toLowerCase() === 'personality.md' && false) {\n" ),
  m( 'R4', 'POST /restore-personality writes again', T, 'answers 410 after its token check', SH,
    '  return res.status(410).json({ success: false, ...PERSONALITY_FILE_RETIRED });\n',
    '  await handleModulesRestoreFromWp({ files: { "PERSONALITY.md": String(req.body.content || "") } });\n  return res.status(410).json({ success: false, ...PERSONALITY_FILE_RETIRED });\n' ),
  m( 'R5', 'the consistency audit lists the file as injected again', T, 'is stale, not always injected', 'src/tools/module-consistency.js',
    '  const selfCheck = resolutions.find((r) => r.id === \'meta-self-check\');\n',
    "  if (stalePersonality) also.push({ name: 'PERSONALITY.md', bytes: stalePersonality.bytes, why: 'injected after CORE on every compile when present' });\n  const selfCheck = resolutions.find((r) => r.id === 'meta-self-check');\n" ),
  m( 'R5', 'canonical mode counts an absent file as missing', TA, 'canonical mode', 'src/tools/skill.js',
    "    result.files.push(fileInfo(skillPath,       'SKILL.md'));\n    reportPersonalityFile(result, avaDir);\n",
    "    result.files.push(fileInfo(skillPath,       'SKILL.md'));\n    result.files.push(fileInfo(avaDir + 'PERSONALITY.md', 'PERSONALITY.md'));\n" ),
  m( 'R5', 'a present file is not reported stale', TA, 'reported as stale', 'src/tools/skill.js',
    '    res.stale_personality_file = {\n', '    res.stale_personality_file_off = {\n' ),
  m( 'R2', 'a boot-time anonymous function shares the top-level key', TS, 'contexts: a named function', SEARCH,
    '    return outer ? outer.name : \'(top level)\';\n', '    return \'(top level)\';\n' ),
  m( 'C5', 'a prompt reader is not a problem', TS, 'a prompt reader or a writer fails C5', SEARCH,
    "  if ( prompt.length ) problems.push( `C5: still read for a prompt at ${ prompt.map( ( h ) => `${ h.file }:${ h.line }` ).join( ', ' ) }` );\n", '' ),
  m( 'C1', 'an unclassified code hit is not a problem', TS, 'an unclassified code hit and a stale reading are problems', SEARCH,
    "  if ( unclassified.length ) problems.push( `code hits with no classification: ${ unclassified.map( ( h ) => `${ h.file }:${ h.line } (${ h.context })` ).join( ', ' ) }` );\n", '' ),
];

const only = process.argv[ 2 ] || null;
process.exit( verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo-2026-12-15-01-', only } ) );
