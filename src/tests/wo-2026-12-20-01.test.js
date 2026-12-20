// src/tests/wo-2026-12-20-01.test.js
//
// Connector 13.73.0, WORK-ORDER-2026-12-20-01 C3 and C5: the two connector
// tools that write a person's profile (personality_write and
// profile_write_person), with the gateway's answers stubbed at fetch.
//
//   - each names itself as the writer, and the two names differ
//   - personality_write takes mode remove_duplicate, sends no text with it, and
//     hands back what was removed
//   - a refusal comes back with the places and the next step the gateway named,
//     and profile_write_person no longer calls a refusal an outage

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = mkdtempSync(join(tmpdir(), 'wo-122001-'));
const PROFILES = join(ROOT, 'PROFILES.md');
process.env.SKILL_FILE_PATH = join(ROOT, 'skill', 'SKILL.md');
process.env.PROFILES_FILE_PATH = PROFILES;
process.env.WP_SKILL_URL = '';
process.env.SELF_MODEL_ENABLED = 'false';
process.env.GATEWAY_URL = 'http://gateway.test.local';
process.env.TS_TENANT_GATEWAY_URL = 'http://gateway.test.local';
process.env.TS_CLIENT_API_KEY = 'k'.repeat(32);
process.env.GATEWAY_ADMIN_KEY = 'test-admin-key';

const realFetch = globalThis.fetch;
const CTX = { tenant_id: 'ava-test', user_id: '38' };
const ROW = '# Profile\n\n## Brian\nConcise.\n\n## Work\nRuns Tenax.';
const PLACES = [
  { section: 'Session position', line: 1, column: 91, form: 'run_in', heading: '## Session position (in the middle of a line)', inside: null, says: 'session_count: 4' },
  { section: 'Session position', line: 3, column: 1, form: 'section', heading: '## Session position', inside: null, says: 'session_count: 1' }];
const STEP = 'Call personality_write with mode "remove_duplicate" and a reason.';
const DUPLICATE = { status: 409, json: { ok: false, error: 'refused_duplicate_protected_section', outcome: 'refused_duplicate_protected_section',
  message: `A profile holds one Session position. ${STEP}`, protected_sections: ['Session position'], duplicate_sections: PLACES, next_step: STEP } };

let sent = [];
let write;
let SM;
let PR;

before(async () => {
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const body = init.body ? JSON.parse(init.body) : null;
    if (u.includes('/ti-tools/profile-read')) return answer({ status: 200, json: { existing: true, content: ROW, revision: 46 } });
    if (u.includes('/ti-tools/profile-write')) {
      sent.push(body);
      if (write instanceof Error) throw write;
      return answer(write);
    }
    return answer({ status: 404, json: {} });
  };
  SM = await import('../tools/skill-modular.js');
  PR = await import('../tools/profiles.js');
});
beforeEach(() => { sent = []; write = { status: 200, json: { ok: true, changed: true, outcome: 'written', revision: 47 } }; rmSync(PROFILES, { force: true }); });
after(() => { globalThis.fetch = realFetch; rmSync(ROOT, { recursive: true, force: true }); });

const answer = ({ status, json }) => ({ status, ok: status >= 200 && status < 300, json: async () => json, text: async () => JSON.stringify(json) });
const said = (r) => JSON.parse(r.content[0].text);
const person = () => PR.handleProfileWritePerson({ person_name: 'Brian', profile_content: '## Brian\nNew bio.', change_note: 'note' }, CTX);

test('C3: each tool names itself as the writer, so the history tells them apart', async () => {
  await SM.handlePersonalityWrite({ mode: 'merge', content: '## A\nx', reason: 'r' }, CTX);
  await person();
  assert.deepEqual(sent.map((b) => b.writer), ['connector:personality_write', 'connector:profile_write_person']);
});

test('C5: remove_duplicate needs only a reason, sends no text, and hands back what was removed', async () => {
  assert.ok(SM.personalityWriteToolDefinition.inputSchema.properties.mode.enum.includes('remove_duplicate'));
  const gone = [{ ...PLACES[0], text: '## Session position - session_count: 4' }];
  write = { status: 200, json: { ok: true, changed: true, outcome: 'duplicate_removed', revision: 47, removed_copies: gone, kept_copy: [PLACES[1]] } };
  const r = await SM.handlePersonalityWrite({ mode: 'remove_duplicate', content: 'must not be sent', reason: 'repair' }, CTX);
  assert.deepEqual(sent[0], { tenant_id: 'ava-test', user_id: '38', mode: 'remove_duplicate', reason: 'repair', source: 'ai_auto', writer: 'connector:personality_write' });
  const out = said(r);
  assert.deepEqual([r.isError, out.written, out.outcome, out.removed_copies, out.kept_copy], [undefined, true, 'duplicate_removed', gone, [PLACES[1]]]);
  assert.match(out.note, /removed by its position/);
  write = { status: 200, json: { ok: true, changed: false, outcome: 'no_change_no_duplicate', revision: 47 } };
  const none = said(await SM.handlePersonalityWrite({ mode: 'remove_duplicate', reason: 'again' }, CTX));
  assert.deepEqual([none.written, 'removed_copies' in none], [false, false]);
  assert.match(none.note, /holds no section twice/);
  assert.equal(said(await SM.handlePersonalityWrite({ mode: 'remove_duplicate' }, CTX)).outcome, 'refused_reason_required');
});

test('C5: personality_write hands on where the copies stand and the gateway\'s next step', async () => {
  write = DUPLICATE;
  const r = await SM.handlePersonalityWrite({ mode: 'merge', content: '## A\nx', reason: 'r' }, CTX);
  const out = said(r);
  assert.deepEqual([r.isError, out.outcome, out.duplicate_sections, out.next_step], [true, 'refused_duplicate_protected_section', PLACES, STEP]);
});

test('C5: profile_write_person says why the gateway refused and what to do, not "retry when reachable"', async () => {
  write = DUPLICATE;
  const r = await person();
  const out = said(r);
  assert.equal(r.isError, true);
  assert.deepEqual([out.postgres.duplicate_sections, out.postgres.next_step], [PLACES, STEP]);
  assert.match(out.note, /The gateway refused it \(refused_duplicate_protected_section\): A profile holds one Session position\./);
  assert.equal(out.note.split(STEP).length, 2, 'the step is said once');
  assert.doesNotMatch(out.note, /Retry when the gateway is reachable/);
  assert.equal(existsSync(PROFILES), false);
  // A refusal whose message does not carry the step gets it added.
  write = { status: 409, json: { outcome: 'refused_line_breaks_lost', message: 'The text sent has lost its line breaks.', next_step: 'Send it again.' } };
  assert.match(said(await person()).note, /lost its line breaks\. Send it again\.$/);
});

test('C5: an outage is still an outage', async () => {
  write = new Error('ECONNREFUSED');
  assert.match(said(await person()).note, /Retry when the gateway is reachable\.$/);
  write = { status: 500, json: {} };
  assert.match(said(await person()).note, /Retry when the gateway is reachable\.$/);
});
