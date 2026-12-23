# claude-connector 13.77.0

Mail starts with nothing to set. Companion releases: Gateway 2.460.0 and ts-client-gateway
5.311.0. Deploy this one first.

## Changed

- **The key that opens a saved sign-in** (`src/mail/credentials.js`) is derived from
  `GATEWAY_ADMIN_KEY`, as Gateway 2.460.0 derives it. `MAIL_CREDENTIAL_KEY`, where it is
  set, is tried first and the derived key second, so setting it later costs nobody a
  mailbox.
- **The poll job** starts when `GATEWAY_URL` and `GATEWAY_ADMIN_KEY` are set, which the
  other gateway tools already need.

## Added

- `MAIL_ENABLED`: 0, false, off or no stops all mail work on this service. Default on.
  Removing `MAIL_CREDENTIAL_KEY` no longer does.

## Tests

One new test, one extended, and five new mutations.
