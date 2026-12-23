# claude-connector 13.76.0

WORK-ORDER-2026-12-23-01, email intake, the connector's half: reading mailboxes, judging
each message by rules, the assistant's three mail tools, and dispatching a confirmed send.
Companion releases: Gateway 2.458.0 (needed) and ts-client-gateway 5.309.0.

Off until `MAIL_CREDENTIAL_KEY` is set here with the gateway's value. The boot log then
says "Mail: on", and "Mail: off" with what is missing before that.

## Added, in `src/mail/`

- **`poller.js`.** Each minute, asks the gateway which mailboxes are due and reads those,
  four at a time. Nothing is kept here: the gateway holds the cursor, the lease and the
  accounts, so a mailbox added in the client is read at the next tick with no redeploy.
- **`imap.js`.** Reads over TLS on a checked address, with the mailbox opened read-only.
  By UIDVALIDITY and UIDNEXT, the last three days on the first read, then only what is
  new, 100 messages at most each time and the rest next time.
- **`gmail.js`.** Reads by Google's history list and starts again from three days when that
  history is gone. Four kinds of call: the mailbox position, what changed, a message, and a
  confirmed send.
- **`htmlText.js`, `message.js`.** HTML to text with no network. An image is its name, a
  link is its domain, an attachment is a name, a type and a size.
- **`tier0.js`**, with `authResults.js`, `domains.js` and `brands.js`. The rules and their
  reasons: sender checks, lookalike domains, borrowed names, misleading links, payment and
  password language, risky attachments, replies that go elsewhere, and text addressed to an
  assistant, hidden text included.
- **`dispatch.js`.** Takes a number, claims that send from the gateway, reads the gates
  again and sends it once. If it is not known whether a server took a message, it says so
  and does not try again.
- **`credentials.js`.** Opens a sign-in in memory for one poll or one send, and refuses one
  that was sealed for other servers or another user.

## Added elsewhere

- **Tools** `mail_list_pending`, `mail_review_write`, `mail_health`
  (`src/tools/mail-tools.js`). They act for the user the gateway names and refuse a call
  that names nobody. None sends or returns a sign-in.
- **`POST /internal/mail/dispatch`**, with the restore token. It takes a send's number and
  nothing else.

## Dependencies

- **`imapflow` 2.15.1** (MIT). Nothing here spoke IMAP.
- **`libmime` 5.6.5**, which `imapflow` brings, named directly because message headers are
  decoded with it.
- `package-lock.json` is updated and its version label, which said 13.59.0, is corrected.

## Limits

- The phrase rules are English.
- On the 40 messages written for the test: held back, precision 1.00 and recall 0.75;
  held back or flagged, precision 0.86 and recall 0.90. One of those was missed on the
  first run and led to a fix (an amount with a decimal point), so the figures are not an
  independent measure, and they say nothing about real mail.
