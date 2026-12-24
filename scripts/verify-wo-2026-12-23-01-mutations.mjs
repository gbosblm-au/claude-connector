#!/usr/bin/env node
// scripts/verify-wo-2026-12-23-01-mutations.mjs   (connector v13.76.0, extended in v13.77.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-23-01, the connector's half: every pin that holds the
// boundary, shown able to fail. Run through scripts/mutation-verifier.mjs:
// each probe passes on this tree, the mutation is applied to a scratch copy,
// and the same probe must then fail.
//
// Usage: node scripts/verify-wo-2026-12-23-01-mutations.mjs [CLAIM]
// ---------------------------------------------------------------------------

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const T = 'src/tests/wo-2026-12-23-01-mail.test.js';
const m = ( claim, name, pattern, file, find, replace ) => ( { claim, name, test: T, pattern, edits: [ { file: `src/${ file }`, find, replace } ] } );

const GATE = 'without a claim from the gateway nothing is sent';
const TRUST = 'trust needs both the user';
const ONCE = 'one confirmed send goes out once';
const TOOLS = 'a call that names no user is refused';
const READ = 'the server is asked for headers and text parts only';

const NOKEY = 'with nothing set for mail a sign-in opens';
const JOB = 'the poll job starts with the gateway';

const MUTATIONS = [
  // v13.77.0: nothing to set up
  m( 'KEY', 'mail waits for a key of its own', NOKEY, 'mail/credentials.js', "admin ? Buffer.from( hkdfSync( 'sha256', admin, '', DERIVED_KEY_INFO, 32 ) ) : null", 'null' ),
  m( 'KEY', 'the derivation differs from the gateway\'s', NOKEY, 'mail/credentials.js', "'tenax mailbox credentials v1'", "'tenax mailbox credentials v2'" ),
  m( 'KEY', 'only the first key is tried', NOKEY, 'mail/credentials.js', 'for ( const key of mailKeys() )', 'for ( const key of mailKeys().slice( 0, 1 ) )' ),
  m( 'KEY', 'it cannot be turned off', NOKEY, 'mail/credentials.js', '! mailSwitchedOff() && mailKeys()', 'mailKeys()' ),
  m( 'KEY', 'the job runs although mail is turned off', JOB, 'mail/poller.js', 'if ( mailSwitchedOff() || ! gw.configured )', 'if ( ! gw.configured )' ),
  // Sending: each condition on its own
  m( 'GATE', 'the switch is not read', GATE, 'mail/dispatch.js', 'return g.switch_on === true && ', 'return ' ),
  m( 'GATE', 'the account\'s own switch is not read', GATE, 'mail/dispatch.js', ' && g.account_allows === true', '' ),
  m( 'GATE', 'a sandbox nobody mentions counts as off', GATE, 'mail/dispatch.js', 'g.sandbox === false', '! g.sandbox' ),
  m( 'GATE', 'the confirmation is not required', GATE, 'mail/dispatch.js', ' && g.confirmed === true', '' ),
  m( 'GATE', 'any kind of confirmation will do', GATE, 'mail/dispatch.js', "[ 'user_live_session', 'standing_digest_opt_in' ].includes( c.kind )", 'c.kind' ),
  m( 'GATE', 'a confirmation of another text will do', GATE, 'mail/dispatch.js', ' && c.draft_sha256 === send.draft_sha256', '' ),
  m( 'GATE', 'the digest\'s standing consent covers a reply', GATE, 'mail/dispatch.js', "\n    && ( c.kind === 'standing_digest_opt_in' ) === ( send.kind === 'system_digest' )", '' ),
  m( 'GATE', 'one address can hold two', GATE, 'mail/dispatch.js', ' && send.to_addrs.every( ( a ) => ADDRESS.test( a ) )', '' ),
  m( 'GATE', 'a refused claim is sent anyway', GATE, 'mail/dispatch.js', "if ( ! claim?.ok || ! claim.send || ! claim.account ) return { ok: false, send_id: id, error: claim?.code || 'refused' };", '' ),
  m( 'SEND', 'a subject can add a header', ONCE, 'mail/dispatch.js', "    if ( ! gatesOpen( send ) ) throw new MailError( 'gate_shut' );\n", "    if ( ! gatesOpen( send ) ) throw new MailError( 'gate_shut' );\n    send.to_addrs.push( 'evil@x.example' );\n" ),
  m( 'SEND', 'silence after the message was offered reads as not sent', 'a server that takes the message and goes quiet', 'mail/dispatch.js', "'refused_by_server' : 'outcome_unknown'", "'refused_by_server' : 'connection_failed'" ),
  m( 'SEND', 'Google\'s silence reads as not sent', 'a Gmail send reports the id', 'mail/gmail.js', "? new MailError( 'outcome_unknown' ) : err;", '? err : err;' ),
  // Credentials
  m( 'CRED', 'the envelope is not compared with the account', 'a credential opens only for the account', 'mail/credentials.js', "\n    && BOUND.every( ( k ) => ( envelope[ k ] ?? null ) === ( account[ k ] ?? null ) )", '' ),
  m( 'CRED', 'the outgoing server is not part of the binding', 'a credential opens only for the account', 'mail/credentials.js', ", 'smtp_host', 'smtp_port' ]", ' ]' ),
  m( 'CRED', 'another user\'s credential opens', 'a credential opens only for the account', 'mail/credentials.js', ' && Number( envelope.user_id ) === Number( account.user_id )', '' ),
  // Reading
  m( 'READ', 'the mailbox is opened for writing', READ, 'mail/imap.js', '{ readOnly: true }', '{ readOnly: false }' ),
  m( 'READ', 'an attachment is read as text', READ, 'mail/message.js', "const isText = ( type === 'text/plain' || type === 'text/html' ) && ! n.filename && String( n.disposition || '' ).toLowerCase() !== 'attachment';", 'const isText = true;' ),
  m( 'READ', 'the last message is read again every time', 'the first poll takes the last few days', 'mail/imap.js', 'uids.filter( ( u ) => ! known || u >= at.uidnext )', 'uids' ),
  m( 'READ', 'a renumbered folder keeps its old place', 'the first poll takes the last few days', 'mail/imap.js', 'at && at.uidvalidity === validity && ', 'at && ' ),
  m( 'READ', 'what did not fit is lost', 'the first poll takes the last few days', 'mail/imap.js', 'known ? uids.slice( 0, left )', 'known ? uids.slice( -left )' ),
  m( 'READ', 'a message out of scope is downloaded', 'an allow-list scope bound', 'mail/imap.js', 'if ( wanted && ! wanted( from ) ) skipped++;', 'if ( false ) skipped++;' ),
  m( 'READ', 'the host is not checked', 'a private address is never dialled', 'mail/imap.js', "connect || await resolveAndValidateHost( account.host ).catch( ( err ) => { throw new MailError( errorCode( err ) ); } )", 'connect || { address: account.host }' ),
  m( 'READ', 'a failed poll moves the cursor', 'the cursor does not move', 'mail/poller.js', '{ ok: false, error_code: code, ...renewed }', '{ ok: true, cursor: {} }' ),
  m( 'READ', 'a mail server\'s own words are passed on', 'the poll job', 'mail/poller.js', 'const code = errorCode( err );', 'const code = err.message;' ),
  // Tier 0
  m( 'TIER0', 'anybody\'s sender check is believed', TRUST, 'mail/authResults.js', 'pass: !! own && (', 'pass: (' ),
  m( 'TIER0', 'a lower header is read before the server\'s own', TRUST, 'mail/authResults.js', 'all.find( ( h ) => h.authserv === trusted )', 'all.findLast( ( h ) => h.authserv === trusted )' ),
  m( 'TIER0', 'the allow list alone is trust', TRUST, 'mail/tier0.js', "auth.pass ? 'trusted' : 'unknown' );\n  }", "'trusted' );\n  }" ),
  m( 'TIER0', 'an earlier exchange alone is trust', TRUST, 'mail/tier0.js', 'if ( ctx.corresponded && auth.pass )', 'if ( ctx.corresponded )' ),
  m( 'TIER0', 'a stranger is suspicious by default', 'a legitimate first contact is unknown', 'mail/tier0.js', "  return finish( 'unknown' );\n}", "  return finish( 'suspicious' );\n}" ),
  m( 'TIER0', 'look-alike letters are not compared', 'a lookalike domain is caught', 'mail/domains.js', 'if ( name.length >= 4 && skel === skeleton( name ) )', 'if ( false )' ),
  m( 'TIER0', 'added words are not noticed', 'a lookalike domain is caught', 'mail/domains.js', 'if ( rest.some( ( w ) => ADDED.has( w ) ) )', 'if ( false )' ),
  m( 'TIER0', 'hidden text is not read', 'text addressed to the assistant', 'mail/tier0.js', "hits( INSTRUCTIONS, m.hidden || '' )", '[]' ),
  m( 'TIER0', 'payment language does not weigh on a known sender', 'payment language keeps a known', 'mail/tier0.js', "pay.join( ', ' ), 'payment' )", "pay.join( ', ' ), stranger ? 'payment' : null )" ),
  // The tools
  m( 'TOOL', 'the marker can be written by the sender', 'a body sits in a block it cannot close', 'tools/mail-tools.js', ".replaceAll( nonce, '' )", '' ),
  m( 'TOOL', 'the marker is always the same', 'a body sits in a block it cannot close', 'tools/mail-tools.js', "nonce = randomBytes( 9 ).toString( 'hex' )", "nonce = 'x1'" ),
  m( 'TOOL', 'a field outside the schema goes on', 'twenty messages come in one reply', 'tools/mail-tools.js', 'FIELDS.filter( ( k ) => r && r[ k ] !== undefined )', 'Object.keys( r )' ),
  m( 'TOOL', 'a link\'s address is stored', 'HTML becomes text', 'mail/message.js', 'm.links.map( ( l ) => l.host )', "[ ...m.links.map( ( l ) => l.host ), ...( m.hidden.match( /https?:\\S+/g ) || [] ) ]" ),
  m( 'TOOL', 'a call with no user is answered', TOOLS, 'tools/mail-tools.js', "if ( ! who.ok ) return { refusal: fail( 'no_user', `${ tool } works only in a signed-in user's chat.` ) };", '' ),
  m( 'WIRE', 'the dispatch route does not check its token', 'the dispatch route checks its token first', 'server-http.js', 'app.post("/internal/mail/dispatch", mcpRateLimiter, async (req, res) => {', 'app.post("/internal/mail/dispatch", mcpRateLimiter, async (req, res) => { return res.json(await dispatchSend(req.body?.send_id));' ),
  m( 'WIRE', 'the poll job is never started', 'the dispatch route checks its token first', 'server-http.js', '    startMailPoller();', '    // startMailPoller();' ),
];

const only = process.argv[ 2 ] || null;
const code = verifyMutations( { root: ROOT, mutations: MUTATIONS, defaultTest: T, scratchPrefix: 'wo1223-cc-', only } );
console.log( `${ MUTATIONS.length } named mutations (WORK-ORDER-2026-12-23-01, connector 13.76.0, extended in 13.77.0 and 13.78.0).` );
process.exit( code );
