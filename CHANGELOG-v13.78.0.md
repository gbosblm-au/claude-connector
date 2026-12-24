# claude-connector 13.78.0

Outlook.com and Microsoft 365 mailboxes. Companion releases: Gateway 2.461.0 and
ts-client-gateway 5.312.0. Deploy this one first. Nothing to set here.

## Added

- `src/mail/microsoft.js`: reads new mail and sends one confirmed message through Microsoft
  Graph. Attachments are listed by name, type and size and never fetched. Nothing in it
  changes, moves or deletes a message.
- The newer sign-in Microsoft gives on every use goes back to the gateway with the poll's
  result, sealed for the same mailbox (`src/mail/credentials.js`).
- `app_refused`: the service's app registration was refused, which is the operator's to put
  right and not the user's.

## Changed

- **Sender checks** (`src/mail/authResults.js`). Microsoft writes its result without a
  server name. For a Microsoft mailbox a single result without a name counts as Microsoft's;
  two count as nobody's. For every other mailbox such a result proves nothing, as before, and
  its first check is no longer read as a server's name.

## Tests

`src/tests/wo-2026-12-24-02-microsoft.test.js` (11) and a mutation script.
