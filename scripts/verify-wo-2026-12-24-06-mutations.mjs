#!/usr/bin/env node
// scripts/verify-wo-2026-12-24-06-mutations.mjs   (connector v13.83.0)
// ---------------------------------------------------------------------------
// Held mail moved between the inbox and the Junk folder over IMAP: each check
// and each safeguard taken away one at a time, in a scratch copy
// (scripts/mutation-verifier.mjs), and the test that holds it has to fail.
//
// Usage: node scripts/verify-wo-2026-12-24-06-mutations.mjs [CLAIM]
// ---------------------------------------------------------------------------

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-24-06-imap-junk.test.js';
const OLD = 'src/tests/wo-2026-12-23-01-mail.test.js';
const A3 = 'A3: the mail code can change a mailbox';
const m = ( claim, name, file, find, replace, test = T, pattern = '.' ) => ( { claim, name, test, pattern, edits: [ { file: `src/mail/${ file }`, find, replace } ] } );
const V = 'imap-move.js';

const MUTATIONS = [
  m( 'SAME', 'another message under the number is moved', V, '.messageId !== rfc_message_id )', '.messageId === 0 )' ),
  m( 'SAME', 'a renumbered folder is trusted', V, ' || String( open.box.uidValidity ) !== validity )', ' )' ),
  m( 'SAME', 'what the user marked as deleted is moved', V, "if ( ! m || m.flags?.has( '\\\\Deleted' ) )", 'if ( ! m )' ),
  m( 'SAME', 'a folder open to reading only is written to', V, ' || open.box.readOnly || ', ' || ' ),
  m( 'SAME', 'one already there is moved again', V, "if ( ( path === junk ) === ( to === 'spam' ) )", 'if ( false )' ),
  m( 'SAME', 'any word is a move', V, "if ( ! path || ! [ 'spam', 'inbox' ].includes( to ) ) continue;", 'if ( ! path ) continue;' ),
  m( 'SAFE', 'a server that can do neither is used', V, 'if ( ! canMoveOne( client ) )', 'if ( false )' ),
  m( 'SAFE', 'every server is said to be able', 'imap.js', "return client.capabilities.has( 'MOVE' ) || client.capabilities.has( 'UIDPLUS' );", 'return true;' ),
  m( 'SAFE', 'the original goes although no copy was made', V, 'if ( ! map ) return { ok: false };\n  // The copy', 'if ( false ) return { ok: false };\n  // The copy' ),
  m( 'SAFE', 'MOVE is not used where there is one', V, "if ( client.capabilities.has( 'MOVE' ) )", 'if ( false )' ),
  m( 'SAFE', 'the folder is closed, and what was marked as deleted goes', V, '  } finally {\n    await signOut( client );', '  } finally {\n    await client.mailboxClose();\n    await signOut( client );' ),
  m( 'SAFE', 'a folder is made where there is none', V, "if ( ! junk ) throw new MailError( 'folder_not_found' );", "if ( ! junk ) await client.mailboxCreate( 'Junk' );" ),
  m( 'TOLD', 'a second copy may be made', V, 'results.push( { message_id, to, ok: false, last: true } )', 'results.push( { message_id, to, ok: false } )' ),
  m( 'TOLD', 'a lost connection is counted against the message', V, 'else if ( ! client.usable ) break; //', 'else if ( false ) break; //' ),
  m( 'TOLD', 'the new id is not given', V, '...( at && map.uidValidity ?', '...( false ?' ),
  m( 'TOLD', 'a number that was not given is made up', V, '...( at && map.uidValidity ?', '...( true ?' ),
  m( 'TOLD', 'a round has no time limit', V, 'if ( Date.now() > stopAt || ! client.usable ) break;', 'if ( ! client.usable ) break;' ),
  m( 'FIND', 'a folder that cannot be opened is Junk', 'imap.js', 'list.filter( isUsable ).find( is )', 'list.find( is )' ),
  m( 'FIND', 'mail in Junk does not say so', 'imap.js', "...( f.junk ? [ '\\\\Junk' ] : [] )", '...[]' ),
  m( 'JOB', 'what was known before the read decides', 'poller.js', 'imap: junk?.can_move === true', 'imap: account.can_move === true' ),
  m( 'JOB', 'what the read found is not told', 'poller.js', '...( r.junk ? { junk: r.junk } : {} ), ', '' ),
  m( 'BOUND', 'the reader can move', 'imap.js', 'export async function signOut(', 'export const other = ( c, u ) => c.messageMove( u, \'Trash\', { uid: true } );\nexport async function signOut(', OLD, A3 ),
  m( 'BOUND', 'a message can be marked', V, 'async function carry( client, uid, to ) {', "async function carry( client, uid, to ) {\n  await client.messageFlagsAdd( uid, [ '\\\\Seen' ], { uid: true } );", OLD, A3 ),
  m( 'BOUND', 'a command can be written by hand', V, 'async function carry( client, uid, to ) {', "async function carry( client, uid, to ) {\n  await client.exec( 'EXPUNGE', false );", OLD, A3 ),
  m( 'BOUND', 'something else can start it', 'gmail.js', 'export async function moveGmail(', "export const viaImap = async ( ...a ) => ( await import( './imap-move.js' ) ).moveImap( ...a );\nexport async function moveGmail(", OLD, A3 ),
];

const code = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo1224f-cc-', only: process.argv[ 2 ] || null } );
console.log( `${ MUTATIONS.length } named mutations (connector 13.83.0, held mail to Junk over IMAP).` );
process.exit( code );
