# claude-connector 13.83.0

Asked for by Brian on 2026-12-24: scam and spam in a mailbox read over IMAP can be moved to its Junk
folder. Previous release: 13.82.0. Companion releases: Gateway 2.466.0 and client 5.316.0. No new
tool, setting or package.

## Deploy

After Gateway 2.466.0 and before the client. With an earlier gateway nothing is moved over IMAP.

## Added

- `src/mail/imap-move.js`: moves one message to the Junk folder, or back to the inbox, when the gateway
  asks for it, which it does only for a user who turned that on. It uses `MOVE`, or a confirmed copy and
  then `UID EXPUNGE` of the one original. A server with neither is left alone. The folder's validity
  number, the message's number and its Message-ID have to match before anything is changed.
- Each read of an IMAP mailbox reports which folder is Junk and whether the server can do this.

## Changed

- Mail read from the Junk folder carries the label `\Junk`, so the gateway knows it is there already.
- `src/utils/unattendedPaths.js`: the statement of what the mail job does names both kinds of move. It
  still said that the job moves nothing, which has not been so since 13.79.0.

Reading is as it was: every folder is opened with `EXAMINE`, which cannot change anything.

## Tests

`src/tests/wo-2026-12-24-06-imap-junk.test.js` (10), against a mail server on the same machine.
`node scripts/verify-wo-2026-12-24-06-mutations.mjs`: 25 of 25. The test server used by the mail tests
now moves, copies and removes messages, and refuses to in a folder opened for reading.
