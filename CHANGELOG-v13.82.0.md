# claude-connector 13.82.0

Security and reliability fixes from a review of what this service exposes. Previous release: 13.81.0.
Companion releases: Gateway 2.465.0 and client 5.315.0. No new tool.

## Deploy

**Gateway 2.465.0 first, then the client, then this.** Uploads from the chat keep working at every
step in that order. If this goes first, files added in the chat are refused until the other two are out.

- `RAILWAY_RESTORE_TOKEN` here has to be the restore token the gateway holds for the tenant. Tool calls
  need that already, so if they work it is right.
- `WEBHOOK_SECRET`: `POST /webhook` is now off while this is not set. If something posts to it, set the
  secret here and have the sender put it in `X-Webhook-Secret`. If nothing does, there is nothing to do.
- Links in emails sent before this release open a short page that names the site and has a Continue
  button. Links in emails sent from now on go straight through, as before.
- Two optional settings: `MCP_SESSION_IDLE_HOURS` (24) and `MCP_SESSION_MAX` (500).
- Node 20.19 or newer (`engines`). The Dockerfile installs the newest Node 20, which is.

## Fixed: could be done by anyone on the internet

- **An upload was taken from anyone**, and `GET /data/upload` listed the name and place of every
  uploaded file to anyone. A file is now taken from a signed-in user, whose page gets a ten-minute pass
  from the gateway, or from a holder of a key; the list is for a holder of a key.
- **Large bodies were read before the key was looked at**: up to 72 MB on the bulk routes and a whole
  archive on `/volume-restore`. A few requests could take the memory of the service. They are now
  refused from the headers.
- **An email could freeze the service.** The time to read a page of HTML grew with the square of how
  deeply it was nested. A message of half a megabyte made for the purpose took 82 seconds, during which
  nothing else was answered, and mail is read as it arrives. The same held for a web page: a quarter of
  a megabyte took 21 seconds. Nesting is now limited to 512 levels, where browsers stop too, and
  anything deeper is read as plain text with its links. Several other patterns that grew the same way
  are now read in one pass.
- **A dropped voice connection could stop the service** when voice streaming is on.
- `POST /webhook` was open to anyone while `WEBHOOK_SECRET` was not set.
- `/track/click` sent a visitor on to any address at all under this service's name. Links are now signed.
- The LinkedIn sign-in page put an error from its address into the page as it came.
- The address of a caller was read from a header the caller writes.

## Fixed: could be done by a page or a message that misled the assistant

- **`data_load` opened any file on the server and `wordpress_upload_media` published any.** Either could
  have been pointed at this service's own settings, keys included. They now open uploads, downloads
  and downloaded images only.
- **A script could read the keys of the service that ran it**, from `/proc`. The script guard refuses it.
  In the Docker image the kernel refuses it as well: node there can be run and not read. If the service
  is built with Nixpacks and not the Dockerfile, only the first of the two applies.

## Fixed: things that did not work as they should

- After a redeploy an MCP client was told its request was bad, and kept asking for a session that no
  longer existed. It is now told the session has ended, and starts another. Sessions nobody uses are
  closed after a day; they were kept for ever.
- `module_write` no longer said what the intake check advised, or whether the ledger had the change. Both
  were lost in a merge.
- Deleting, restoring or purging a module did not ask whether someone else was writing to the store, so
  it could cut across a restore.
- Lead research joined the text of neighbouring blocks, so a phone number could take in the street
  number after it.
- A spreadsheet's CSV carries a hidden mark at its start, which became part of the first column's name.
- `memory_write` with no value failed with a programming error. It says what is missing.
- The principles that open the assistant's instructions are read from the gateway with the admin key,
  which its route now asks for.
- Four files of the retired Piper engine, deleted some releases ago and back again, are gone.

## Packages

26 of the 31 packages that `npm audit` named at 13.80.0 were left after 13.81.0. 21 of those are cleared.
Five that this service calls took a new major version: nodemailer 6 to 10, node-cron 3 to 4, uuid 10 to 11,
csv-parse 5 to 7 and zod 3 to 4. So did parse5 and css-what underneath cheerio, and @hono/node-server
underneath the MCP SDK. The mail, CSV, HTML and validation ones were given the same inputs as the ones
they replace, and what differed is above. Every version chosen was at least five days old.

Five are still named, and are one fault seen from five sides: `domutils`, which cheerio, cheerio-select,
css-select and htmlparser2 use. The fixed version has dropped a function that cheerio still calls, so it
cannot be used until cheerio has a release for it. Its faults are all of pages nested or repeated without
end, which is what the limits above are for.

## Tests

125 test files, with no failure. At 13.81.0 there were 21, all older than it: seven came from
faults fixed here, ten needed a switch of Node's that they now name when it is missing, and four were
themselves out of date or misread the file they check.

- `src/tests/request-safety.test.js`: the real service, spoken to by a stranger.
- `src/tests/hostile-pages.test.js`: pages and messages made to be slow.
- `src/tests/file-reach.test.js`: what the tools and scripts can open.
- `npm run release-13.82.0:mutations`: each fix taken away in turn; the test that holds it fails, 35 of 35.
