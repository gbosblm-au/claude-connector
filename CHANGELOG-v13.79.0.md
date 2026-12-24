# claude-connector 13.79.0

Held mail moved to Gmail's Spam folder, and back. Companion releases: Gateway 2.462.0 and
ts-client-gateway 5.313.0. Deploy this one first. Nothing to set here.

## Added

- After a Gmail mailbox has been read, the moves the gateway names are made
  (`src/mail/gmail.js` moveGmail, `src/mail/poller.js`). Only for a mailbox whose user turned
  it on and allowed it at Google.

This is the first call in the mail code that changes a mailbox. It can set and clear two
labels, INBOX and SPAM. A message the user has deleted is left alone. The test that no other
such call exists still stands, with this one named in it.

## Tests

`src/tests/wo-2026-12-24-04-move-spam.test.js` (4) and a mutation script.
