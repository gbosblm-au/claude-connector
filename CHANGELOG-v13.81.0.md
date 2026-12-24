# claude-connector 13.81.0

A security update to the web framework's packages, on its own so that it can go out at once.
Previous release: 13.80.0. No change to the connector's own code, no new setting, no volume script.
Works with Gateway 2.463.0 and 2.464.0.

**Deploy it soon.** In 13.80.0 and before it, one malformed request from anybody could stop the
service. The body is read before the key is looked at, so the caller was refused with a 401 and the
service went down all the same. Tried on 13.80.0, which exited, and on this release, which refused
it and stayed up.

## Changed

| Package | From | To | Advisory |
|---|---|---|---|
| body-parser | 2.2.2 | 2.4.0 | GHSA-27r3-jxmh-p828, high. This is the one that stopped the service |
| compression | 1.8.1 | 1.8.2 | GHSA-vc2v-76pw-4v95, high. Memory was not given back when a client left half way |
| proxy-addr | 2.0.7 | 2.0.8 | GHSA-jqcg-44mw-7w3h, critical. Not reachable here: this service trusts a number of hops |
| qs | 6.15.1 | 6.17.2 | GHSA-q8mj-m7cp-5q26 and three more, moderate |
| semver | 7.8.0 | 7.8.6 | GHSA-rfgr-cjwv-66j6, moderate |

The other packages `npm audit` names are the next release's subject.

## Tests

`src/tests/dependency-advisories.test.js` (6). Against the packages of 13.80.0 four of them fail.
