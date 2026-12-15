// src/tools/skill.js  v10.6.0
// Six tools for Ava SKILL.md management on Railway persistent volume.
//
// skill_read            - Load SKILL.md (current, pending, additions, or historical).
//                         Canonical read also returns additions_content + additions_count
//                         so session start requires only one call.
// skill_write           - Full canonical rewrite with versioning and WP backup.
//                         For SGA, structural amendments, and initial seeding only.
//                         NOT for incremental PF-session additions (use skill_write_addition).
// skill_write_addition  - Append a single ADDITION block to SKILL_ADDITIONS.md.
//                         Tiny write. No canonical transmission. Used every PF Session A,
//                         every book log entry, and any approved minor addition.
// skill_merge_additions - Apply every block in SKILL_ADDITIONS.md to the canonical SKILL.md,
//                         write the merged result as a new canonical version, clear the
//                         additions file. Called at OSC pre-step.
// skill_history         - List version history from the local history manifest.
// skill_rollback        - Restore a previous version (creates a new version in the trail).
//
// File layout on Railway volume (/data/skill/ by default):
//   SKILL.md                         - live canonical file
//   SKILL_PENDING.md                 - structural amendment staging file
//   SKILL_ADDITIONS.md               - append-only incremental additions log
//   skill_meta.json                  - current version metadata
//   additions_meta.json              - additions metadata (count, last session)
//   skill_history.json               - last 50 version headers (no content)
//   versions/
//     SKILL_YYYYMMDD_HHMMSS_vNNN.md  - archived version content
//
// ADDITION block format in SKILL_ADDITIONS.md:
//   ## ADDITION: {session_id} {ISO_timestamp}
//   Change-summary: {text}
//   Location-type: insert_after | prepend_list
//   Location-anchor: {distinctive text on the insertion-point line}
//
//   {content to insert}
//
//   ---
//
// Location types:
//   insert_after  - insert after the line containing location_anchor.
//                   For PF Session A paragraph additions.
//   prepend_list  - find anchor line, then first "- " list item after it,
//                   insert new content immediately before that list item.
//                   For book log entries.

import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { log } from '../utils/logger.js';
// TENAX-2026-10-15-01 H-3: skill-file mutations are ledgered. Restored: dropped
// when the WO-2026-11-21-01 patch was merged into this branch.
import { appendLedgerEntry, fileDigest, contentDigest, actorFrom } from '../utils/moduleLedger.js';
// v13.38.0 (WO-2026-11-20-03 R4, R5, D6, D10): skill_audit groups the files by
// module id through the one resolver the compile also uses.
import {
  buildModuleSnapshot,
  moduleIdsIn,
  resolveModulePath,
  idsByFile,
} from './module-files.js';
import { getModularPaths } from './skill-modular.js';
import { inferModulePath } from './manifest-fragments.js';

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

function getSkillPaths() {
  const filePath    = process.env.SKILL_FILE_PATH   || '/data/skill/SKILL.md';
  const versionDir  = process.env.SKILL_VERSION_DIR || '/data/skill/versions/';
  const metaPath    = process.env.SKILL_META_PATH   || '/data/skill/skill_meta.json';
  const pendingPath       = filePath.replace(/SKILL\.md$/, 'SKILL_PENDING.md');
  const additionsPath     = filePath.replace(/SKILL\.md$/, 'SKILL_ADDITIONS.md');
  const additionsMetaPath = filePath.replace(/SKILL\.md$/, 'additions_meta.json');
  const historyPath       = filePath.replace(/SKILL\.md$/, 'skill_history.json');
  const wpSkillUrl  = (process.env.WP_SKILL_URL || '').replace(/\/$/, '');
  const wpSkillKey  = process.env.WP_SKILL_KEY || '';
  return { filePath, versionDir, metaPath, pendingPath, additionsPath, additionsMetaPath, historyPath, wpSkillUrl, wpSkillKey };
}

function ensureDirs(filePath, versionDir) {
  const skillDir = versionDir.replace(/[/\\]?versions[/\\]?$/, '');
  if (skillDir && !existsSync(skillDir)) mkdirSync(skillDir, { recursive: true });
  if (!existsSync(versionDir)) mkdirSync(versionDir, { recursive: true });
}

// ---------------------------------------------------------------------------
// JSON manifest helpers
// ---------------------------------------------------------------------------

function readJsonFile(path, fallback) {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

function readMeta(metaPath) {
  return readJsonFile(metaPath, { version_id: 'v000', version_number: 0, timestamp: null, line_count: 0, change_summary: 'initial', previous_version_id: null });
}

function readHistory(historyPath) {
  return readJsonFile(historyPath, { versions: [] });
}

function readAdditionsMeta(additionsMetaPath) {
  return readJsonFile(additionsMetaPath, { count: 0, last_updated: null, last_session_id: null });
}

function writeMeta(metaPath, meta)           { writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8'); }
function writeHistory(historyPath, obj)      { writeFileSync(historyPath, JSON.stringify(obj, null, 2), 'utf8'); }
function writeAdditionsMeta(path, meta)      { writeFileSync(path, JSON.stringify(meta, null, 2), 'utf8'); }

// ---------------------------------------------------------------------------
// Versioning utilities
// ---------------------------------------------------------------------------

function padVersion(n)  { return 'v' + String(n).padStart(3, '0'); }

function utcTimestampForFilename() {
  const n = new Date();
  const p = (x, w=2) => String(x).padStart(w,'0');
  return `${n.getUTCFullYear()}${p(n.getUTCMonth()+1)}${p(n.getUTCDate())}_${p(n.getUTCHours())}${p(n.getUTCMinutes())}${p(n.getUTCSeconds())}`;
}

function countLines(content) { return content ? content.split('\n').length : 0; }

function archiveCurrent(filePath, versionDir, currentVersionId) {
  if (!existsSync(filePath)) return null;
  const archiveFilename = `SKILL_${utcTimestampForFilename()}_${currentVersionId || 'v000'}.md`;
  writeFileSync(`${versionDir}${archiveFilename}`, readFileSync(filePath, 'utf8'), 'utf8');
  return archiveFilename;
}

// ---------------------------------------------------------------------------
// WordPress backup (non-blocking)
// ---------------------------------------------------------------------------

async function pushToWordPress(endpoint, content, meta, wpSkillUrl, wpSkillKey) {
  if (!wpSkillUrl || !wpSkillKey) return { skipped: true, reason: 'WP_SKILL_URL or WP_SKILL_KEY not configured' };
  try {
    const res = await fetch(`${wpSkillUrl}/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Ava-Skill-Key': wpSkillKey, 'User-Agent': 'claude-connector/10.6.0 (ava-skill-sync)' },
      body: JSON.stringify({ content, version_id: meta.version_id, line_count: meta.line_count, change_summary: meta.change_summary, timestamp: meta.timestamp }),
    });
    if (!res.ok) { const t = await res.text().catch(()=>''); return { ok: false, status: res.status, error: t.slice(0,200) }; }
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
}

function formatWpResult(r) {
  if (r.skipped) return 'not configured';
  if (r.ok)      return 'ok';
  return `failed: ${r.error || String(r.status || 'unknown')}`;
}

// ---------------------------------------------------------------------------
// Canonical write (shared by skill_write, skill_rollback, skill_merge_additions)
// ---------------------------------------------------------------------------

async function canonicalWrite(content, changeSummary, paths, ledgerCtx = {}) {
  const { filePath, versionDir, metaPath, historyPath, wpSkillUrl, wpSkillKey } = paths;
  const meta             = readMeta(metaPath);
  const prevLineCount    = meta.line_count || 0;
  const prevVersionId    = meta.version_id || 'v000';
  const newVersionNumber = (meta.version_number || 0) + 1;
  const newVersionId     = padVersion(newVersionNumber);
  const ts               = new Date().toISOString();
  const newLineCount     = countLines(content);
  const lineDelta        = newLineCount - prevLineCount;
  const archivedAs       = archiveCurrent(filePath, versionDir, prevVersionId);

  // v13.39.0 (H-3): the canonical skill file's mutation is ledgered with its
  // before/after sha256, whoever the caller (skill_write, rollback, merge,
  // a WordPress restore).
  const ledgerBefore = fileDigest(filePath);
  writeFileSync(filePath, content, 'utf8');
  appendLedgerEntry({
    file: filePath, kind: 'skill_file', action: ledgerCtx.action || 'write',
    actor: ledgerCtx.actor || 'mcp:direct', reason: changeSummary, tool: ledgerCtx.tool || 'skill_write',
    before: ledgerBefore, after: contentDigest(content), extra: { version_id: newVersionId },
  });

  const newMeta = { version_id: newVersionId, version_number: newVersionNumber, timestamp: ts, line_count: newLineCount, change_summary: changeSummary, previous_version_id: prevVersionId };
  writeMeta(metaPath, newMeta);

  const historyObj = readHistory(historyPath);
  historyObj.versions = [{ version_id: newVersionId, timestamp: ts, line_count: newLineCount, line_delta: lineDelta, change_summary: changeSummary }, ...(historyObj.versions || [])].slice(0, 50);
  writeHistory(historyPath, historyObj);

  let wpResult = { skipped: true };
  try { wpResult = await pushToWordPress('update', content, newMeta, wpSkillUrl, wpSkillKey); }
  catch (err) { wpResult = { ok: false, error: err.message }; log('warn', `skill canonical write WP backup failed: ${err.message}`); }

  log('info', `skill canonical write: ${newVersionId} (${newLineCount} lines, delta ${lineDelta >= 0 ? '+' : ''}${lineDelta}) - ${changeSummary}`);

  return { success: true, target: 'current', version_id: newVersionId, line_count: newLineCount, previous_line_count: prevLineCount, line_delta: lineDelta, wordpress_backup: formatWpResult(wpResult), archived_as: archivedAs, change_summary: changeSummary, timestamp: ts };
}

// ---------------------------------------------------------------------------
// ADDITION block format and parse/apply helpers
// ---------------------------------------------------------------------------

function formatAdditionBlock(sessionId, content, locationType, locationAnchor, changeSummary) {
  const ts = new Date().toISOString();
  return `## ADDITION: ${sessionId} ${ts}\nChange-summary: ${changeSummary}\nLocation-type: ${locationType}\nLocation-anchor: ${locationAnchor}\n\n${content.trim()}\n\n---\n\n`;
}

function parseAdditionBlocks(additionsContent) {
  if (!additionsContent || !additionsContent.trim()) return [];
  const blocks = [];
  const rawSections = additionsContent.split(/(?=^## ADDITION:)/m);

  for (const section of rawSections) {
    const trimmed = section.trim();
    if (!trimmed.startsWith('## ADDITION:')) continue;

    const lines      = trimmed.split('\n');
    const headerLine = lines[0].replace(/^## ADDITION:\s*/, '').trim();
    const sessionId  = headerLine.split(' ')[0] || 'unknown';

    let changeSummary = '', locationType = 'insert_after', locationAnchor = '', contentStart = -1;

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('Change-summary: '))   changeSummary  = line.slice('Change-summary: '.length).trim();
      else if (line.startsWith('Location-type: '))  locationType   = line.slice('Location-type: '.length).trim();
      else if (line.startsWith('Location-anchor: ')) locationAnchor = line.slice('Location-anchor: '.length).trim();
      else if (line.trim() === '' && locationAnchor && contentStart === -1) { contentStart = i + 1; break; }
    }

    if (contentStart < 0 || !locationAnchor) continue;

    let contentLines = lines.slice(contentStart);
    while (contentLines.length > 0 && (contentLines[contentLines.length-1].trim() === '---' || contentLines[contentLines.length-1].trim() === '')) contentLines.pop();
    const content = contentLines.join('\n').trimEnd();
    if (!content) continue;

    blocks.push({ sessionId, changeSummary, locationType, locationAnchor, content });
  }
  return blocks;
}

function applyAdditionBlock(skillContent, block) {
  const { locationType, locationAnchor, content } = block;
  const skillLines    = skillContent.split('\n');
  const contentLines  = content.split('\n');
  const anchorIdx     = skillLines.findIndex(line => line.includes(locationAnchor));

  if (anchorIdx === -1) {
    const warning = `Anchor not found: "${locationAnchor.slice(0,60)}" - content appended at end of file`;
    log('warn', `skill_merge_additions: ${warning}`);
    return { content: skillContent.trimEnd() + `\n\n<!-- ADDITION UNPLACED: ${warning} -->\n${content}\n`, placed: false, warning };
  }

  let insertAt;
  if (locationType === 'prepend_list') {
    insertAt = anchorIdx + 1;
    while (insertAt < skillLines.length && !skillLines[insertAt].startsWith('- ')) insertAt++;
    // insertAt points to first "- " line; we insert before it (no adjustment needed)
  } else {
    // insert_after
    insertAt = anchorIdx + 1;
  }

  const insertLines = [];
  const prevEmpty   = insertAt > 0 && skillLines[insertAt - 1].trim() === '';
  const nextEmpty   = insertAt < skillLines.length && skillLines[insertAt].trim() === '';

  if (locationType !== 'prepend_list') {
    if (!prevEmpty) insertLines.push('');
    insertLines.push(...contentLines);
    if (!nextEmpty) insertLines.push('');
  } else {
    insertLines.push(...contentLines);
  }

  skillLines.splice(insertAt, 0, ...insertLines);
  return { content: skillLines.join('\n'), placed: true, warning: null };
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

export const skillReadToolDefinition = {
  name: 'skill_read',
  description:
    'Load the Ava SKILL.md (or pending staging file, additions log, or historical version) ' +
    'from Railway persistent volume. Call this at session start after viewing the SKILL.md stub. ' +
    'Canonical read (default) also returns additions_content and additions_count so Ava can ' +
    'compose the full working skill from a single call.',
  inputSchema: {
    type: 'object',
    properties: {
      pending:    { type: 'boolean', description: 'If true, reads SKILL_PENDING.md instead of canonical. Default false.' },
      additions:  { type: 'boolean', description: 'If true, reads SKILL_ADDITIONS.md explicitly. Not needed at session start — additions already included in canonical read response.' },
      version_id: { type: 'string',  description: 'Version ID (e.g. "v038") to read a historical archived version.' },
    },
    required: [],
  },
};

export const skillWriteToolDefinition = {
  name: 'skill_write',
  description:
    'Full canonical rewrite of SKILL.md (or SKILL_PENDING.md) to Railway persistent volume. ' +
    'Use for SGA compression, structural paragraph amendments, and initial seeding only. ' +
    'Do NOT use for incremental PF Session A additions or book log entries — ' +
    'use skill_write_addition (avoids transmitting 600+ lines per entry). ' +
    'Canonical writes archive the prior version, increment version counter, update manifests, push WP backup.',
    inputSchema: {
    type: 'object',
    properties: {
      content:        { type: 'string',  description: 'Full new file content.' },
      change_summary: { type: 'string',  description: 'Max 200 characters. What changed and why.' },
      pending:        { type: 'boolean', description: 'If true, writes to SKILL_PENDING.md instead. Default false.' },
      target:         { type: 'string',  description: 'Write target. "skill" (default) or "manifest_append" to write MANIFEST_APPEND.json directly.' },
    },
    required: ['content', 'change_summary'],
  },
};

export const skillWriteAdditionToolDefinition = {
  name: 'skill_write_addition',
  description:
    'Append a single ADDITION block to SKILL_ADDITIONS.md on Railway persistent volume. ' +
    'Tiny append-only write — the full canonical SKILL.md is NOT transmitted. ' +
    'Use after every PF Session A (Type 7 paragraph), every book log entry, and any approved minor addition. ' +
    'Additions accumulate across a PF queue and are merged into the canonical at OSC pre-step via skill_merge_additions. ' +
    'location_type "insert_after" inserts after the anchor line (for paragraphs). ' +
    'location_type "prepend_list" inserts before the first "- " list item after the anchor (for book log entries).',
  inputSchema: {
    type: 'object',
    properties: {
      content:         { type: 'string', description: 'Text to insert. Full paragraph for session A additions. Single "- *Title* - Author (date) | genre | note" line for book log.' },
      location_type:   { type: 'string', enum: ['insert_after', 'prepend_list'], description: '"insert_after": insert after anchor line. "prepend_list": insert before first list item after anchor.' },
      location_anchor: { type: 'string', description: 'Distinctive text present on the insertion-point line. For insert_after: last unique phrase of preceding paragraph. For prepend_list: header line of the list (e.g. "**Books read.**").' },
      session_id:      { type: 'string', description: 'Identifier for this addition, e.g. "PF10-1A", "book-ZAMM", "book-log".' },
      change_summary:  { type: 'string', description: 'Max 200 characters. What this addition is.' },
    },
    required: ['content', 'location_type', 'location_anchor', 'session_id', 'change_summary'],
  },
};

export const skillMergeAdditionsToolDefinition = {
  name: 'skill_merge_additions',
  description:
    'Apply every ADDITION block in SKILL_ADDITIONS.md to the canonical SKILL.md, ' +
    'write the merged result as a new canonical version (with full versioning and WP backup), ' +
    'and clear SKILL_ADDITIONS.md. ' +
    'Called at OSC pre-step. Also callable on request mid-queue. ' +
    'Returns version ID, line count, blocks applied count, and any placement warnings.',
  inputSchema: {
    type: 'object',
    properties: {
      change_summary: { type: 'string', description: 'Max 200 characters. Summary for the new canonical version record.' },
    },
    required: ['change_summary'],
  },
};

export const skillHistoryToolDefinition = {
  name: 'skill_history',
  description:
    'List version history for Ava SKILL.md on Railway persistent volume. ' +
    'Returns version headers (id, timestamp, line count, line delta, change summary). ' +
    'Content not included. To read a specific version call skill_read with version_id.',
  inputSchema: {
    type: 'object',
    properties: {
      limit: { type: 'integer', description: 'Number of versions to return. Default 10, max 50.' },
    },
    required: [],
  },
};

export const skillRollbackToolDefinition = {
  name: 'skill_rollback',
  description:
    'Restore a previous version of Ava SKILL.md from the Railway archive. ' +
    'Reads the specified archived version, executes the full canonical write sequence. ' +
    'The rollback becomes a new version entry so the complete trail is preserved.',
  inputSchema: {
    type: 'object',
    properties: {
      version_id:     { type: 'string', description: 'Version ID to restore (e.g. "v038").' },
      change_summary: { type: 'string', description: 'Reason for rollback. Max 200 characters.' },
    },
    required: ['version_id', 'change_summary'],
  },
};

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function handleSkillRead(args) {
  const paths     = getSkillPaths();
  const { filePath, versionDir, metaPath, pendingPath, additionsPath, additionsMetaPath } = paths;
  const pending   = args.pending   === true;
  const additions = args.additions === true;
  const versionId = (args.version_id || '').trim();

  ensureDirs(filePath, versionDir);

  // Historical version read
  if (!pending && !additions && versionId) {
    let found = null;
    if (existsSync(versionDir)) {
      for (const f of readdirSync(versionDir)) {
        const m = f.match(/_v(\d{3})\.md$/);
        if (m && `v${m[1]}` === versionId) { found = f; break; }
      }
    }
    if (!found) return { content: [{ type: 'text', text: JSON.stringify({ error: `Version ${versionId} not found in archive.`, hint: 'Call skill_history to list available versions.' }, null, 2) }], isError: true };
    const content = readFileSync(`${versionDir}${found}`, 'utf8');
    return { content: [{ type: 'text', text: JSON.stringify({ content, target: 'history', version_id: versionId, line_count: countLines(content), filename: found }, null, 2) }] };
  }

  // Pending read
  if (pending) {
    if (!existsSync(pendingPath)) return { content: [{ type: 'text', text: JSON.stringify({ content: '', target: 'pending', line_count: 0, note: 'SKILL_PENDING.md does not exist.' }, null, 2) }] };
    const content = readFileSync(pendingPath, 'utf8');
    return { content: [{ type: 'text', text: JSON.stringify({ content, target: 'pending', line_count: countLines(content) }, null, 2) }] };
  }

  // Explicit additions read
  if (additions) {
    if (!existsSync(additionsPath)) return { content: [{ type: 'text', text: JSON.stringify({ content: '', target: 'additions', additions_count: 0, note: 'SKILL_ADDITIONS.md does not exist — no pending additions.' }, null, 2) }] };
    const content       = readFileSync(additionsPath, 'utf8');
    const additionsMeta = readAdditionsMeta(additionsMetaPath);
    return { content: [{ type: 'text', text: JSON.stringify({ content, target: 'additions', additions_count: additionsMeta.count || 0, last_updated: additionsMeta.last_updated, last_session_id: additionsMeta.last_session_id, line_count: countLines(content) }, null, 2) }] };
  }

  // Canonical read (default) — also returns additions summary for one-call session start
  if (!existsSync(filePath)) return { content: [{ type: 'text', text: JSON.stringify({ error: 'SKILL.md not found on Railway volume. Use skill_write to seed the initial version.', path: filePath, hint: 'Brian: upload the current SKILL.md in chat and call skill_write to initialise.' }, null, 2) }], isError: true };

  const content          = readFileSync(filePath, 'utf8');
  const meta             = readMeta(metaPath);
  const additionsMeta    = readAdditionsMeta(additionsMetaPath);
  const additionsContent = existsSync(additionsPath) ? readFileSync(additionsPath, 'utf8') : '';

  return {
    content: [{ type: 'text', text: JSON.stringify({
      content,
      target:            'current',
      version_id:        meta.version_id,
      line_count:        countLines(content),
      last_modified:     meta.timestamp,
      change_summary:    meta.change_summary,
      additions_count:   additionsMeta.count || 0,
      additions_content: additionsContent,
      additions_note:    (additionsMeta.count || 0) > 0
        ? `${additionsMeta.count} pending addition(s) from session ${additionsMeta.last_session_id}. Compose with canonical for full working skill.`
        : 'No pending additions.',
    }, null, 2) }],
  };
}

export async function handleSkillWrite(args, context = null) {
  const paths         = getSkillPaths();
  const { filePath, versionDir, pendingPath } = paths;
  const content       = typeof args.content === 'string' ? args.content : '';
  const changeSummary = (args.change_summary || '').slice(0, 200);
  const pending       = args.pending === true;
  const target        = (args.target || 'skill').trim();

  ensureDirs(filePath, versionDir);

  // --- MANIFEST_APPEND write target ---
  if (target === 'manifest_append') {
    const manifestAppendPath = (process.env.SKILL_FILE_PATH || '/data/skill/SKILL.md')
      .replace(/SKILL\.md$/, 'ava/MANIFEST_APPEND.json');

    // v13.39.0 (H-3): MANIFEST_APPEND is a compile input; its mutation is ledgered.
    const appendBefore = fileDigest(manifestAppendPath);
    writeFileSync(manifestAppendPath, content, 'utf8');
    appendLedgerEntry({
      file: manifestAppendPath, kind: 'skill_file', action: 'write', actor: actorFrom(context),
      reason: changeSummary, tool: 'skill_write', before: appendBefore, after: contentDigest(content),
      extra: { target: 'manifest_append' },
    });

    // Non-blocking WordPress backup
    const wpSkillUrl = process.env.WP_SKILL_URL || '';
    const wpSkillKey = process.env.WP_SKILL_KEY || '';
    if (wpSkillUrl && wpSkillKey) {
      fetch(`${wpSkillUrl.replace(/\/$/, '')}/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Ava-Skill-Key': wpSkillKey },
        body: JSON.stringify({
          content,
          version_id: 'manifest_append',
          line_count: countLines(content),
          change_summary: 'MANIFEST_APPEND update: ' + changeSummary,
          timestamp: new Date().toISOString(),
        }),
      }).catch(() => {});
    }

    log('info', `skill_write: MANIFEST_APPEND updated (${countLines(content)} lines) - ${changeSummary}`);
    return {
      content: [{ type: 'text', text: JSON.stringify({
        success: true,
        target: 'manifest_append',
        line_count: countLines(content),
        change_summary: changeSummary,
        note: 'MANIFEST_APPEND.json written directly to Railway volume.',
      }, null, 2) }],
    };
  }
  // --- End MANIFEST_APPEND write ---

  if (pending) {
    const pendingBefore = fileDigest(pendingPath);
    writeFileSync(pendingPath, content, 'utf8');
    appendLedgerEntry({
      file: pendingPath, kind: 'skill_file', action: 'write', actor: actorFrom(context),
      reason: changeSummary, tool: 'skill_write', before: pendingBefore, after: contentDigest(content),
      extra: { target: 'pending' },
    });
    return { content: [{ type: 'text', text: JSON.stringify({ success: true, target: 'pending', line_count: countLines(content), note: content === '' ? 'SKILL_PENDING.md cleared.' : 'SKILL_PENDING.md updated.' }, null, 2) }] };
  }

  const result = await canonicalWrite(content, changeSummary, paths, { action: 'write', tool: 'skill_write', actor: actorFrom(context) });
  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
}

export async function handleSkillWriteAddition(args, context = null) {
  const paths              = getSkillPaths();
  const { filePath, versionDir, additionsPath, additionsMetaPath } = paths;
  const content            = typeof args.content         === 'string' ? args.content.trim()  : '';
  const locationType       = (args.location_type   || 'insert_after').trim();
  const locationAnchor     = (args.location_anchor  || '').trim();
  const sessionId          = (args.session_id       || 'unknown').trim();
  const changeSummary      = (args.change_summary   || '').slice(0, 200);

  ensureDirs(filePath, versionDir);

  if (!content)        return { content: [{ type: 'text', text: JSON.stringify({ error: 'content is required and must not be empty.' }, null, 2) }], isError: true };
  if (!locationAnchor) return { content: [{ type: 'text', text: JSON.stringify({ error: 'location_anchor is required.' }, null, 2) }], isError: true };
  if (!['insert_after', 'prepend_list'].includes(locationType)) return { content: [{ type: 'text', text: JSON.stringify({ error: `Invalid location_type "${locationType}". Must be "insert_after" or "prepend_list".` }, null, 2) }], isError: true };

  const newBlock       = formatAdditionBlock(sessionId, content, locationType, locationAnchor, changeSummary);
  const existingContent = existsSync(additionsPath) ? readFileSync(additionsPath, 'utf8') : '';
  const additionsBefore = fileDigest(additionsPath);
  writeFileSync(additionsPath, existingContent + newBlock, 'utf8');
  // v13.39.0 (H-3): the staged-additions file is a skill file; its mutation is ledgered.
  appendLedgerEntry({
    file: additionsPath, kind: 'skill_file', action: 'append', actor: actorFrom(context),
    reason: changeSummary, tool: 'skill_write_addition', before: additionsBefore,
    after: contentDigest(existingContent + newBlock), extra: { session_id: sessionId },
  });

  const meta      = readAdditionsMeta(additionsMetaPath);
  const newCount  = (meta.count || 0) + 1;
  const additionTs = new Date().toISOString();
  writeAdditionsMeta(additionsMetaPath, { count: newCount, last_updated: additionTs, last_session_id: sessionId });

  log('info', `skill_write_addition: staged block for ${sessionId} (total pending: ${newCount})`);

  // Non-blocking WordPress additions sync — mirrors the Railway pending queue to WP
  // so the WP admin pending queue view stays current after every staged addition.
  const { wpSkillUrl, wpSkillKey } = paths;
  if (wpSkillUrl && wpSkillKey) {
    const fullAdditionsContent = readFileSync(additionsPath, 'utf8');
    pushToWordPress(
      'additions',
      fullAdditionsContent,
      {
        version_id:      `additions-${newCount}`,
        line_count:      countLines(fullAdditionsContent),
        change_summary:  `Addition from ${sessionId}: ${changeSummary}`,
        timestamp:       additionTs,
      },
      wpSkillUrl,
      wpSkillKey
    ).catch(err => log('warn', `skill_write_addition WP sync failed: ${err.message}`));
  }

  return {
    content: [{ type: 'text', text: JSON.stringify({
      success:         true,
      session_id:      sessionId,
      location_type:   locationType,
      location_anchor: locationAnchor.slice(0, 60),
      additions_total: newCount,
      note:            'Addition staged in SKILL_ADDITIONS.md. Merged into canonical at OSC pre-step or on skill_merge_additions call.',
    }, null, 2) }],
  };
}

export async function handleSkillMergeAdditions(args, context = null) {
  const paths              = getSkillPaths();
  const { filePath, versionDir, additionsPath, additionsMetaPath } = paths;
  const changeSummary      = (args.change_summary || 'OSC pre-step: merge pending additions into canonical').slice(0, 200);

  ensureDirs(filePath, versionDir);

  if (!existsSync(additionsPath)) return { content: [{ type: 'text', text: JSON.stringify({ success: true, blocks_applied: 0, note: 'SKILL_ADDITIONS.md not found. Nothing to merge.' }, null, 2) }] };

  const additionsContent = readFileSync(additionsPath, 'utf8');
  const blocks           = parseAdditionBlocks(additionsContent);

  if (blocks.length === 0) return { content: [{ type: 'text', text: JSON.stringify({ success: true, blocks_applied: 0, note: 'SKILL_ADDITIONS.md exists but contains no parseable blocks.' }, null, 2) }] };

  if (!existsSync(filePath)) return { content: [{ type: 'text', text: JSON.stringify({ error: 'SKILL.md not found. Cannot merge additions into non-existent canonical.' }, null, 2) }], isError: true };

  let mergedContent = readFileSync(filePath, 'utf8');
  const warnings    = [];
  let appliedCount  = 0;

  for (const block of blocks) {
    const result  = applyAdditionBlock(mergedContent, block);
    mergedContent = result.content;
    if (result.placed) {
      appliedCount++;
      log('info', `skill_merge_additions: placed block from ${block.sessionId}`);
    } else {
      warnings.push(`[${block.sessionId}] ${result.warning}`);
    }
  }

  const mergeChangeSummary = `${changeSummary} (${appliedCount}/${blocks.length} additions applied)`;
  const canonicalResult    = await canonicalWrite(mergedContent, mergeChangeSummary, paths, { action: 'merge', tool: 'skill_merge_additions', actor: actorFrom(context) });

  // Clear SKILL_ADDITIONS.md and reset metadata
  const clearedBefore = fileDigest(additionsPath);
  writeFileSync(additionsPath, '', 'utf8');
  appendLedgerEntry({
    file: additionsPath, kind: 'skill_file', action: 'merge', actor: actorFrom(context),
    reason: `${mergeChangeSummary}: staged additions cleared after merge`, tool: 'skill_merge_additions',
    before: clearedBefore, after: contentDigest(''),
  });
  writeAdditionsMeta(additionsMetaPath, { count: 0, last_updated: new Date().toISOString(), last_session_id: null });

  log('info', `skill_merge_additions complete: ${appliedCount}/${blocks.length} blocks, canonical now ${canonicalResult.version_id}`);

  return {
    content: [{ type: 'text', text: JSON.stringify({
      success:               true,
      blocks_found:          blocks.length,
      blocks_applied:        appliedCount,
      blocks_with_warnings:  warnings.length,
      placement_warnings:    warnings,
      canonical:             canonicalResult,
      additions_cleared:     true,
    }, null, 2) }],
  };
}

export async function handleSkillHistory(args) {
  const paths   = getSkillPaths();
  const { versionDir, filePath, metaPath, historyPath } = paths;
  const limit   = Math.min(50, Math.max(1, parseInt(args.limit || '10', 10)));

  ensureDirs(filePath, versionDir);

  const historyObj  = readHistory(historyPath);
  const allVersions = historyObj.versions || [];
  const currentMeta = readMeta(metaPath);
  const currentVersion = (currentMeta.version_id && currentMeta.version_id !== 'v000')
    ? { version_id: currentMeta.version_id, timestamp: currentMeta.timestamp, line_count: currentMeta.line_count, change_summary: currentMeta.change_summary, is_current: true }
    : null;

  return { content: [{ type: 'text', text: JSON.stringify({ current_version: currentVersion, versions: allVersions.slice(0, limit), total_versions: allVersions.length, limit_applied: limit }, null, 2) }] };
}

export async function handleSkillRollback(args, context = null) {
  const paths         = getSkillPaths();
  const { filePath, versionDir } = paths;
  const versionId     = (args.version_id || '').trim();
  const changeSummary = (args.change_summary || `Rollback to ${versionId}`).slice(0, 170);

  if (!versionId) return { content: [{ type: 'text', text: JSON.stringify({ error: 'version_id is required.' }, null, 2) }], isError: true };

  ensureDirs(filePath, versionDir);

  let targetFile = null;
  if (existsSync(versionDir)) {
    for (const f of readdirSync(versionDir)) {
      const m = f.match(/_v(\d{3})\.md$/);
      if (m && `v${m[1]}` === versionId) { targetFile = f; break; }
    }
  }

  if (!targetFile) return { content: [{ type: 'text', text: JSON.stringify({ error: `Version ${versionId} not found in archive.` }, null, 2) }], isError: true };

  const restoredContent = readFileSync(`${versionDir}${targetFile}`, 'utf8');
  const result = await canonicalWrite(restoredContent, `Rollback to ${versionId}: ${changeSummary}`, paths, { action: 'rollback', tool: 'skill_rollback', actor: actorFrom(context) });
  return { content: [{ type: 'text', text: JSON.stringify({ ...result, rolled_back_from: versionId, source_file: targetFile }, null, 2) }] };
}

// ---------------------------------------------------------------------------
// WordPress restore handler (called by POST /restore-skill in server-http.js)
// Accepts a parsed request body from the WordPress admin "Push to Railway" action,
// runs the full canonicalWrite sequence (archive, version increment, meta update,
// history update, non-blocking WP backup echo), and returns a plain result object.
// ---------------------------------------------------------------------------

export async function handleSkillRestoreFromWp(body) {
  const paths         = getSkillPaths();
  const { filePath, versionDir } = paths;
  const content       = typeof body.content        === 'string' ? body.content        : '';
  const changeSummary = typeof body.change_summary === 'string'
    ? body.change_summary.slice(0, 200)
    : 'WordPress admin restore push';

  if (!content.trim()) {
    return { success: false, error: 'content is required and must not be empty.' };
  }

  ensureDirs(filePath, versionDir);

  try {
    const result = await canonicalWrite(content, changeSummary, paths, { action: 'restore', tool: 'restore-skill', actor: `wordpress-restore:${String(body.source || 'wordpress-push').slice(0, 60)}` });
    log('info', `restore-skill: wrote ${result.version_id} (${result.line_count} lines) from WordPress push`);
    return { success: true, ...result };
  } catch (err) {
    log('error', `restore-skill canonicalWrite failed: ${err.message}`);
    return { success: false, error: err.message };
  }
}

// ---------------------------------------------------------------------------
// skill_audit tool definition and handler (v11.1.0)
// ---------------------------------------------------------------------------

export const skillAuditToolDefinition = {
  name: 'skill_audit',
  description:
    'Audit all Ava skill files on the Railway persistent volume. ' +
    'Identifies whether modular or canonical skill mode is active, and returns ' +
    'file names, line counts, and last-modified dates for all relevant skill files. ' +
    'Canonical mode returns: SKILL.md. ' +
    'Modular mode returns: CORE.md, MANIFEST.json, DISPATCH_RULES.json, ' +
    'v13.69.0: PERSONALITY.md is retired (personality_source gateway_postgres); a copy found on the volume ' +
    'is listed and reported as stale_personality_file, never as a missing file. ' +
    'and every specialist module file in the modules/ directory. ' +
    'Use to verify the health and completeness of skill files after any deployment, push, ' +
    'or Railway redeploy. Safe read-only operation; no files are modified. ' +
    'v13.38.0: in modular mode it also returns modules_by_id, one entry per module id with the file the ' +
    'compile loads for it (resolved_path), how that was decided (resolved_by: manifest, manifest_append, ' +
    'manifest_fragment, or directory_walk for a file no manifest registers) and, where more than one ' +
    'file or registration matches, every candidate with its hash; counts that separate path entries, ' +
    'distinct files and distinct module ids; the two orphan lists (manifest entries with no file, files ' +
    'with no manifest entry); and a floor that reports unverified, never clean, when no module was read. ' +
    'The flat files list is unchanged. For the cross-module checks use skill_consistency_audit. ' +
    'v13.39.0: registered_in lists DECLARED registrations as { source, id, path, declared_path }; a registration ' +
    'with no path appears under pathless_registrations with path null, never under an inferred path. A file no ' +
    'manifest registers, found once by directory walk, carries resolved_path with resolved_by directory_walk. ' +
    'ids_by_file maps each file to the ids that claim it (multi_id_files: files claimed by more than one id), and ' +
    'registration.manifest_entries_without_file_by_source groups the entries with no file by source fragment, ' +
    'with the orphan ids that have no file anywhere.',
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
  },
};

export async function handleSkillAudit(_args) {
  const skillPath    = process.env.SKILL_FILE_PATH || '/data/skill/SKILL.md';
  const baseDir      = skillPath.replace(/SKILL\.md$/, '');
  // v12.2.x: Tenant-aware avaDir -- mirrors getModularPaths() in skill-modular.js.
  // With TS_CLIENT_MODE=tenant, skill-modular writes core files to /data/clients/{id}/
  // not /data/skill/ava/. The old hardcoded baseDir+'ava/' caused skill_audit to always
  // report missing files on tenant connectors even after a successful push.
  const clientMode  = (process.env.TS_CLIENT_MODE || 'owner').toLowerCase();
  const tenantId    = process.env.TS_TENANT_ID || '';
  const ownerAvaDir = baseDir + 'ava/';
  const avaDir      = (clientMode === 'tenant' && tenantId)
    ? `/data/clients/${tenantId}/`
    : ownerAvaDir;

  // ---------------------------------------------------------------------------
  // Determine effective mode by reading the mode file first (mirrors
  // isModularEnabled() in server-http.js). The mode file at baseDir/.modular_mode
  // takes precedence over the SKILL_MODULAR_ENABLED env var when present.
  // This is the same logic the ListTools handler uses to decide whether to
  // include skill_compile in the tool list.
  // ---------------------------------------------------------------------------
  const modeFilePath  = baseDir + '.modular_mode';
  const envVarValue   = process.env.SKILL_MODULAR_ENABLED || 'not set';
  let modeSource      = 'env_var';
  let modeFileValue   = null;
  let modularEnabled  = false;

  if (existsSync(modeFilePath)) {
    try {
      modeFileValue  = readFileSync(modeFilePath, 'utf8').trim();
      modularEnabled = modeFileValue === 'true';
      modeSource     = 'mode_file';
    } catch (err) {
      log('warn', `skill_audit: could not read mode file ${modeFilePath}: ${err.message}`);
      // Fall through to env var
    }
  }

  if (modeSource === 'env_var') {
    modularEnabled = envVarValue === 'true';
  }

  // Build a file-info record for a single path.
  function fileInfo(fullPath, label) {
    const relPath = fullPath.startsWith(baseDir)
      ? fullPath.slice(baseDir.length)
      : fullPath;

    if (!existsSync(fullPath)) {
      return { label, file: relPath, exists: false, lines: null, last_modified: null, size_bytes: null };
    }

    try {
      const stat    = statSync(fullPath);
      const content = readFileSync(fullPath, 'utf8');
      const lines   = content.split('\n').length;
      return {
        label,
        file:          relPath,
        exists:        true,
        lines,
        last_modified: stat.mtime.toISOString(),
        size_bytes:    stat.size,
      };
    } catch (err) {
      log('warn', `skill_audit: could not stat/read ${fullPath}: ${err.message}`);
      return {
        label,
        file:    relPath,
        exists:  true,
        error:   err.message,
        lines:   null,
        last_modified: null,
        size_bytes:    null,
      };
    }
  }

  // v13.69.0 (WORK-ORDER-2026-12-15-01 R5): the profile is the gateway's
  // per-user Postgres row in both modes, so personality_source always says
  // so. The connector holds no Postgres connection and states the source, not
  // the row's revision. An absent file is the expected state and adds nothing
  // to files (so it is never counted missing); a present file is listed, so
  // its size and date are visible, and reported as stale.
  function reportPersonalityFile(res, dir) {
    res.personality_source = 'gateway_postgres';
    const path = dir + 'PERSONALITY.md';
    if (!existsSync(path)) return;
    const info = fileInfo(path, 'PERSONALITY.md');
    res.files.push(info);
    res.stale_personality_file = {
      file: info.file,
      size_bytes: info.size_bytes,
      last_modified: info.last_modified,
      stale: true,
      note: 'PERSONALITY.md is on the volume but nothing reads or writes it since v13.69.0; the profile is the gateway\'s per-user Postgres row. Remove it on the volume (operator-side) once the row has been read back.',
    };
  }

  const result = {
    mode:            modularEnabled ? 'modular' : 'canonical',
    mode_source:     modeSource,
    env_var:         envVarValue,
    mode_file_path:  modeFilePath,
    skill_path_base: baseDir,
    ava_dir:         avaDir,
    tenant_mode:     clientMode === 'tenant' && Boolean(tenantId),
    tenant_id:       tenantId || null,
    files:           [],
    summary:         {},
  };

  // Include mode_file_value in output only when the file is present
  if (modeFileValue !== null) result.mode_file_value = modeFileValue;

  if (modularEnabled) {
    // -------------------------------------------------------------------
    // Modular mode: audit CORE, PERSONALITY, MANIFEST, DISPATCH_RULES,
    // and every file in the modules/ directory (recursive).
    // -------------------------------------------------------------------
    result.files.push(fileInfo(avaDir + 'CORE.md',              'CORE.md'));
    result.files.push(fileInfo(avaDir + 'MANIFEST.json',        'MANIFEST.json'));
    result.files.push(fileInfo(avaDir + 'DISPATCH_RULES.json',  'DISPATCH_RULES.json'));

    // v13.23.3. PERSONALITY.md is reported ONLY IF PRESENT.
    //
    // It used to be pushed unconditionally, so once personality moved to
    // Postgres the audit reported a permanently missing file on every run --
    // a standing fault for something that is working as designed. An audit
    // that always shows one red line trains its reader to skip the list, which
    // costs more than the check was ever worth.
    //
    // Conditional rather than deleted, because a deployment that predates the
    // migration still has the file on its volume and should still see it
    // audited. Absent means "not used here"; present means "still on disk, and
    // here is its state". Neither is a fault.
    //
    // Not derived from MANIFEST either: personality is not a manifest module,
    // so a manifest-driven list would drop it even where the file is live.
    //
    // v13.69.0 (WORK-ORDER-2026-12-15-01 R5, Brian's ruling "Absent fine,
    // present stale"): nothing reads the file any more, so its absence is the
    // expected state and its presence is the finding.
    reportPersonalityFile(result, avaDir);

    // Walk the modules/ directory
    const modulesDir = avaDir + 'modules/';
    if (existsSync(modulesDir)) {
      let moduleEntries;
      try {
        // Node >= 18.17 supports { recursive: true }
        moduleEntries = readdirSync(modulesDir, { recursive: true, withFileTypes: true });
      } catch {
        // Fallback: flat read (non-recursive)
        moduleEntries = readdirSync(modulesDir).map(name => ({ name, isDirectory: () => false }));
      }

      const moduleFiles = moduleEntries
        .filter(entry => !entry.isDirectory())
        .map(entry => {
          const entryPath = entry.path ? `${entry.path}/${entry.name}` : `${modulesDir}${entry.name}`;
          const relLabel  = entryPath.startsWith(modulesDir)
            ? 'modules/' + entryPath.slice(modulesDir.length)
            : entry.name;
          return { fullPath: entryPath, label: relLabel };
        })
        .sort((a, b) => a.label.localeCompare(b.label));

      for (const { fullPath, label } of moduleFiles) {
        result.files.push(fileInfo(fullPath, label));
      }
    } else {
      result.modules_dir_note = `modules/ directory not found at ${modulesDir}. Run Push All Module Files from WordPress to populate.`;
    }
  } else {
    // -------------------------------------------------------------------
    // Canonical mode: SKILL.md, PERSONALITY.md
    // BOOKS_READ.md is not listed from v13.28.0: the reading record is in
    // Postgres and the file is no longer authoritative (s6.4).
    // PROFILES.md is not listed from v13.59.0, for the same reason: the
    // profile is the gateway's Postgres row, and the file is an export that
    // nothing reads (WORK-ORDER-2026-12-13-03 Part E, R22).
    // -------------------------------------------------------------------
    // v13.69.0 (WORK-ORDER-2026-12-15-01 R5): PERSONALITY.md was listed
    // unconditionally here, so an absent file counted as missing. It is
    // reported as in modular mode: absent is expected, present is stale.
    result.files.push(fileInfo(skillPath,       'SKILL.md'));
    reportPersonalityFile(result, avaDir);
  }

  // Build summary
  const existing = result.files.filter(f => f.exists);
  const missing  = result.files.filter(f => !f.exists);

  // -------------------------------------------------------------------------
  // v13.38.0 (WO-2026-11-20-03): the grouped answer.
  //
  // The flat list above labels each PATH, so one file reached at three labels
  // appeared three times and the total could not be interpreted: 273 was at
  // once a count of path entries, of files and of modules, and right as none
  // of them. The flat list stays for compatibility; what follows is grouped by
  // module id through resolveModulePath, the resolver skill_compile uses.
  // -------------------------------------------------------------------------
  let grouped = null;
  if (modularEnabled) {
    try {
      grouped = groupedModuleAudit(getModularPaths(), existing);
      Object.assign(result, grouped.result);
    } catch (err) {
      log('error', `skill_audit: grouped module audit failed: ${err.message}`);
      result.modules_by_id_error = err.message;
      result.floor = { status: 'unverified', reason: `the grouped audit failed: ${err.message}` };
    }
  }

  result.summary = {
    mode:           result.mode,
    mode_source:    modeSource,
    files_found:    existing.length,
    files_missing:  missing.length,
    missing_files:  missing.map(f => f.file),
    total_lines:    existing.reduce((sum, f) => sum + (f.lines || 0), 0),
    // v13.69.0 (WORK-ORDER-2026-12-15-01 R5): 'absent' is the expected state.
    personality_file: result.stale_personality_file ? 'stale' : 'absent',
  };
  // R5. files_found keeps its meaning (present PATH ENTRIES in the flat list)
  // for any reader of the old shape; the breakdown says what it counts and what
  // it does not.
  result.summary.files_found_counts = 'path entries in the flat list';
  if (grouped) result.summary.counts = grouped.result.counts;

  // ---------------------------------------------------------------------------
  // Modular readiness check: if mode file says modular but core modular files
  // are missing, skill_compile will fail even though it appears in the tool list.
  // Surface this clearly so the problem is immediately actionable.
  // ---------------------------------------------------------------------------
  if (modularEnabled) {
    const coreExists     = existsSync(avaDir + 'CORE.md');
    const manifestExists = existsSync(avaDir + 'MANIFEST.json');
    const isTenant       = clientMode === 'tenant' && Boolean(tenantId);
    if (!coreExists || !manifestExists) {
      result.summary.modular_readiness = 'NOT READY';
      result.summary.modular_readiness_note = isTenant
        ? `Modular mode is enabled but required files are missing from the tenant directory ${avaDir}. ` +
          `skill_compile will appear in the tool list but will fail when called. ` +
          `Push All Module Files from the WordPress Gateway (Disaster Recovery > Push to Tenant) to populate ` +
          `${avaDir} with CORE.md, MANIFEST.json, and all specialist modules. ` +
          `Do NOT use the Ava Skill plugin Push All — that pushes to the owner connector, not this tenant connector.`
        : `Modular mode is enabled (mode file = true) but required files are missing from Railway. ` +
          `skill_compile will appear in the tool list but will fail when called. ` +
          `Run Push All Module Files from WordPress (Ava Skill > Modules tab) to populate ` +
          `${avaDir} with CORE.md, MANIFEST.json, and all specialist modules before starting a modular session.`;
    } else {
      result.summary.modular_readiness = 'READY';
      result.summary.modular_readiness_note =
        `CORE.md and MANIFEST.json present at ${avaDir}. skill_compile should load successfully.`;
    }
  }

  log('info', `skill_audit: mode=${result.mode} (${modeSource}), env_var=${envVarValue}, files_found=${existing.length}, missing=${missing.length}`
    + (grouped ? `, module_ids=${grouped.result.counts.distinct_module_ids}, ambiguous=${grouped.result.counts.ambiguous_ids}` : ''));

  return {
    content: [{
      type: 'text',
      text: JSON.stringify(result, null, 2),
    }],
  };
}

/**
 * The grouped half of skill_audit (v13.38.0, WO-2026-11-20-03 R4, R5, D6, D10).
 *
 * @param {object} paths     getModularPaths().
 * @param {object[]} flatPresent  The flat list's present entries, for the path-entry count.
 * @returns {{ result: object }}
 */
export function groupedModuleAudit(paths, flatPresent = []) {
  const snapshot = buildModuleSnapshot(paths);
  const { scan, registrations } = snapshot;
  const resolutions = moduleIdsIn(snapshot).map((id) => resolveModulePath(id, { snapshot }));
  const mdFiles = scan.files.filter((f) => f.kind === 'module');

  // R4: one entry per id. Unambiguous ids are compact; an ambiguous one carries
  // every candidate with its hash, which is the evidence a decision needs.
  const modulesById = resolutions.map((r) => {
    const base = {
      id: r.id,
      resolved_path: r.resolved_path,
      resolved_by: r.resolved_by,
      resolved_from: r.resolved_from,
      path_source: r.path_source,
      candidate_count: r.candidate_count,
      ambiguous: r.ambiguous,
    };
    if (r.loaders.disagree) base.loaders = r.loaders;
    // v13.39.0 R12: a registration that declares no path, stated as such.
    if (r.pathless_registrations && r.pathless_registrations.length) base.pathless_registrations = r.pathless_registrations;
    // A directory-walk resolution (R13) keeps its candidates: the evidence is weaker and should be visible.
    if (r.ambiguous || !r.resolved_path || r.resolved_by === 'directory_walk') {
      base.candidates = r.candidates.map((c) => ({ path: c.path, exists: c.exists, sha256: c.sha256, size_bytes: c.size_bytes,
        lines: c.lines, registered_in: c.registered_in, is_resolved: c.is_resolved }));
    }
    return base;
  });
  const resolutionById = new Map(resolutions.map((r) => [r.id, r]));

  // D6: both orphan directions. A registration whose path is not a file, and a
  // module file no registration names.
  const registeredPaths = new Set();
  const entriesWithoutFile = [];
  for (const r of registrations) {
    // A path-less entry is resolved the way the merge resolves it: inferred
    // from modules/{category}/{id}.md or modules/{id}.md when that file exists.
    const p = r.path || inferModulePath(paths.avaDir, r.entry) || null;
    if (p) registeredPaths.add(p);
    const exists = p ? existsSync(paths.avaDir + p) : false;
    if (!exists) {
      entriesWithoutFile.push({ id: r.id, path: p, source: r.source,
        reason: p ? 'the registered path is not a file' : 'the entry declares no path and none can be inferred' });
    }
  }
  const filesWithoutEntry = mdFiles.filter((f) => !registeredPaths.has(f.path))
    .map((f) => ({ path: f.path, id: f.id, id_registered: resolutions.some((r) => r.id === f.id && r.registered) }));

  // v13.39.0 (WO-2026-11-21-01 section 10, G2): the entries without a file,
  // grouped by the source that holds them, so one path-less index fragment is
  // one line with a count rather than one row per id. For each source: how
  // many declare no path, how many name a path that is not a file, how many of
  // those ids still resolve to a file through another registration or file,
  // and the ids with no file anywhere (the genuine orphans).
  const bySource = new Map();
  for (const e of entriesWithoutFile) {
    if (!bySource.has(e.source)) bySource.set(e.source, []);
    bySource.get(e.source).push(e);
  }
  const entriesWithoutFileBySource = [...bySource.entries()].map(([source, list]) => {
    const ids = [...new Set(list.map((e) => e.id))].sort();
    const resolvesElsewhere = ids.filter((id) => { const r = resolutionById.get(id); return Boolean(r && r.resolved_path); });
    const orphans = ids.filter((id) => { const r = resolutionById.get(id); return !r || r.existing_file_count === 0; });
    return {
      source,
      count: list.length,
      declares_no_path: list.filter((e) => !e.path).length,
      registered_path_missing: list.filter((e) => e.path).length,
      ids_resolving_elsewhere: resolvesElsewhere.length,
      orphan_ids: orphans,
      ids,
    };
  }).sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));

  // R14: the inverse index, file to the ids that claim it.
  const inverse = idsByFile(resolutions);

  const distinctContents = new Set(scan.files.map((f) => f.sha256));
  const registeredIds = new Set(resolutions.filter((r) => r.registered).map((r) => r.id));
  const counts = {
    path_entries: flatPresent.length,
    module_files: scan.files.length,
    module_markdown_files: mdFiles.length,
    distinct_files: distinctContents.size,
    distinct_module_ids: new Set(mdFiles.map((f) => f.id)).size,
    registered_ids: registeredIds.size,
    ambiguous_ids: resolutions.filter((r) => r.ambiguous).length,
    ids_with_more_than_one_file: resolutions.filter((r) => r.existing_file_count > 1).length,
    unresolved_registered_ids: resolutions.filter((r) => r.registered && !r.loadable).length,
    manifest_entries_without_file: entriesWithoutFile.length,
    files_without_manifest_entry: filesWithoutEntry.length,
    multi_id_files: inverse.multi_id_files.length,
    meaning: {
      path_entries: 'present entries in the flat files list (CORE, MANIFEST, DISPATCH_RULES and every path under modules/); the number summary.files_found has always reported',
      distinct_files: 'distinct contents (by sha256) among the files under modules/; a file reached at three paths counts once',
      distinct_module_ids: 'distinct module ids declared by the .md files under modules/ (frontmatter id, else the file name)',
      registered_ids: 'distinct module ids the merged manifest registers',
    },
  };

  // D10: floor before scan. An audit over nothing must not read as clean.
  const floor = {
    modules_read: mdFiles.length,
    files_scanned: scan.files.length,
    registered_ids: registeredIds.size,
    unregistered_files: filesWithoutEntry.length,
    scan_truncated: scan.truncated,
    unreadable: scan.unreadable,
    status: mdFiles.length === 0 || scan.truncated ? 'unverified' : 'verified',
    ...(mdFiles.length === 0 ? { reason: 'no module file was read; an audit of an empty set proves nothing' } : {}),
    ...(scan.truncated ? { reason: 'the scan stopped at MODULE_INDEX_MAX_FILES; the grouped view is partial' } : {}),
  };

  return {
    result: {
      modules_by_id: modulesById,
      ids_by_file: inverse.ids_by_file,
      multi_id_files: inverse.multi_id_files,
      counts,
      registration: {
        manifest_entries_without_file_by_source: entriesWithoutFileBySource,
        manifest_entries_without_file: entriesWithoutFile,
        files_without_manifest_entry: filesWithoutEntry,
        fragments_skipped: registrations.fragmentsSkipped || [],
      },
      floor,
    },
  };
}
