// src/tests/profiles-postgres.test.js
//
// Tests the Postgres-primary behaviour of the connector profile tools with the
// PROFILES.md volume as cache/fallback. The gateway is simulated by mocking
// global.fetch; PROFILES.md is a real temp file. Identity is supplied via the
// per-call context argument.
//
// Covers the spec's connector test matrix:
//   - profile_read returns from Postgres when the gateway is reachable + has data
//   - profile_read falls back to PROFILES.md on 404
//   - profile_read falls back to PROFILES.md when the gateway is unreachable
//   - profile_read seeds Postgres when PROFILES.md has data but Postgres 404s
//   - profile_write_person writes Postgres first, then caches to PROFILES.md
//   - profile_write_person writes nothing when Postgres was attempted and failed
//     (CHANGED 13.54.0, WORK-ORDER-2026-12-12-04 R12: no automatic store fallback)
//   - profile_write_person says why Postgres was skipped when it was (R11)
//
// CHANGED (13.59.0, WORK-ORDER-2026-12-13-03 Part E, R22, C8): PROFILES.md is not
// read by profile_read. The three fallback tests and the seed test now assert the
// opposite (no volume content served, no seed write), and a skipped Postgres
// write writes nothing (a volume-only write would not be read by anything).

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';

// Env must be set BEFORE importing the modules under test.
const PROFILES_PATH = join(tmpdir(), `profiles-pg-test-${randomUUID()}.md`);
process.env.PROFILES_FILE_PATH = PROFILES_PATH;
process.env.WP_SKILL_URL = '';               // no WordPress push in tests
process.env.SELF_MODEL_ENABLED = 'false';    // keep sessionContext inert
process.env.GATEWAY_URL = 'http://gateway.test.local';
process.env.GATEWAY_ADMIN_KEY = 'test-admin-key';

let handleProfileRead, handleProfileWritePerson;
let calls = [];
let routes = {};

before(async () => {
  const mod = await import('../tools/profiles.js');
  handleProfileRead = mod.handleProfileRead;
  handleProfileWritePerson = mod.handleProfileWritePerson;
});

beforeEach(() => {
  calls = [];
  routes = {};
  try { rmSync(PROFILES_PATH, { force: true }); } catch {}
  global.fetch = async (url, opts) => {
    const u = String(url);
    const body = opts?.body ? JSON.parse(opts.body) : null;
    calls.push({ url: u, method: opts?.method, body });
    // Allow a route to force a network failure.
    if (u.includes('/ti-tools/profile-read')  && routes.readReject)  throw new Error('ECONNREFUSED');
    if (u.includes('/ti-tools/profile-write') && routes.writeReject) throw new Error('ECONNREFUSED');
    if (u.includes('/ti-tools/profile-read')) {
      const r = routes.read || { status: 404, json: { existing: false } };
      return mkResp(r.status, r.json);
    }
    if (u.includes('/ti-tools/profile-write')) {
      const r = routes.write || { status: 200, json: { ok: true, changed: true, revision: 1 } };
      return mkResp(r.status, r.json);
    }
    return mkResp(404, {});
  };
});

after(() => {
  try { rmSync(PROFILES_PATH, { force: true }); } catch {}
});

function mkResp(status, json) {
  return { status, ok: status >= 200 && status < 300, async json() { return json; } };
}
function payloadOf(result) {
  return JSON.parse(result.content[0].text);
}
function writeProfiles(content) {
  writeFileSync(PROFILES_PATH, content, 'utf8');
}
function readCallsTo(substr) {
  return calls.filter(c => c.url.includes(substr));
}

const CTX = { tenant_id: 'ts_50f3be57', user_id: '8' };

const ONE_PERSON = `# Ava User Profiles

---

## Brian
- Tone: concise

### Module Frequency
| module_id | sessions_active | sessions_total | frequency | last_active |
|-----------|-----------------|----------------|-----------|-------------|
| core      | 9               | 10             | 0.9       | 2026-07-01  |

---
`;

const TWO_PERSON = `# Ava User Profiles

---

## Brian
- Tone: concise

### Module Frequency
| module_id | sessions_active | sessions_total | frequency | last_active |
|-----------|-----------------|----------------|-----------|-------------|
| core      | 9               | 10             | 0.9       | 2026-07-01  |

---

## Mila
- Grade 6

---
`;

// ---------------------------------------------------------------------------

test('profile_read returns from Postgres when the gateway is reachable and has data', async () => {
  writeProfiles(ONE_PERSON);
  routes.read = { status: 200, json: { existing: true, content: '## Brian\nFrom Postgres', revision: 4, updated_at: '2026-07-26T00:00:00Z', source: 'ai_auto' } };

  const result = await handleProfileRead({}, CTX);
  const p = payloadOf(result);

  assert.equal(p.profile_source, 'postgres');
  assert.equal(p.personality_content, '## Brian\nFrom Postgres');
  assert.equal(p.personality_revision, 4);
  assert.equal(readCallsTo('/ti-tools/profile-read').length, 1);
  // No seeding write when Postgres already has data.
  assert.equal(readCallsTo('/ti-tools/profile-write').length, 0);
});

test('profile_read does not fall back to PROFILES.md when the gateway returns 404', async () => {
  writeProfiles(TWO_PERSON);
  routes.read = { status: 404, json: { existing: false, revision: 0 } };

  const result = await handleProfileRead({}, CTX);
  const p = payloadOf(result);

  assert.equal(p.profile_source, 'postgres');
  assert.equal(p.existing, false);
  assert.equal(p.content, '', 'nothing from the volume');
  assert.equal(p.person_count, 0);
  assert.match(p.note, /PROFILES\.md on the volume is not read and is not seeded from/);
  assert.equal(readCallsTo('/ti-tools/profile-write').length, 0);
});

test('profile_read does not fall back to PROFILES.md when the gateway is unreachable', async () => {
  writeProfiles(ONE_PERSON);
  routes.readReject = true;

  const result = await handleProfileRead({}, CTX);
  const p = payloadOf(result);

  assert.equal(p.profile_source, 'unavailable');
  assert.equal(p.content, null);
  assert.match(p.note, /^No profile read: the gateway read failed/);
  assert.equal(readCallsTo('/ti-tools/profile-read').length, 1); // attempted then failed
});

test('profile_read does not seed Postgres from PROFILES.md when Postgres 404s', async () => {
  writeProfiles(ONE_PERSON);
  routes.read  = { status: 404, json: { existing: false } };

  const p = payloadOf(await handleProfileRead({}, CTX));

  assert.equal(p.existing, false);
  assert.equal(readCallsTo('/ti-tools/profile-write').length, 0, 'no seed write');
});

test('profile_read derives persons from the stored row, and one person\'s section on request', async () => {
  routes.read = { status: 200, json: { existing: true, content: TWO_PERSON, revision: 9 } };
  const all = payloadOf(await handleProfileRead({}, CTX));
  assert.equal(all.person_count, 2);
  assert.deepEqual(all.persons.map((x) => x.name), ['Brian', 'Mila']);
  const mila = payloadOf(await handleProfileRead({ person_name: 'mila' }, CTX));
  assert.ok(mila.content.startsWith('## Mila'));
  assert.equal(mila.person.name, 'Mila');
  const nobody = payloadOf(await handleProfileRead({ person_name: 'Zed' }, CTX));
  assert.equal(nobody.content, null);
  assert.match(nobody.note, /not a section of the stored profile/);
});

test('profile_write_person writes Postgres first, then caches to PROFILES.md', async () => {
  routes.write = { status: 200, json: { ok: true, changed: true, revision: 2 } };

  const result = await handleProfileWritePerson(
    { person_name: 'Brian', profile_content: '## Brian\nUpdated bio', change_note: 'tweak' },
    CTX
  );
  const p = payloadOf(result);

  assert.equal(p.success, true);
  assert.equal(p.primary_store, 'postgres');
  assert.equal(p.postgres.ok, true);
  assert.equal(p.postgres.revision, 2);
  // Postgres write happened...
  const writes = readCallsTo('/ti-tools/profile-write');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.mode, 'replace');
  assert.equal(writes[0].body.source, 'ai_auto');
  // ...and the PROFILES.md cache was written too.
  assert.ok(existsSync(PROFILES_PATH));
  assert.ok(readFileSync(PROFILES_PATH, 'utf8').includes('## Brian'));
});

// CHANGED (13.54.0, WORK-ORDER-2026-12-12-04 R12): until 13.53.0 this asserted
// the volume fallback (success:true, primary_store 'volume', the bio in
// PROFILES.md). That fallback is the defect R12 removes: the write missed the
// profile the gateway loads and still read as a success.
test('profile_write_person writes nothing and says so when Postgres is unreachable (R12)', async () => {
  routes.writeReject = true;

  const result = await handleProfileWritePerson(
    { person_name: 'Brian', profile_content: '## Brian\nOffline bio', change_note: 'offline' },
    CTX
  );
  const p = payloadOf(result);

  assert.equal(result.isError, true);
  assert.equal(p.success, false);
  assert.equal(p.primary_store, 'none');
  assert.equal(p.postgres.attempted, true);
  assert.equal(p.postgres.ok, false);
  assert.equal(p.postgres.outcome, 'unreachable');
  assert.match(p.note, /NOT WRITTEN/);
  assert.ok(!existsSync(PROFILES_PATH), 'no volume write in place of the failed Postgres write');
});

test('profile_write_person reports a gateway refusal as it came and writes nothing (R12, R14)', async () => {
  writeProfiles(ONE_PERSON);
  const before = readFileSync(PROFILES_PATH, 'utf8');
  routes.write = { status: 409, json: {
    ok: false, error: 'refused_replace_would_delete_sections', outcome: 'refused_replace_would_delete_sections',
    message: 'This replace would delete 2 section(s) of the stored profile: "Reliability flags", "Session position".',
    missing_sections: ['Reliability flags', 'Session position'],
  } };

  const result = await handleProfileWritePerson(
    { person_name: 'Brian', profile_content: '## Brian\nNew bio', change_note: 'refused' },
    CTX
  );
  const p = payloadOf(result);

  assert.equal(result.isError, true);
  assert.equal(p.success, false);
  assert.equal(p.primary_store, 'none');
  assert.equal(p.postgres.status, 409);
  assert.equal(p.postgres.outcome, 'refused_replace_would_delete_sections');
  assert.deepEqual(p.postgres.missing_sections, ['Reliability flags', 'Session position']);
  assert.match(p.note, /"Reliability flags", "Session position"/);
  assert.equal(readCallsTo('/ti-tools/profile-write').length, 1, 'refused once, not retried another way');
  assert.equal(readFileSync(PROFILES_PATH, 'utf8'), before, 'PROFILES.md untouched');
});

test('profile_write_person names why Postgres was skipped when no identity resolves, and writes nothing (R11; CHANGED 13.59.0)', async () => {
  const result = await handleProfileWritePerson(
    { person_name: 'Brian', profile_content: '## Brian\nLocal bio', change_note: 'owner mode' },
    null
  );
  const p = payloadOf(result);

  assert.equal(result.isError, true);
  assert.equal(p.success, false);
  assert.equal(p.primary_store, 'none');
  assert.equal(p.postgres.attempted, false);
  assert.match(p.postgres.skipped_reason, /^identity_unresolved: no tenant_id and user_id for this call$|^identity_unresolved: no user_id for this call$/);
  assert.match(p.note, /^NOT WRITTEN\. Postgres was skipped \(identity_unresolved/);
  assert.equal(calls.length, 0, 'the gateway is not called without identity');
  assert.ok(!existsSync(PROFILES_PATH), 'no volume-only write');
});

test('profile_write_person forwards the gateway outcome on a Postgres no-op (R10)', async () => {
  routes.write = { status: 200, json: { ok: true, changed: false, revision: 7, outcome: 'no_change_identical', discarded: [] } };

  const result = await handleProfileWritePerson(
    { person_name: 'Brian', profile_content: '## Brian\nSame bio', change_note: 'same' },
    CTX
  );
  const p = payloadOf(result);

  assert.equal(p.success, true);
  assert.equal(p.primary_store, 'postgres');
  assert.equal(p.postgres.outcome, 'no_change_identical');
  assert.equal(p.postgres.changed, false);
});

test('profile_read reads nothing when no identity is resolvable, and says so (CHANGED 13.59.0)', async () => {
  writeProfiles(ONE_PERSON);
  routes.read = { status: 200, json: { existing: true, content: 'should-not-be-used', revision: 1 } };

  // No context and no session identity -> must not call the gateway at all.
  const result = await handleProfileRead({}, null);
  const p = payloadOf(result);

  assert.equal(p.profile_source, 'unavailable');
  assert.equal(p.content, null, 'and nothing from the volume');
  assert.match(p.note, /^No profile read: this call carries no tenant and user/);
  assert.equal(calls.length, 0, 'gateway must not be called without identity');
});

// ---------------------------------------------------------------------------
// 13.55.0, WORK-ORDER-2026-12-12-05 R9 to R13: the whole-row compose.
// ---------------------------------------------------------------------------

const ROW = '# Profile\n\n## Brian\nOld bio.\n\n## Reliability flags - 2026-09-27 addendum\nFlag A.\n\n## Session position\n- session_count: 3';

test('R9, R12 (D7, D10): the replace carries the whole row with only the person substituted, and base_revision', async () => {
  routes.read  = { status: 200, json: { existing: true, content: ROW, revision: 9, freshness_line: 'Sessions started on this account since the last profile write: 4.' } };
  routes.write = { status: 200, json: { ok: true, changed: true, revision: 10, outcome: 'written', discarded: [] } };

  const result = await handleProfileWritePerson({ person_name: 'Brian', profile_content: '## Brian\nNew bio.', change_note: 'whole' }, CTX);
  const p = payloadOf(result);

  const writes = readCallsTo('/ti-tools/profile-write');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.mode, 'replace');
  assert.equal(writes[0].body.base_revision, 9, 'the revision read');
  assert.equal(writes[0].body.content, ROW.replace('Old bio.', 'New bio.'), 'every other byte of the row is carried');
  assert.equal(p.success, true);
  assert.equal(p.postgres.base_revision, 9);
  assert.deepEqual(p.postgres.sections_carried, ['Brian', 'Reliability flags - 2026-09-27 addendum', 'Session position']);
  assert.deepEqual(p.postgres.sections_substituted, ['Brian']);
  assert.deepEqual(p.postgres.sections_added, []);
  assert.equal(p.postgres.freshness_before_write, 'Sessions started on this account since the last profile write: 4.');
});

test('R11 (D9): a failed read produces no replace, and says why', async () => {
  routes.readReject = true;
  const result = await handleProfileWritePerson({ person_name: 'Brian', profile_content: '## Brian\nNew bio.', change_note: 'x' }, CTX);
  const p = payloadOf(result);
  assert.equal(result.isError, true);
  assert.equal(p.success, false);
  assert.equal(p.postgres.outcome, 'refused_read_failed');
  assert.match(p.note, /could not be read, so no whole-row replace could be composed/);
  assert.equal(readCallsTo('/ti-tools/profile-write').length, 0, 'no replace from a read that did not happen');
  assert.ok(!existsSync(PROFILES_PATH));
});

test('R11 (D9): an existing row read back empty produces no replace', async () => {
  routes.read = { status: 200, json: { existing: true, content: '   ', revision: 4 } };
  const result = await handleProfileWritePerson({ person_name: 'Brian', profile_content: '## Brian\nNew bio.', change_note: 'x' }, CTX);
  const p = payloadOf(result);
  assert.equal(p.postgres.outcome, 'refused_read_empty');
  assert.equal(readCallsTo('/ti-tools/profile-write').length, 0);
});

test('R10 (D8): a stale base is reported with both revisions and nothing is written', async () => {
  routes.read  = { status: 200, json: { existing: true, content: ROW, revision: 9 } };
  routes.write = { status: 409, json: { ok: false, error: 'refused_stale_base_revision', outcome: 'refused_stale_base_revision',
    message: 'This write was composed from revision 9, and the stored profile is at revision 10.', base_revision: 9, current_revision: 10 } };
  const result = await handleProfileWritePerson({ person_name: 'Brian', profile_content: '## Brian\nNew bio.', change_note: 'x' }, CTX);
  const p = payloadOf(result);
  assert.equal(p.success, false);
  assert.equal(p.postgres.outcome, 'refused_stale_base_revision');
  assert.deepEqual([p.postgres.base_revision, p.postgres.current_revision], [9, 10]);
  assert.match(p.note, /read at revision 9, now 10/);
  assert.equal(readCallsTo('/ti-tools/profile-write').length, 1, 'refused once, not retried');
  assert.ok(!existsSync(PROFILES_PATH));
});

test('R9: a person not yet in the row is appended; a payload with two level-2 headings is refused unsent', async () => {
  routes.read  = { status: 200, json: { existing: true, content: ROW, revision: 9 } };
  const added = await handleProfileWritePerson({ person_name: 'Mila', profile_content: '## Mila\nGrade 6.', change_note: 'x' }, CTX);
  const a = payloadOf(added);
  assert.deepEqual([a.postgres.sections_substituted, a.postgres.sections_added], [[], ['Mila']]);
  assert.equal(readCallsTo('/ti-tools/profile-write')[0].body.content, `${ROW}\n\n## Mila\nGrade 6.`);
  calls = [];
  const two = await handleProfileWritePerson({ person_name: 'Brian', profile_content: '## Brian\nNew.\n\n## Reliability flags - 2026-09-27 addendum\nChanged.', change_note: 'x' }, CTX);
  const t2 = payloadOf(two);
  assert.equal(t2.postgres.outcome, 'refused_compose');
  assert.match(t2.note, /carries 2 level-2/);
  assert.equal(readCallsTo('/ti-tools/profile-write').length, 0);
});

test('R10: with no stored row the first write carries base_revision 0', async () => {
  routes.read  = { status: 404, json: { existing: false, revision: 0 } };
  await handleProfileWritePerson({ person_name: 'Brian', profile_content: '## Brian\nFirst.', change_note: 'x' }, CTX);
  const w = readCallsTo('/ti-tools/profile-write')[0].body;
  assert.deepEqual([w.base_revision, w.content], [0, '## Brian\nFirst.']);
});

test('R13 (D11): profile_read carries the visible count from the gateway, or says it is not computed here', async () => {
  writeProfiles(ONE_PERSON);
  routes.read = { status: 200, json: { existing: true, content: '## Brian\nFrom Postgres', revision: 4, freshness_line: 'Sessions started on this account since the last profile write: 12. The profile has not been written for 12 sessions.' } };
  const p = payloadOf(await handleProfileRead({}, CTX));
  assert.match(p.profile_freshness, /^Sessions started on this account since the last profile write: 12\./);
  routes.read = { status: 404, json: { existing: false, revision: 0, freshness_line: 'Sessions started on this account since the last profile write: 3 (no profile write on record).' } };
  const n = payloadOf(await handleProfileRead({}, CTX));
  assert.equal(n.profile_freshness, 'Sessions started on this account since the last profile write: 3 (no profile write on record).', 'a 404 carries the count too');
  routes.readReject = true;
  const q = payloadOf(await handleProfileRead({}, CTX));
  assert.equal(q.profile_freshness, 'Sessions since the last profile write: not computed on this surface (the gateway did not answer).');
  const r = payloadOf(await handleProfileRead({}, null));
  assert.match(r.profile_freshness, /not computed on this surface \(no tenant or user for this call\)/);
});
