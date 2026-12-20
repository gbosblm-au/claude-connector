// src/tools/profiles.js  v10.8.0 (v13.59.0: Postgres only for reads)
// Two profile tools. From claude-connector v13.59.0 (WORK-ORDER-2026-12-13-03
// Part E) the profile is the gateway's Postgres row, and PROFILES.md on the
// volume is an export written after a Postgres write: no code reads it as a
// source. The file layout below is the export's.
//
// profile_read         - Read the stored profile at session start from the
//                        gateway (POST /ti-tools/profile-read). Returns its
//                        content plus the persons its sections name. Called
//                        after skill_read.
// profile_write_person - Write or update a specific person's full profile section.
//                        Creates a new section if the person is not yet in the file.
//                        Called after substantive turns when new profile-relevant
//                        information has emerged, and when a new person is confirmed
//                        following a style-anomaly check.
//
// File location on Railway volume:
//   Derived from SKILL_FILE_PATH: /data/skill/PROFILES.md
//   Override via PROFILES_FILE_PATH env var.
//
// File format (PROFILES.md):
//   # Ava User Profiles
//   <header paragraph>
//
//   ---
//
//   ## [Person Name]
//
//   **Relationship:** [primary operator | occasional user | other]
//   **First observed:** YYYY-MM-DD
//   **Last updated:** YYYY-MM-DD
//   **Session count:** N
//
//   ### Communication style
//   ...
//   ### Cognitive style
//   ...
//   ### Emotional patterns
//   ...
//   ### Challenges and recurring themes
//   ...
//   ### Personal context
//   ...
//   ### Ava interaction preferences
//   ...
//   ### Style anomaly baseline
//   ...
//   ### Reliability flags
//   ...
//
//   ---
//
// Person section parsing:
//   Sections are delimited by lines containing only "---".
//   The first section is the file header (no ## heading).
//   Subsequent sections begin with "## [Person Name]".
//
// Anomaly detection:
//   The style_signals object returned by profile_read is a structured extract
//   of the Style anomaly baseline section for each known person. Ava compares
//   the first 3-5 exchanges of a session against these signals. Significant
//   deviation (2+ dimensions clearly off) triggers a single check-in question.
//   Tool does not enforce this - it is a SKILL.md behavioural discipline.
//
// WordPress backup:
//   Non-blocking push to POST /wp-json/ava-skill/v1/profiles after every
//   profile_write_person call. Uses WP_SKILL_URL + WP_SKILL_KEY env vars.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { log } from '../utils/logger.js';
import {
  resolveSessionIdentity,
  gatewayConfigured,
  profileReadRemote,
  profileWriteRemote,
} from './ti-tools-client.js';

// ---------------------------------------------------------------------------
// Path helper
// ---------------------------------------------------------------------------

function getProfilesPaths() {
  const skillPath  = process.env.SKILL_FILE_PATH   || '/data/skill/SKILL.md';
  const filePath   = process.env.PROFILES_FILE_PATH || skillPath.replace(/SKILL\.md$/, 'PROFILES.md');
  const wpUrl      = (process.env.WP_SKILL_URL || '').replace(/\/$/, '');
  const wpKey      = process.env.WP_SKILL_KEY  || '';
  return { filePath, wpUrl, wpKey };
}

function ensureDir(filePath) {
  const dir = filePath.replace(/[/\\][^/\\]+$/, '');
  if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
}

// ---------------------------------------------------------------------------
// Initial file content (used when PROFILES.md does not yet exist)
// ---------------------------------------------------------------------------

const PROFILES_HEADER = `# Ava User Profiles

Autonomous psychometric and behavioural profiles for individuals Ava interacts with on this deployment. Built and updated from observed conversation patterns across sessions. All observations are dated. Observations that have not been confirmed for 90+ days should be treated as potentially stale and noted accordingly.

These profiles inform calibration silently. They are internal context, not conversational material. Ava does not cite the profile in conversation unless explicitly asked. The profile shapes how Ava reads the room, not what she says about having read it.

`;

// ---------------------------------------------------------------------------
// Section parsing utilities
// ---------------------------------------------------------------------------

// Split PROFILES.md into sections. Returns an array of section strings.
// The first element is the header block (no ## heading).
// Subsequent elements are person blocks starting with ## [Name].
function splitSections(content) {
  // Normalise line endings
  const normalised = content.replace(/\r\n/g, '\n');
  // Split on lines that are exactly "---" (with optional surrounding whitespace)
  const parts = normalised.split(/\n---\n/);
  return parts.map(p => p.trim()).filter(p => p.length > 0);
}

// Reassemble sections back into PROFILES.md content.
function joinSections(sections) {
  if (sections.length === 0) return PROFILES_HEADER.trimEnd() + '\n';
  return sections.join('\n\n---\n\n') + '\n\n---\n';
}

// Extract the person name from a section string (first ## heading).
// Returns null if the section has no ## heading (i.e. it is the file header).
function extractPersonName(section) {
  const match = section.match(/^##\s+(.+)$/m);
  return match ? match[1].trim() : null;
}

// Case-insensitive name comparison helper.
function namesMatch(a, b) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

// Build a flat list of persons and their key style signals for anomaly detection.
// Returns an array of { name, relationship, first_observed, last_updated, session_count, style_signals }
function extractPersonsList(sections) {
  const persons = [];
  for (const section of sections) {
    const name = extractPersonName(section);
    if (!name) continue; // skip file header

    const rel       = extractField(section, 'Relationship');
    const firstObs  = extractField(section, 'First observed');
    const lastUpd   = extractField(section, 'Last updated');
    const sessCount = extractField(section, 'Session count');
    const baseline  = extractSubsection(section, 'Style anomaly baseline');

    persons.push({
      name,
      relationship:    rel      || 'unknown',
      first_observed:  firstObs || null,
      last_updated:    lastUpd  || null,
      session_count:   sessCount ? parseInt(sessCount, 10) || 0 : 0,
      style_signals:   baseline ? baseline.trim() : null,
    });
  }
  return persons;
}

// Extract a bold-label field value from a person section.
// Matches "**Label:** value" pattern.
function extractField(section, label) {
  const re = new RegExp(`\\*\\*${label}:\\*\\*\\s*(.+)$`, 'm');
  const m  = section.match(re);
  return m ? m[1].trim() : null;
}

// Extract the text content of a ### subsection.
function extractSubsection(section, heading) {
  const re = new RegExp(`###\\s+${heading}\\s*\\n([\\s\\S]*?)(?=\\n###|$)`, 'i');
  const m  = section.match(re);
  return m ? m[1].trim() : null;
}

// ---------------------------------------------------------------------------
// WordPress backup (non-blocking)
// ---------------------------------------------------------------------------

async function pushProfilesToWordPress(content, personCount, wpUrl, wpKey) {
  if (!wpUrl || !wpKey) return { skipped: true, reason: 'WP_SKILL_URL or WP_SKILL_KEY not configured' };
  try {
    const res = await fetch(`${wpUrl}/profiles`, {
      method:  'POST',
      headers: {
        'Content-Type':    'application/json',
        'X-Ava-Skill-Key': wpKey,
        'User-Agent':      'claude-connector/10.8.0 (ava-profiles-sync)',
      },
      body: JSON.stringify({
        content,
        person_count: personCount,
        timestamp:    new Date().toISOString(),
      }),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: t.slice(0, 200) };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function formatWpResult(r) {
  if (r.skipped) return 'not configured';
  if (r.ok)      return 'ok';
  return `failed: ${r.error || String(r.status || 'unknown')}`;
}

// ---------------------------------------------------------------------------
// WordPress restore handler
// Called by POST /restore-profiles in server-http.js.
// Accepts a parsed request body from the WordPress admin "Push to Railway" action.
// ---------------------------------------------------------------------------

export async function handleProfilesRestoreFromWp(body) {
  const { filePath } = getProfilesPaths();
  const content       = typeof body.content        === 'string' ? body.content        : '';
  const changeSummary = typeof body.change_summary === 'string' ? body.change_summary : 'WordPress admin restore push';

  if (!content.trim()) {
    return { success: false, error: 'content is required and must not be empty.' };
  }

  ensureDir(filePath);

  try {
    writeFileSync(filePath, content, 'utf8');
    const sections    = splitSections(content);
    const persons     = extractPersonsList(sections);
    const personCount = persons.length;
    log('info', `restore-profiles: wrote ${content.split('\n').length} lines, ${personCount} person(s) from WordPress push`);
    return { success: true, person_count: personCount, persons: persons.map(p => p.name), change_summary: changeSummary };
  } catch (err) {
    log('error', `restore-profiles write failed: ${err.message}`);
    return { success: false, error: err.message };
  }
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

export const profileReadToolDefinition = {
  name: 'profile_read',
  description:
    'Read the stored profile at session start from the gateway\'s Postgres store (this session\'s tenant ' +
    'and user). Returns the profile content plus a structured persons list with style_signals for each ' +
    'person its sections name. style_signals contains the Style anomaly baseline text used to compare ' +
    'against the current session\'s interaction pattern. Call this at session start immediately after ' +
    'skill_read. If no profile is stored, returns an empty persons list and a note to begin building it; ' +
    'if it cannot be read, the note says why. PROFILES.md on the volume is not read.',
  inputSchema: {
    type: 'object',
    properties: {
      person_name: {
        type:        'string',
        description: 'Optional. If provided, returns only the section for this person. ' +
                     'Omit to return the whole profile and all persons.',
      },
    },
    required: [],
  },
};

export const profileWritePersonToolDefinition = {
  name: 'profile_write_person',
  description:
    'Write or update a specific person\'s profile section in the gateway\'s Postgres profile. The call needs a ' +
    'tenant and user and a configured gateway; without them nothing is written and the answer says why. After a ' +
    'Postgres write, PROFILES.md on the volume is rewritten as an export, which nothing reads. In Postgres the stored profile ' +
    'is read and written back whole, with only this person\'s section replaced; the answer lists the ' +
    'sections carried and substituted. If the read or the write fails or is refused (for instance because ' +
    'the profile changed since it was read), nothing is written and the answer says so. ' +
    'If the person already exists in the file, their section is fully replaced. ' +
    'If the person does not exist, a new section is appended. ' +
    'Call this: (a) after any substantive turn where new profile-relevant ' +
    'information has emerged (communication style, cognitive patterns, emotional ' +
    'signals, personal context, challenges, interaction preferences); ' +
    '(b) when a new person is confirmed following a style-anomaly check; ' +
    '(c) when existing profile information has become clearly obsolete. ' +
    'profile_content must be the full markdown block for this person: ' +
    'from "## [Name]" through the final section. ' +
    'Do not maintain a session count or last-session date by hand: the gateway stamps them in the ' +
    'Session position section of the Postgres profile. ' +
    'Always update the Style anomaly baseline section with the most current signals. ' +
    'Add a reliability flag entry when an observation may have become stale.',
  inputSchema: {
    type: 'object',
    properties: {
      person_name: {
        type:        'string',
        description: 'Name of the person whose profile is being written or updated. ' +
                     'Must match the ## heading in profile_content exactly.',
      },
      profile_content: {
        type:        'string',
        description: 'Full markdown block for this person. Must start with ' +
                     '"## [Person Name]\\n\\n" and include all sections: ' +
                     'Relationship, First observed, Last updated, Session count, ' +
                     'Communication style, Cognitive style, Emotional patterns, ' +
                     'Challenges and recurring themes, Personal context, ' +
                     'Ava interaction preferences, Style anomaly baseline, ' +
                     'Reliability flags.',
      },
      change_note: {
        type:        'string',
        description: 'Brief note on what changed in this update (max 200 chars). ' +
                     'E.g. "Updated emotional patterns; added reliability flag for job situation".',
      },
    },
    required: ['person_name', 'profile_content', 'change_note'],
  },
};

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

/**
 * 13.55.0 (WORK-ORDER-2026-12-12-05 R9, R12): compose the WHOLE stored row
 * with one person's section substituted, for a replace that carries every
 * section (Gateway 2.428.0's R13 refuses anything less).
 *
 * Sections are the gateway's: level-2 ("## ") headings, as
 * lib/personality-merge.js parseMarkdownSections reads them. The person's
 * section runs from its heading to the next "## " line; it is replaced by
 * profileContent and every other byte of the row is kept. With no section of
 * that name, profileContent is appended. profileContent must carry exactly one
 * level-2 heading: a payload with more would substitute one section and add
 * or duplicate others, which is not this tool's write.
 *
 * @param {string} rowContent      The stored row as read (may be '' for no row).
 * @param {string} profileContent  "## Name" block, already validated.
 * @returns {{ok:true, content:string, sections_carried:string[], sections_substituted:string[], sections_added:string[]}
 *          | {ok:false, reason:string}}
 */
export function composeProfileRow(rowContent, profileContent) {
  const heading = (s) => s.replace(/^##\s+/, '').trim();
  const block = String(profileContent || '').replace(/\r\n/g, '\n').trim();
  const blockHeads = block.split('\n').filter(l => /^## /.test(l));
  if (blockHeads.length !== 1) {
    return { ok: false, reason: `profile_content carries ${blockHeads.length} level-2 ("## ") headings; exactly one, the person's, can be substituted into the stored profile.` };
  }
  const name = heading(blockHeads[0]);
  const src = String(rowContent || '').replace(/\r\n/g, '\n');
  const lines = src.split('\n');
  const at = lines.findIndex(l => /^## /.test(l) && namesMatch(heading(l), name));
  let out;
  let substituted = [];
  let added = [];
  if (at === -1) {
    const baseText = src.trimEnd();
    out = baseText ? `${baseText}\n\n${block}` : block;
    added = [name];
  } else {
    let end = lines.length;
    for (let i = at + 1; i < lines.length; i++) if (/^## /.test(lines[i])) { end = i; break; }
    const before = lines.slice(0, at);
    const after = lines.slice(end);
    out = [...before, ...block.split('\n'), ...(after.length ? ['', ...after] : [])].join('\n').trimEnd();
    substituted = [heading(lines[at])];
  }
  const carried = out.split('\n').filter(l => /^## /.test(l)).map(heading);
  return { ok: true, content: out, sections_carried: carried, sections_substituted: substituted, sections_added: added };
}

function mcpText(payload, isError = false) {
  const out = { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
  if (isError) out.isError = true;
  return out;
}

/**
 * The read payload from a stored Postgres row: its content, and the persons
 * its level-2 ("## ") sections name, or the one person asked for. Pure.
 *
 * @param {string} content       The stored row.
 * @param {string} personFilter  person_name, or ''.
 * @returns {object}
 */
function payloadFromRow(content, personFilter) {
  const sections = splitSections(content);
  const persons = extractPersonsList(sections);
  if (!personFilter) return { content, persons, person_count: persons.length };
  const section = sections.find((sec) => {
    const n = extractPersonName(sec);
    return n && namesMatch(n, personFilter);
  });
  if (!section) {
    return {
      content: null, persons: persons.map((x) => x.name), person_count: persons.length,
      note: `Person "${personFilter}" is not a section of the stored profile. Known: ${persons.map((x) => x.name).join(', ') || 'none'}.`,
    };
  }
  return { content: section, person: persons.find((x) => namesMatch(x.name, personFilter)) || null, person_count: persons.length };
}

/**
 * profile_read -- Postgres only.
 *
 * v13.59.0 (WORK-ORDER-2026-12-13-03 Part E, R22, C8; Brian, 2026-12-13:
 * "Profiles.md should be deprecated in lieu of a postgres table ... This should
 * not be attempting to load"): PROFILES.md on the volume is not read. Until
 * v13.59.0 this tool read the file on every call, served its content beside
 * the Postgres row, fell back to it when the gateway was unreachable or had no
 * row, and seeded Postgres from it on a 404. The profile is the gateway's
 * Postgres row (POST /ti-tools/profile-read); when it cannot be read, the
 * answer says why and carries no profile. The file is not deleted (P3), and
 * profile_write_person still writes it as an export after a Postgres write.
 *
 * The response keeps its fields: content, persons and person_count now come
 * from the stored row's sections, beside personality_content and the rest.
 *
 * @param {object} args     Tool args (may include person_name, tenant_id, user_id).
 * @param {object} [context] Per-call { tenant_id, user_id } from the gateway.
 */
export async function handleProfileRead(args = {}, context = null) {
  const personFilter = (args.person_name || '').trim();
  const { tenantId, userId } = resolveSessionIdentity(context, args);
  const unavailable = (why, freshness) => mcpText({
    content: null, persons: [], person_count: 0, existing: false, profile_source: 'unavailable', profile_freshness: freshness,
    note: `No profile read: ${why}. The profile is the gateway's Postgres row; PROFILES.md on the volume is not read (WORK-ORDER-2026-12-13-03).`,
  });

  if (!gatewayConfigured()) {
    return unavailable('the gateway is not configured', 'Sessions since the last profile write: not computed on this surface (the gateway is not configured).');
  }
  if (!tenantId || !userId) {
    return unavailable('this call carries no tenant and user', 'Sessions since the last profile write: not computed on this surface (no tenant or user for this call).');
  }
  let remote;
  try {
    remote = await profileReadRemote(tenantId, userId);
  } catch (err) {
    log('warn', `profile_read: gateway read failed: ${err.message}`);
    return unavailable(`the gateway read failed (${err.message})`, 'Sessions since the last profile write: not computed on this surface (the gateway did not answer).');
  }
  const freshnessLine = typeof remote.freshness_line === 'string' && remote.freshness_line
    ? remote.freshness_line
    : 'Sessions since the last profile write: not computed on this surface (the gateway sent no count; it is older than 2.429.0).';
  if (!remote.existing) {
    return mcpText({
      content: '', persons: [], person_count: 0, existing: false, profile_source: 'postgres', profile_freshness: freshnessLine,
      ...(Number.isInteger(remote.revision) ? { personality_revision: remote.revision } : {}),
      note: 'No profile is stored for this user. Build one from the session and write it with profile_write_person or the gateway\'s personality_write. '
        + 'PROFILES.md on the volume is not read and is not seeded from (WORK-ORDER-2026-12-13-03).',
    });
  }
  const content = typeof remote.content === 'string' ? remote.content : '';
  return mcpText({
    ...payloadFromRow(content, personFilter),
    profile_source: 'postgres',
    profile_freshness: freshnessLine,
    personality_content: remote.content,
    personality_revision: remote.revision,
    personality_updated_at: remote.updated_at,
    personality_source: remote.source || null,
    existing: true,
  });
}

/**
 * profile_write_person -- Postgres-primary write, PROFILES.md cache.
 *
 * 13.54.0 (WORK-ORDER-2026-12-12-04 R11, R12): which store is primary is
 * decided before the write, never after a failure.
 *   - Gateway configured and identity resolved: Postgres is the store. On
 *     success the PROFILES.md cache and the WordPress push follow as before.
 *     On ANY failure (unreachable, refused, rejected) nothing is written to the
 *     volume and the answer is success:false with primary_store 'none', the
 *     gateway's outcome and, for a refusal, the sections it names. Until this
 *     release the volume was written anyway and the answer said success:true,
 *     primary_store 'volume': a write that missed the profile the gateway loads
 *     read as a success (R12, no automatic store fallback on a write).
 *   - Gateway not configured, or no tenant/user identity for this call:
 *     Postgres is skipped, and the answer says so and why
 *     (postgres.skipped_reason), with primary_store 'volume' (R11).
 *     CHANGED in v13.59.0 (WORK-ORDER-2026-12-13-03 Part E, R21, R22): nothing
 *     reads PROFILES.md now, so a volume-only write would be a silent loss.
 *     A skipped Postgres write is NOT WRITTEN anywhere (success:false,
 *     primary_store 'none'), and the PROFILES.md export and its WordPress push
 *     follow a Postgres write only. The export reads the file it rewrites
 *     (to keep the other persons' sections); that is the export, not a source.
 *
 * 13.55.0 (WORK-ORDER-2026-12-12-05 R8 to R12). In 13.54.0 Postgres was
 * written with mode 'replace' and this person's section alone. Gateway
 * 2.428.0 (R13) refuses a replace that would delete another section, and every
 * stored row carries more than one, so from 13.54.0 this tool was refused on
 * every row, always: a claude.ai session could not update the profile at all.
 * That was a lost write path, not a queued improvement. Now:
 *   - the stored row is read (profile-read) and its revision kept;
 *   - the whole row is composed with this person's section substituted in
 *     place (composeProfileRow), every other section carried byte for byte;
 *   - the replace carries base_revision, the revision read, and Gateway
 *     2.429.0 refuses it if the row has moved since;
 *   - a failed read, an existing row read back empty, a read with no revision
 *     or a payload that cannot be substituted produces no write at all;
 *   - the answer names base_revision, sections_carried, sections_substituted
 *     and sections_added.
 * A refusal is reported as it came, never retried another way.
 *
 * @param {object} args      Tool args (person_name, profile_content, change_note, ...).
 * @param {object} [context] Per-call { tenant_id, user_id } from the gateway.
 */
export async function handleProfileWritePerson(args = {}, context = null) {
  const { filePath, wpUrl, wpKey } = getProfilesPaths();
  ensureDir(filePath);

  const personName     = (args.person_name     || '').trim();
  const profileContent = (args.profile_content || '').trim();
  const changeNote     = (args.change_note     || '').slice(0, 200);

  if (!personName)     return mcpText({ error: 'person_name is required.' }, true);
  if (!profileContent) return mcpText({ error: 'profile_content is required.' }, true);

  // Validate profile_content starts with the correct ## heading
  const headingRe = /^##\s+/m;
  if (!headingRe.test(profileContent)) {
    return mcpText({
      error: 'profile_content must start with "## [Person Name]". ' +
             'Ensure the content begins with the person\'s ## heading.',
    }, true);
  }

  // Verify the ## heading in profile_content matches person_name
  const headingMatch = profileContent.match(/^##\s+(.+)$/m);
  const headingName  = headingMatch ? headingMatch[1].trim() : '';
  if (!namesMatch(headingName, personName)) {
    return mcpText({
      error: `person_name "${personName}" does not match the ## heading "${headingName}" in profile_content. ` +
             'These must match exactly (case-insensitive).',
    }, true);
  }

  // --- Postgres primary write ----------------------------------------------
  const { tenantId, userId } = resolveSessionIdentity(context, args);
  let postgres;
  if (!gatewayConfigured() || !tenantId || !userId) {
    const missing = [!tenantId ? 'tenant_id' : null, !userId ? 'user_id' : null].filter(Boolean).join(' and ');
    postgres = { attempted: false, skipped_reason: !gatewayConfigured() ? 'gateway_not_configured' : `identity_unresolved: no ${missing} for this call` };
    log('warn', `profile_write_person: Postgres skipped (${postgres.skipped_reason}); nothing written.`);
    return mcpText({
      success: false, person_name: personName, change_note: changeNote, primary_store: 'none', postgres,
      note: `NOT WRITTEN. Postgres was skipped (${postgres.skipped_reason}). The profile is the gateway's Postgres row, and PROFILES.md `
        + 'is no longer read by anything (WORK-ORDER-2026-12-13-03), so a volume-only write would not be loaded. Retry from a session with '
        + 'a tenant and user, with the gateway configured.',
    }, true);
  } else {
    // 13.55.0 (WORK-ORDER-2026-12-12-05 R9 to R12): read, compose the whole
    // row, replace with base_revision. A failed read, an existing row read
    // back empty, or a payload that cannot be substituted produces no write.
    let read;
    try {
      read = await profileReadRemote(tenantId, userId);
    } catch (err) {
      postgres = { attempted: false, ok: false, outcome: 'refused_read_failed', error: err.message, status: err.status || null };
      log('warn', `profile_write_person: profile read failed; no replace composed: ${err.message}`);
      return mcpText({
        success: false, person_name: personName, change_note: changeNote, primary_store: 'none', postgres,
        note: 'NOT WRITTEN. The stored profile could not be read, so no whole-row replace could be composed, and none is sent from '
          + 'a read that did not happen: a replace without the rest of the row would delete it. Retry when the gateway is reachable.',
      }, true);
    }
    if (read.existing && !(typeof read.content === 'string' && read.content.trim())) {
      postgres = { attempted: false, ok: false, outcome: 'refused_read_empty', revision: read.revision ?? null };
      return mcpText({
        success: false, person_name: personName, change_note: changeNote, primary_store: 'none', postgres,
        note: 'NOT WRITTEN. The gateway reported a stored profile but returned no content for it, so no replace is composed from it.',
      }, true);
    }
    const baseRevision = Number.isInteger(read.revision) ? read.revision : (read.existing ? null : 0);
    if (baseRevision === null) {
      postgres = { attempted: false, ok: false, outcome: 'refused_read_no_revision' };
      return mcpText({
        success: false, person_name: personName, change_note: changeNote, primary_store: 'none', postgres,
        note: 'NOT WRITTEN. The stored profile was read without a revision, so the replace could not carry the base it was composed from.',
      }, true);
    }
    const composed = composeProfileRow(read.existing ? read.content : '', profileContent);
    if (!composed.ok) {
      postgres = { attempted: false, ok: false, outcome: 'refused_compose', reason: composed.reason, base_revision: baseRevision };
      return mcpText({
        success: false, person_name: personName, change_note: changeNote, primary_store: 'none', postgres,
        note: `NOT WRITTEN. ${composed.reason}`,
      }, true);
    }
    const payloadShape = {
      base_revision: baseRevision,
      sections_carried: composed.sections_carried,
      sections_substituted: composed.sections_substituted,
      sections_added: composed.sections_added,
    };
    try {
      const res = await profileWriteRemote({
        tenantId, userId, mode: 'replace',
        content: composed.content,
        reason: changeNote || 'profile_write_person',
        source: 'ai_auto',
        baseRevision,
        writer: 'connector:profile_write_person',
      });
      postgres = {
        attempted: true, ok: true, changed: res.changed === true, revision: res.revision,
        outcome: res.outcome || null, discarded: Array.isArray(res.discarded) ? res.discarded : [],
        ...payloadShape,
      };
      if (typeof read.freshness_line === 'string' && read.freshness_line) postgres.freshness_before_write = read.freshness_line;
      log('info', `profile_write_person: Postgres write ok (user=${userId}, outcome=${postgres.outcome}, rev=${postgres.revision}).`);
    } catch (err) {
      const body = err && err.body && typeof err.body === 'object' ? err.body : null;
      postgres = {
        attempted: true, ok: false, error: err.message,
        status: err.status || null,
        outcome: (body && (body.outcome || body.error)) || (err.status ? 'error' : 'unreachable'),
        ...payloadShape,
      };
      if (body && body.message) postgres.message = body.message;
      for (const k of ['missing_sections', 'extra_sections', 'protected_sections', 'duplicate_sections']) if (body && Array.isArray(body[k])) postgres[k] = body[k];
      if (body && typeof body.next_step === 'string' && body.next_step) postgres.next_step = body.next_step;
      for (const k of ['current_revision']) if (body && body[k] !== undefined) postgres[k] = body[k];
      log('warn', `profile_write_person: Postgres write failed (${postgres.outcome}); nothing written to PROFILES.md: ${err.message}`);
      return mcpText({
        success:       false,
        person_name:   personName,
        change_note:   changeNote,
        primary_store: 'none',
        postgres,
        note: 'NOT WRITTEN. The profile the gateway loads (Postgres) did not take this write, and the volume copy is not '
          + 'written in its place: a volume-only write would not be loaded into the next session. '
          + (postgres.outcome === 'refused_stale_base_revision'
            ? `The profile changed after it was read (read at revision ${baseRevision}, now ${postgres.current_revision ?? 'newer'}). Read it again and recompose.`
            : postgres.missing_sections
              ? `The gateway refused a replace that would delete: ${postgres.missing_sections.map(h => `"${h}"`).join(', ')}. `
                + 'Record new observations with the gateway\'s personality_write (mode "append_section" or "calibration") instead.'
              // 13.73.0 (WORK-ORDER-2026-12-20-01 C5): a refusal is not an
              // outage. The gateway was reached and said why, and sending the
              // same write again gets the same answer.
              : /^refused_/.test(String(postgres.outcome))
                ? `The gateway refused it (${postgres.outcome})${postgres.message ? `: ${postgres.message}` : '.'}`
                  + (postgres.next_step && !String(postgres.message || '').includes(postgres.next_step) ? ` ${postgres.next_step}` : '')
                : 'Retry when the gateway is reachable.'),
      }, true);
    }
  }

  // --- PROFILES.md export write (after a Postgres write only; v13.59.0) -----
  const existing = existsSync(filePath) ? readFileSync(filePath, 'utf8') : PROFILES_HEADER;
  const sections = splitSections(existing);

  const headerSection  = sections.find(s => !extractPersonName(s)) || PROFILES_HEADER.trim();
  const personSections = sections.filter(s => extractPersonName(s) !== null);

  const existingIdx = personSections.findIndex(s => {
    const n = extractPersonName(s);
    return n && namesMatch(n, personName);
  });

  let isNew = false;
  if (existingIdx >= 0) {
    personSections[existingIdx] = profileContent;
  } else {
    personSections.push(profileContent);
    isNew = true;
  }

  const allSections    = [headerSection, ...personSections];
  const updatedContent = joinSections(allSections);
  writeFileSync(filePath, updatedContent, 'utf8');

  const personCount = personSections.length;
  const primaryStore = 'postgres';

  log('info', `profile_write_person: ${isNew ? 'created' : 'updated'} "${personName}" (${personCount} person(s)) primary=${primaryStore} - ${changeNote}`);

  // Non-blocking WordPress push
  let wpResult = { skipped: true };
  try {
    wpResult = await pushProfilesToWordPress(updatedContent, personCount, wpUrl, wpKey);
  } catch (err) {
    wpResult = { ok: false, error: err.message };
    log('warn', `profile_write_person: WP push failed: ${err.message}`);
  }

  return mcpText({
    success:          true,
    person_name:      personName,
    operation:        isNew ? 'created' : 'updated',
    person_count:     personCount,
    change_note:      changeNote,
    primary_store:    primaryStore,
    postgres,
    profiles_md_export: 'written after the Postgres write; nothing reads it (WORK-ORDER-2026-12-13-03 R21)',
    wordpress_backup: formatWpResult(wpResult),
  });
}
