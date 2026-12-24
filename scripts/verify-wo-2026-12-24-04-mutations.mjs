#!/usr/bin/env node
// scripts/verify-wo-2026-12-24-04-mutations.mjs   (connector v13.79.0)
// ---------------------------------------------------------------------------
// Held mail moved between the inbox and Gmail's Spam folder: each limit on it
// taken away one at a time, in a scratch copy (scripts/mutation-verifier.mjs),
// and the test that holds it has to fail.
//
// Usage: node scripts/verify-wo-2026-12-24-04-mutations.mjs [CLAIM]
// ---------------------------------------------------------------------------

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-24-04-move-spam.test.js';
const OLD = 'src/tests/wo-2026-12-23-01-mail.test.js';
const m = ( claim, name, file, find, replace, test = T, pattern = '.' ) => ( { claim, name, test, pattern, edits: [ { file: `src/mail/${ file }`, find, replace } ] } );

const MUTATIONS = [
  m( 'MOVE', 'it stays in the inbox as well', 'gmail.js', "addLabelIds: [ 'SPAM' ], removeLabelIds: [ 'INBOX' ]", "addLabelIds: [ 'SPAM' ], removeLabelIds: []" ),
  m( 'MOVE', 'what the user deleted is taken out of the bin', 'gmail.js', "! labels || labels.includes( 'TRASH' )", '! labels' ),
  m( 'MOVE', 'one already there is changed again', 'gmail.js', 'const done = there || await', 'const done = await' ),
  m( 'MOVE', 'any word is a move', 'gmail.js', 'if ( ! Object.hasOwn( MOVES, to ) ||', 'if (' ),
  m( 'MOVE', 'a limit is counted against the message', 'gmail.js', "if ( ! [ 'provider_error', 'scope_missing' ].includes( err.code ) ) break;", '' ),
  m( 'MOVE', 'one refusal ends the round', 'gmail.js', "if ( ! [ 'provider_error', 'scope_missing' ].includes( err.code ) ) break;", 'break;' ),
  m( 'MOVE', 'a round has no time limit', 'gmail.js', 'if ( Date.now() > stopAt ) break;\n    if ( ! Object', 'if ( ! Object' ),
  m( 'JOB', 'it is asked for where it is not allowed', 'poller.js', "account.provider !== 'gmail' || account.can_move !== true", "account.provider !== 'gmail'" ),
  m( 'JOB', 'a failed move is a failed mailbox', 'poller.js', "catch ( err ) { log( 'warn', `[mail] account ${ account.id }: held mail was not moved (${ errorCode( err ) })` ); }", 'catch ( err ) { throw err; }' ),
  m( 'JOB', 'the gateway is not told', 'poller.js', "if ( results.length ) await call( `/accounts/${ account.id }/moves/result`, { results } );", '' ),
  m( 'BOUND', 'a second call may change labels', 'gmail.js', 'export async function moveGmail(', "export const other = ( t, i ) => api( t, `/messages/${ i }/modify`, {} );\nexport async function moveGmail(", OLD, 'A3: the mail code holds' ),
  m( 'BOUND', 'it can set a third label', 'gmail.js', "removeLabelIds: [ 'SPAM' ] } }", "removeLabelIds: [ 'SPAM', 'UNREAD' ] } }", OLD, 'A3: the mail code holds' ),
];

const code = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo1224d-cc-', only: process.argv[ 2 ] || null } );
console.log( `${ MUTATIONS.length } named mutations (connector 13.79.0, held mail to Gmail's Spam).` );
process.exit( code );
