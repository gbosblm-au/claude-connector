#!/usr/bin/env node
// scripts/verify-wo-2026-12-24-02-mutations.mjs   (connector v13.78.0)
// ---------------------------------------------------------------------------
// Outlook.com and Microsoft 365 mailboxes: every pin that holds their rules,
// shown able to fail. Run through scripts/mutation-verifier.mjs: each probe
// passes on this tree, the mutation is applied to a scratch copy, and the same
// probe must then fail.
//
// Usage: node scripts/verify-wo-2026-12-24-02-mutations.mjs [CLAIM]
// ---------------------------------------------------------------------------

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-24-02-microsoft.test.js';
const OLD = 'src/tests/wo-2026-12-23-01-mail.test.js';
const m = ( claim, name, pattern, file, find, replace, test = T ) => ( { claim, name, test, pattern, edits: [ { file: `src/mail/${ file }`, find, replace } ] } );

const FIRST = 'a first read takes Inbox and Junk Email';
const GONE = 'a position Microsoft has let go of';
const WAITS = 'what does not fit in one read waits';
const NAMED = 'named folders';
const FILES = 'attachments are a name, a type and a size';
const HEAD = 'a message without its headers';
const NAMES = 'what each refusal is called';
const BACK = 'hands back the newer sign-in';
const KEY = 'sealed with the key it came under';
const AUTH = 'sender checks: Microsoft';
const SEND = 'a confirmed send goes out once as the finished message';
const M = 'microsoft.js';

const MUTATIONS = [
  m( 'READ', 'Junk Email is not known as junk', FIRST, M, "{ at: 'junkemail', spam: true }", "{ at: 'junkemail', spam: false }" ),
  m( 'READ', 'a draft is read as mail', FIRST, M, 'if ( ! g || g.isDraft )', 'if ( ! g )' ),
  m( 'READ', 'a removal is read as a message', FIRST, M, "if ( m.id && ! m[ '@removed' ] )", 'if ( m.id )' ),
  m( 'READ', 'ids change when a message is moved', FIRST, M, 'IdType="ImmutableId", ', '' ),
  m( 'READ', 'the first read has no beginning', FIRST, M, ", $filter: `receivedDateTime ge ${ new Date( now - FIRST_POLL_DAYS * 86_400_000 ).toISOString() }`", '' ),
  m( 'READ', 'a token for reading can send', FIRST, M, "const READ = 'https://graph.microsoft.com/Mail.Read offline_access';", "const READ = 'https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/Mail.Send offline_access';" ),
  m( 'PLACE', 'a page address may be on any host', GONE, M, 'u.origin !== new URL( API ).origin || ', '' ),
  m( 'PLACE', 'a page address may be any path', GONE, M, "! u.pathname.startsWith( '/v1.0/' )", 'false' ),
  m( 'PLACE', 'a position that has gone stops the mailbox', GONE, M, "if ( err.code !== 'position_gone' ) throw err;", 'throw err;' ),
  m( 'PLACE', 'a 410 is any other fault', GONE, M, 'status === 410 || ', '' ),
  m( 'PLACE', 'a position called invalid is any other fault', GONE, M, " || /^(?:syncState|resync)/i.test( code )", '' ),
  m( 'WAIT', 'what did not fit is lost', WAITS, M, 'pending: left }', 'pending: [] }' ),
  m( 'WAIT', 'a message waiting is read twice', WAITS, M, 'const held = new Set( queue.map( ( p ) => p.id ) );', 'const held = new Set();' ),
  m( 'WAIT', 'a folder may be read without end', WAITS, M, 'const MAX_PAGES = 20;', 'const MAX_PAGES = 60;' ),
  m( 'WAIT', 'a read has no time limit', WAITS, M, 'if ( Date.now() > stopAt ) break;', '' ),
  m( 'FOLDER', 'a folder in a folder is not found', NAMED, M, "if ( ! hit && name.includes( '/' ) )", 'if ( false )' ),
  m( 'FOLDER', 'a named junk folder is an ordinary one', NAMED, M, 'spam: hit.id === junk', 'spam: false' ),
  m( 'FOLDER', 'a folder that is not there is passed over', NAMED, M, "if ( ! hit ) throw new MailError( 'folder_not_found', `No such folder: ${ name }.` );", 'if ( ! hit ) continue;' ),
  m( 'FILES', 'an attachment\'s content is asked for', FILES, M, '/attachments?$select=name,contentType,size`', '/attachments`' ),
  m( 'FILES', 'a picture in the text is not counted', FILES, M, " || /\\bcid:/i.test( g.body?.content || '' )", '' ),
  m( 'FILES', 'a message out of scope is read whole', FILES, M, 'if ( wanted && ( ! head || ! wanted( fromGraph( head ).from.address ) ) )', 'if ( false )' ),
  m( 'HEAD', 'a name can add an address', HEAD, M, ".replace( /[\"\\\\\\r\\n]/g, ' ' )", '' ),
  m( 'HEAD', 'the address book\'s name is judged', HEAD, M, 'if ( v && ! headers.has( k ) )', 'if ( v )' ),
  m( 'SAY', 'an expired app secret is put down to the user', NAMES, M, "throw new MailError( 'app_refused' );", "throw new MailError( 'token_revoked' );" ),
  m( 'SAY', 'a revoked sign-in reads as a lost server', NAMES, M, "body?.error === 'invalid_grant' || ", '' ),
  m( 'KEEP', 'the newer sign-in is not handed back', BACK, M, 'onRenewed( refresh );', ';' ),
  m( 'KEEP', 'it is lost when the poll fails', BACK, 'poller.js', '{ ok: false, error_code: code, ...renewed }', '{ ok: false, error_code: code }' ),
  m( 'KEEP', 'it is sealed with another key', KEY, 'credentials.js', 'refresh_token: refreshToken } } ), key );', 'refresh_token: refreshToken } } ), mailKeys().at( -1 ) );' ),
  m( 'KEEP', 'any sealed text is an app registration', KEY, 'credentials.js', "e.kind !== 'client' || ! e.client_id || ! e.client_secret || ", '' ),
  m( 'KEEP', 'the tenant may be any text', KEY, 'credentials.js', " || ! /^[a-z0-9][a-z0-9.-]{0,99}$/i.test( e.tenant || '' )", '' ),
  m( 'AUTH', 'one of two results without a name is believed', AUTH, 'authResults.js', 'unnamed.length === 1 ? unnamed[ 0 ] : null', 'unnamed[ 0 ] || null' ),
  m( 'AUTH', 'a result that names a server is Microsoft\'s', AUTH, 'authResults.js', 'const unnamed = all.filter( ( h ) => ! h.authserv );', 'const unnamed = all;' ),
  m( 'AUTH', 'its first check is read as a server\'s name', AUTH, 'authResults.js', "/^(?:spf|dkim|dmarc|compauth|arc)\\s*=/i.test( parts[ 0 ] || '' )", 'false' ),
  m( 'AUTH', 'a Microsoft mailbox has no server of its own', AUTH, 'poller.js', "if ( account.provider === 'microsoft' ) return MICROSOFT_AUTHSERV;", '' ),
  m( 'SEND', 'no answer reads as not sent', SEND, M, "catch { throw new MailError( 'outcome_unknown' ); }", "catch { throw new MailError( 'connection_failed' ); }" ),
  m( 'SEND', 'a gateway fault reads as not sent', SEND, M, 'if ( res.ok || res.status >= 500 )', 'if ( res.ok )' ),
  m( 'SEND', 'any success is taken as sent', SEND, M, 'if ( res.status === 202 )', 'if ( res.ok )' ),
  m( 'SEND', 'a token for sending can read', SEND, M, "const SEND = 'https://graph.microsoft.com/Mail.Send offline_access';", "const SEND = 'https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/Mail.Read offline_access';" ),
  m( 'BOUND', 'the mail code can move a message', 'A3: the mail code can change a mailbox', M, 'const MAX_PAGES = 20;', 'const MAX_PAGES = 20; export const mv = ( t, i ) => fetch( `${ API }/me/messages/${ i }/move` );', OLD ),
];

const code = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo1224b-cc-', only: process.argv[ 2 ] || null } );
console.log( `${ MUTATIONS.length } named mutations (connector 13.78.0, Microsoft mailboxes).` );
process.exit( code );
