#!/usr/bin/env node
// scripts/verify-release-13-82-0-mutations.mjs   (connector v13.82.0)
// ---------------------------------------------------------------------------
// The security and reliability fixes of 13.82.0, taken away one at a time in a
// scratch copy (scripts/mutation-verifier.mjs). The test that holds each has to
// fail.
//
// Usage: node scripts/verify-release-13-82-0-mutations.mjs [CLAIM]
// ---------------------------------------------------------------------------

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const S = 'src/tests/request-safety.test.js';
const P = 'src/tests/hostile-pages.test.js';
const R = 'src/tests/file-reach.test.js';
const M = 'src/tests/module-files.test.js';
const I = 'src/tests/module-intake.test.js';
const H = 'src/server-http.js';
const m = ( claim, name, test, file, find, replace ) => ( { claim, name, test, pattern: '.', edits: [ { file, find, replace } ] } );

const MUTATIONS = [
  m( 'BODY', 'a stranger may have a large body read', S, H, 'allowsLarge: allowsLargeBody, known: knownCaller,', 'allowsLarge: allowsLargeBody, known: () => true,' ),
  m( 'BODY', 'nobody may', S, H, 'allowsLarge: allowsLargeBody, known: knownCaller,', 'allowsLarge: allowsLargeBody, known: () => false,' ),
  m( 'BODY', 'a large one from a stranger is waited for', S, 'src/middleware/bodyGate.js', 'if ( Number( req.headers[ \'content-length\' ] ) > most ) return next();', '' ),
  m( 'BODY', 'the archive is read before its key', S, 'src/routes/volume-snapshot.js', '(req, res, next) => { if (authorise(req, res)) next(); },', '' ),
  m( 'UPLOAD', 'a file is taken from anyone', S, H, "  if (!holdsKey(req)) {\n    const pass = uploadPass(req);", "  if (false) {\n    const pass = uploadPass(req);" ),
  m( 'UPLOAD', 'the list is for anyone', S, H, "  if (!holdsKey(req)) return res.status(401).json({ error: 'A key of this connector is needed to list uploads.' });", '' ),
  m( 'UPLOAD', 'a pass never ends', S, 'src/utils/uploadGrant.js', 'if ( exp <= now ||', 'if (' ),
  m( 'UPLOAD', 'a pass may be good for years', S, 'src/utils/uploadGrant.js', '|| exp > now + MAX_GRANT_SECONDS ', '' ),
  m( 'UPLOAD', 'its signature is not looked at', S, 'src/utils/uploadGrant.js', '|| ! timingSafeEqual( got, want )', '' ),
  m( 'PAGES', 'an error is written into a page as it came', S, H, '${html(error)}</p><p>${html(error_description)}', '${error}</p><p>${error_description || ""}' ),
  m( 'PAGES', 'any address is followed at once', S, H, 'if (target !== SAFE_FALLBACK && !clickSignatureOk(', 'if (false && !clickSignatureOk(' ),
  m( 'PAGES', 'the signature does not cover the address', S, 'src/utils/tracking.js', '\\n${originalUrl}`', '`' ),
  m( 'HOOK', 'with no secret it is open', S, H, 'if (!config.webhookSecret.trim()) {', 'if (false) {' ),
  m( 'SESSION', 'a session that has ended is a mistake of the client', S, H, 'res.status(404).json({ jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null });', 'res.status(400).json({ jsonrpc: "2.0", error: { code: -32000, message: "Bad Request" }, id: null });' ),
  m( 'SESSION', 'one in use is closed', S, 'src/utils/mcpSessions.js', 's.busy += 1;', '' ),
  m( 'SESSION', 'none is ever closed', S, 'src/utils/mcpSessions.js', "if ( ! s.busy && t - s.at > idleMs ) drop( id, 'unused' );", ';' ),
  m( 'SOCKET', 'a dropped connection is nobody\'s to hear', S, 'src/voice/voice-stream-server.js', "socket.on( 'error', () => { socket.destroy(); } );", '' ),
  m( 'DEPTH', 'a page may be as deep as it likes', P, 'src/utils/boundedHtml.js', "if ( ++ depth > MAX_DEPTH ) throw new TooMuch( 'depth' );", '++ depth;' ),
  m( 'DEPTH', 'the limits go on after the page is read', P, 'src/utils/boundedHtml.js', '    guard.done();\n', '' ),
  m( 'DEPTH', 'what was flattened is not judged as hidden', P, 'src/mail/htmlText.js', 'if ( flattened ) hidden.push( out );', '' ),
  m( 'DEPTH', 'links are lost with the tags', P, 'src/utils/boundedHtml.js', "else if ( name === 'a' ) out.push(", "else if ( false ) out.push(" ),
  m( 'DEPTH', 'the answer does not say so', P, 'src/tools/webFetch.js', '      : flattened\n', '      : false\n' ),
  m( 'TEXT', 'each heading is read however long', P, 'src/utils/boundedHtml.js', "if ( left <= 0 ) return ''; ", '' ),
  m( 'TEXT', 'one paragraph runs into the next', P, 'src/tools/leadSearch.js', 'blocks: PAGE_BLOCKS, edge: " \\u0001 "', 'blocks: new Set(), edge: " \\u0001 "' ),
  m( 'TEXT', 'an address before the @ may be any length', P, 'src/tools/leadSearch.js', '(?<![a-zA-Z0-9._%+-])([a-zA-Z0-9._%+-]{1,64}@', '([a-zA-Z0-9._%+-]+@' ),
  m( 'REACH', 'data_load opens anything', R, 'src/tools-stats/dataManagement.js', 'const fp = openableFile(args.file_path);', 'const fp = args.file_path;' ),
  m( 'REACH', 'a file is published from anywhere', R, 'src/tools/wordpressMedia.js', 'filePath = openableFile(args.file_path);', 'filePath = args.file_path;' ),
  m( 'REACH', 'a link out of the folder is followed', R, 'src/utils/openableFile.js', 'const full = resolveContained( root, inside );', 'const full = resolve( root, inside );' ),
  m( 'REACH', 'a script may open its parent\'s settings', R, 'src/guards/proc_guard_boot.py', '    sys.addaudithook(_on_audit)\n', '' ),
  m( 'REACH', 'its child may', R, 'src/guards/proc_guard_boot.py', '    m = _PROC_SECRETS.search(" ".join(str(a) for a in argv or ()))\n    if m:', '    m = None\n    if m:' ),
  m( 'REACH', 'a shell may', R, 'src/guards/proc_guard_boot.py', '    m = _PROC_SECRETS.search(t)\n    if m:', '    m = None\n    if m:' ),
  m( 'REACH', 'node may be read in the image', R, 'Dockerfile', 'RUN chmod 0711 "$(readlink -f "$(command -v node)")"', '' ),
  m( 'LOCK', 'a delete cuts across a restore', M, 'src/tools/module-files.js', "const held = storeHeldElsewhere(args, context, 'module_delete', t.rel);\n  if (held) return { done: false, dry_run: false, ...report, refusals: [held] };\n\n  // The move.", "\n  // The move." ),
  m( 'LOCK', 'so does putting one back', M, 'src/tools/module-files.js', "const held = storeHeldElsewhere(args, context, 'module_restore', t.rel);", 'const held = null;' ),
  m( 'REPLY', 'nobody is told what the intake said', I, 'src/tools/skill-content.js', 'lint_warnings: intake.lint_warnings || []', 'lint_warnings: []' ),
];

const code = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: S, scratchPrefix: 'r13820-', only: process.argv[ 2 ] || null } );
console.log( `${ MUTATIONS.length } named mutations (connector 13.82.0).` );
process.exit( code );
