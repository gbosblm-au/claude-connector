// src/tools/skill-content.js  v2.1.0
// Content management tools for the Ava modular skill system.
//
// Ten tools across four content sections:
//   module_write      - Write or overwrite a module file by its relative path within modules/.
//                       Does NOT update MANIFEST.json (caller handles that separately).
//   archive_list      - List all files in /data/skill/ava/archive/  (flat directory)
//   archive_read      - Read a single archive file.
//   archive_write     - Write/update an archive file and push a backup to WordPress.
//   reference_list    - List all files in /data/skill/ava/references/ (recursive, subdirs supported)
//   reference_read    - Read a single reference file. Path may include subdir: "erp/config.md"
//   reference_write   - Write/update a reference file. Creates subdirs as needed.
//   script_list       - List all files in /data/skill/ava/scripts/ (recursive, subdirs supported)
//   script_read       - Read a single script file. Path may include subdir: "music-analysis/extract_audio.py"
//   script_write      - Write/update a script file. Creates subdirs as needed.
//
// Path support:
//   archive    - flat filenames only (filename.ext)
//   references - up to 3 levels deep (subdir/subdir2/filename.ext)
//   scripts    - up to 3 levels deep (subdir/subdir2/filename.ext)
//
// Railway volume layout:
//   /data/skill/ava/archive/
//   /data/skill/ava/references/
//   /data/skill/ava/references/erp/
//   /data/skill/ava/references/erp/platform-specific/
//   /data/skill/ava/references/music-analysis/
//   /data/skill/ava/references/recipe-scout/
//   /data/skill/ava/references/toolkit/
//   /data/skill/ava/scripts/
//   /data/skill/ava/scripts/music-analysis/
//   /data/skill/ava/scripts/recipe-scout/

import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readdirSync,
  statSync,
  // v13.27.0: the module index walk needs lstat, not stat. statSync follows a
  // symbolic link, so a symlinked directory inside modules/ would be descended
  // into, defeating the containment property resolveContained enforces on the
  // read path and risking a cycle. lstatSync reports the link itself.
  lstatSync,
} from 'node:fs';
// v12.28.0: `resolve` and `sep` were imported for the inline FIX 8 traversal
// guard. That guard now delegates to resolveContained, so both are orphaned
// and are removed rather than left as dead imports.
import { join, basename, dirname } from 'node:path';
// v13.27.0 (SPEC-SOCIAL-003 §3, §14). module_resolve reports a content hash per
// entry so a caller can tell a shadow copy from the intended file by something
// stronger than a byte count, and so the gateway can stamp a bundle version
// derived from what it actually read rather than from what it asked for.
import { createHash } from 'node:crypto';
// v12.28.0 (TNX-C-005): shared boundary-correct containment helper. See
// src/utils/pathContainment.js for why String.prototype.startsWith is not a
// directory boundary test and why symlink refusal is a separate, necessary
// control on top of any lexical check.
import { resolveContained } from '../utils/pathContainment.js';
// SPEC-TNX-150BLOCK: hard block on oversized interactive writes.
import { checkChunkLimit } from '../utils/chunkGuard.js';
import { log } from '../utils/logger.js';
// WO-2026-11-21-02 phase P: the registration comes from the frontmatter or manifest_entry only.
import { deriveRegistration, loadMergedManifest } from './manifest-fragments.js';
// TENAX-2026-10-15-01 H-2 (store write discipline), H-3 (module ledger) and the
// module intake. Restored: these imports were dropped when the WO-2026-11-21-01
// patch was merged into this branch, while the code that calls them was kept.
import { guardStoreWrite, beginBulkRewrite } from '../utils/storeWriteDiscipline.js';
import { appendLedgerEntry, fileDigest, contentDigest, actorFrom } from '../utils/moduleLedger.js';
import { runIntake, readIntakeRecord, writeIntakeRecord, registerModuleWithIntake } from './module-intake.js';
// v13.39.0 (WO-2026-11-21-01 R1-R5): module_write asks the shared resolver,
// the one skill_compile uses, before it opens any file.
// WO-2026-11-21-02 phase Q: and plans the registration over the same snapshot.
import { moduleWriteGuard, registrationPlan, modularPathsForAvaDir, REFUSAL as MODULE_REFUSAL } from './module-files.js';

// ---------------------------------------------------------------------------
// Typed validation error
//
// FIX 2: Validation failures (missing/wrong argument key, bad extension, path
// traversal) are client-class errors, not server faults. Throwing a plain
// Error caused them to escape uncaught to the dispatcher and surface as HTTP
// 500. This typed error lets each handler recognise a validation failure and
// convert it into a clean 400-shaped { error, code } result, while genuine
// internal failures still propagate and surface as 500.
// ---------------------------------------------------------------------------
class ToolValidationError extends Error {
  constructor(message, code = 'validation_error') {
    super(message);
    this.name = 'ToolValidationError';
    this.code = code;
    this.status = 400;
  }
}

// FIX 1: Argument-key aliasing.
//
// The gateway /tools manifest historically advertised `path` for the write
// tools before a rename to `filename`, so different call paths send `path`,
// `filename`, or (for module_write) `file` for the same logical argument. A
// single-key destructure receives `undefined` when the caller uses the other
// key, the validator then throws "filename is required" / "path is required",
// and the request fails. Resolving the first present string-valued key makes
// the handlers accept whichever key the caller sends.
function firstStringKey(args, ...keys) {
  if (!args || typeof args !== 'object') return undefined;
  for (const k of keys) {
    const v = args[k];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return undefined;
}

// FIX 3: Content guard.
//
// The write handlers validated the path but never the body. Passing
// `undefined` (another key-drift symptom, or an omitted argument) to
// writeFileSync writes the literal string "undefined" as the entire file
// content, silent data corruption that is worse than an error. This guard
// rejects a missing, null, non-string, or empty body before any write. An
// empty string is rejected to preserve module_write's original `!content`
// behaviour and to keep the error message truthful.
function requireContent(content) {
  // v13.23.0. An upper bound, because there was none.
  //
  // A skill module is prose a person will read. The largest legitimate one on
  // this volume is a few tens of kilobytes; anything approaching a megabyte is
  // a mistake, a runaway generation, or a payload chosen to hurt. The write
  // itself would survive it -- what does not is everything downstream that
  // re-serialises the string: the manifest entry derivation, the fragment
  // merge, and the WordPress backup body.
  //
  // Refusing with a number the caller can act on is better than accepting a
  // payload whose processing cost nobody has measured. This is not the fix for
  // the OOM -- the allocation site is still unidentified -- but an unbounded
  // input on the path that crashed is not something to leave in place while
  // looking for it.
  const MAX_MODULE_CHARS = parseInt(process.env.MODULE_WRITE_MAX_CHARS || '524288', 10);
  if (typeof content === 'string' && content.length > MAX_MODULE_CHARS) {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          ok: false,
          error: 'module_too_large',
          chars: content.length,
          limit: MAX_MODULE_CHARS,
          message: `This module is ${content.length} characters; the limit is `
            + `${MAX_MODULE_CHARS}. A skill module is prose meant to be read -- `
            + 'if this is generated content, write it to references/ or '
            + 'archive/ instead, which are not compiled into every session.',
        }, null, 2),
      }],
      isError: true,
    };
  }

  if (content === undefined || content === null || typeof content !== 'string' || content.length === 0) {
    throw new ToolValidationError('content is required and must be a non-empty string');
  }
  return content;
}

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

/**
 * Logger shim for the chunk guard.
 *
 * skill-content.js has no logger import of its own, and adding one would pull
 * app wiring into a module that is deliberately standalone. Rejections are
 * audit-relevant (spec 12), so they go to stderr with a stable prefix that is
 * greppable in aggregated logs.
 *
 * @param {string} level
 * @param {string} message
 * @returns {void}
 */
function chunkLog(level, message) {
  const line = `[${new Date().toISOString()}] [${String(level).toUpperCase()}] ${message}`;
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}

function getContentPaths() {
  const skillFilePath = process.env.SKILL_FILE_PATH || '/data/skill/SKILL.md';
  const baseDir       = skillFilePath.replace(/SKILL\.md$/, '');
  const avaDir        = baseDir + 'ava/';
  return {
    avaDir,
    archiveDir:    avaDir + 'archive/',
    referencesDir: avaDir + 'references/',
    scriptsDir:    avaDir + 'scripts/',
    modulesDir:    avaDir + 'modules/',
  };
}

function ensureContentDirs(paths) {
  for (const dir of [paths.avaDir, paths.archiveDir, paths.referencesDir, paths.scriptsDir]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }
}

// Validate a flat filename (archive only — no directory components).
function validateFilename(name) {
  if (!name || typeof name !== 'string') throw new ToolValidationError('filename is required');
  const clean = basename(name.trim());
  if (!clean) throw new ToolValidationError('filename resolves to empty after normalisation');
  if (clean.startsWith('.')) throw new ToolValidationError('hidden filenames not permitted');
  if (!/^[a-zA-Z0-9_\-\.]+$/.test(clean)) throw new ToolValidationError(`Invalid characters in filename "${clean}"`);
  if (clean.length > 120) throw new ToolValidationError('filename exceeds 120 characters');
  return clean;
}

// Validate a content path that may include subdirectories.
// Supports up to 3 levels: "filename.ext", "subdir/filename.ext",
// "subdir/subdir2/filename.ext", "subdir/subdir2/subdir3/filename.ext".
// No leading slash. No .. traversal. Alphanumeric + hyphens + underscores + dots only.
function validateContentPath(rawPath, allowedExtensions) {
  if (!rawPath || typeof rawPath !== 'string') throw new ToolValidationError('path is required');
  const clean = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean) throw new ToolValidationError('path is empty');
  if (clean.includes('..'))  throw new ToolValidationError('Path traversal (..) not permitted');
  if (clean.includes('//'))  throw new ToolValidationError('Double slashes not permitted');
  const parts = clean.split('/');
  if (parts.length > 4) throw new ToolValidationError(`Path is too deep (max 3 subdirectory levels): "${clean}"`);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) throw new ToolValidationError(`Empty path component in "${clean}"`);
    const validChars = i === parts.length - 1
      ? /^[a-zA-Z0-9_\-\.]+$/.test(part)  // filename: dots allowed
      : /^[a-zA-Z0-9_\-]+$/.test(part);    // directory: no dots
    if (!validChars) throw new ToolValidationError(`Invalid characters in path component "${part}" of "${clean}"`);
    if (part.length > 120) throw new ToolValidationError(`Path component "${part}" exceeds 120 characters`);
  }
  if (allowedExtensions && allowedExtensions.length > 0) {
    const ext = clean.split('.').pop().toLowerCase();
    if (!allowedExtensions.includes(ext)) {
      throw new ToolValidationError(`Extension ".${ext}" not permitted. Allowed: ${allowedExtensions.join(', ')}`);
    }
  }
  return clean;
}

// ---------------------------------------------------------------------------
// SPEC-FIX-MODULE-WRITE-001: module path normalisation.
//
// THE BUG
// -------
// module_write's base already resolves to /data/skill/ava/modules/, and then
// join()ed whatever the caller passed onto it. So the two spellings a caller
// might reasonably use resolved to DIFFERENT physical files:
//
//   'meta/x.md'          -> /data/skill/ava/modules/meta/x.md          (right)
//   'modules/meta/x.md'  -> /data/skill/ava/modules/modules/meta/x.md  (wrong)
//
// Both reported success. That is what makes it dangerous rather than merely
// wrong: nothing errored, a file was written, and the only signal was the
// resolved-path field in a response that said the write had worked.
//
// A SECOND CONSEQUENCE, not in the original spec but found while fixing it:
// the bad path also poisoned the MANIFEST ENTRY. deriveModuleEntry() takes
// category from the first path segment and sets path to `modules/${cleanPath}`
// (see manifest-fragments.js:511 and :552). With the 'modules/' prefix left on,
// the registration came out as category 'modules' and path
// 'modules/modules/meta/x.md' -- so the manifest pointed at the double-nested
// copy and filed the module under a category that does not exist. Normalising
// before deriveModuleEntry() is what repairs that, and is why the normalisation
// belongs here rather than only at the join.
//
// THE FIX
// -------
// Make the base and the caller agree on who owns the 'modules/' segment: the
// base does. Strip it from the input, then join the remainder.
//
// Repeated stripping, not a single pass. A single strip leaves
// 'modules/modules/meta/x.md' as 'modules/meta/x.md', which joins back to the
// double-nested path -- i.e. it would fail the exact acceptance criterion this
// fix exists to satisfy. The trade-off is that a module category literally
// named 'modules' becomes unaddressable. That is acceptable and deliberate: no
// such category exists (the shipped tree has self-model/, and MANIFEST_APPEND
// contains no 'modules' category), and a category by that name would be
// ambiguous with the base directory by construction.
// ---------------------------------------------------------------------------

/**
 * Normalise a caller-supplied module path to a base-relative one.
 *
 * Idempotent: normaliseModulePath(normaliseModulePath(p)) === normaliseModulePath(p).
 *
 * @param {string} rawPath Caller-supplied path, with or without a modules/ prefix.
 * @returns {string} The path relative to the modules/ base.
 */
export function normaliseModulePath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') {
    throw new ToolValidationError('file is required and must be a non-empty string');
  }

  let p = rawPath.trim().replace(/\\/g, '/');

  // Collapse duplicate separators BEFORE the prefix strip, so 'modules//meta/x.md'
  // -- one of the two stray copies the spec records on the volume -- normalises
  // like every other spelling instead of being rejected by validateContentPath's
  // double-slash rule. Collapsing empty segments cannot introduce traversal;
  // '..' is still rejected by the validator below.
  p = p.replace(/\/{2,}/g, '/');

  // Strip leading './' and '/' and 'modules/', in any order and any number of
  // repetitions, until the string is stable.
  for (;;) {
    const before = p;
    p = p.replace(/^\.\//, '').replace(/^\/+/, '').replace(/^modules\//i, '');
    if (p === before) break;
  }

  if (!p) throw new ToolValidationError(`file "${rawPath}" resolves to an empty module path`);
  return p;
}

// ---------------------------------------------------------------------------
// WordPress backup helper
// ---------------------------------------------------------------------------

// FIX 5: The WordPress backup is a best-effort side effect and must never
// determine whether a write succeeds. Previously this call was awaited with no
// timeout, so a slow or hanging WordPress endpoint blocked the whole tool call
// up to the gateway request timeout and could itself surface as a 500/408. The
// request is now bounded by WP_SKILL_TIMEOUT_MS (default 8000ms); on timeout it
// returns a failed-but-non-fatal result and the write still completes.
/**
 * This connector's version, from package.json.
 *
 * v13.23.1. The User-Agent below carried a hardcoded release far enough back
 * that WordPress's own logs of these backups have been attributing them to the
 * wrong build. Two stale version literals were found this release; both now
 * read the one source.
 *
 * @returns {string}
 */
function connectorVersion() {
  try {
    const pkg = new URL('../../package.json', import.meta.url);
    return JSON.parse(readFileSync(pkg, 'utf8')).version || 'unknown';
  } catch (err) {
    return 'unknown';
  }
}

function wpTimeoutMs() {
  const raw = Number(process.env.WP_SKILL_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 8000;
}

async function pushContentToWp(section, filePath, content, changeNote) {
  const wpSkillUrl = (process.env.WP_SKILL_URL || '').replace(/\/$/, '');
  const wpSkillKey = process.env.WP_SKILL_KEY || '';
  if (!wpSkillUrl || !wpSkillKey) return { skipped: true, reason: 'WP_SKILL_URL or WP_SKILL_KEY not configured' };
  const timeoutMs = wpTimeoutMs();
  try {
    const res = await fetch(`${wpSkillUrl}/${section}`, {
      method: 'POST',
      headers: {
        'Content-Type':    'application/json',
        'X-Ava-Skill-Key': wpSkillKey,
        'User-Agent':      `claude-connector/${connectorVersion()} (ava-skill-content-sync)`,
      },
      body: JSON.stringify({
        filename:    filePath,   // may include subdirectory path
        content,
        change_note: changeNote || '',
        timestamp:   new Date().toISOString(),
        line_count:  content.split('\n').length,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: t.slice(0, 200) };
    }
    return { ok: true };
  } catch (err) {
    if (err && err.name === 'TimeoutError') {
      return { ok: false, error: `WP backup timed out after ${timeoutMs}ms` };
    }
    return { ok: false, error: err.message };
  }
}

function formatWpResult(r) {
  if (r.skipped) return 'WP backup skipped: not configured';
  if (r.ok)      return 'WP backup ok';
  return `WP backup failed: ${r.error || String(r.status || 'unknown')}`;
}

// ---------------------------------------------------------------------------
// Generic list / read / write for a content directory
// Supports flat (archive) and recursive (references, scripts) layouts.
// ---------------------------------------------------------------------------

function listContentDirRecursive(baseDir, subPath) {
  const fullDir = subPath ? join(baseDir, subPath) : baseDir;
  if (!existsSync(fullDir)) return [];
  const results = [];
  for (const entry of readdirSync(fullDir)) {
    const entryPath = join(fullDir, entry);
    const relPath   = subPath ? `${subPath}/${entry}` : entry;
    try {
      const stats = statSync(entryPath);
      if (stats.isDirectory()) {
        results.push(...listContentDirRecursive(baseDir, relPath));
      } else {
        results.push({
          filename:     relPath,
          size_bytes:   stats.size,
          line_count:   readFileSync(entryPath, 'utf8').split('\n').length,
          last_modified: stats.mtime.toISOString(),
        });
      }
    } catch { /* skip unreadable entries */ }
  }
  return results.sort((a, b) => a.filename.localeCompare(b.filename));
}

function readContentFile(dirPath, filePath) {
  // FIX 8: Defensive traversal guard. Not every present or future call path is
  // guaranteed to run validateContentPath/validateFilename first, so re-verify
  // at the read boundary that the resolved target stays inside its section
  // directory before touching the filesystem.
  //
  // v12.28.0 (TNX-C-005): the original FIX 8 guard was
  //   resolvedFull !== resolvedBase && !resolvedFull.startsWith(resolvedBase + sep)
  // which IS boundary-correct -- the `+ sep` is what distinguishes it from the
  // defective bare-prefix idiom found elsewhere in this codebase, and it
  // correctly rejects the sibling-directory escape.
  //
  // It is replaced by the shared helper for two reasons. First, containment
  // logic in one audited place cannot drift between call sites, which is the
  // systemic problem the audit records in Section 5.1. Second, and materially,
  // resolve() is a purely lexical operation that never touches the filesystem,
  // so a symbolic link placed inside a section directory and pointing at, say,
  // /data or /app satisfied the old check and was then read. resolveContained
  // verifies physically with realpath and refuses symlinks.
  const fullPath = resolveContained(dirPath, filePath);
  if (!fullPath) {
    throw new ToolValidationError(`Path escapes content directory, or resolves through a symbolic link: ${filePath}`);
  }
  if (!existsSync(fullPath)) throw new Error(`File not found: ${filePath}`);
  return readFileSync(fullPath, 'utf8');
}

async function writeContentFile(dirPath, section, filePath, content, changeNote, opts = {}) {
  // v12.28.0 (TNX-C-005): the read path carried a traversal guard (FIX 8) but
  // the WRITE path carried none, which is the more consequential of the two.
  // Applying the same containment check here closes the asymmetry.
  //
  // resolveContained handles a target that does not exist yet -- the normal
  // case for a create -- by walking to the deepest existing ancestor and
  // verifying that IT is physically inside the base, so a symlinked
  // intermediate directory cannot be used to place a new file outside the
  // section directory.
  const fullPath = resolveContained(dirPath, filePath);
  if (!fullPath) {
    throw new ToolValidationError(`Path escapes content directory, or resolves through a symbolic link: ${filePath}`);
  }

  // v13.39.0 (H-2): the section IS the store family (archive, references,
  // scripts). Checked after containment, so a refused write is only ever a
  // well-formed one, and before any byte lands, so a refusal applies nothing.
  // A refusal is returned, not thrown: it is an answer the caller acts on.
  const guard = guardStoreWrite({
    family:  section,
    target:  filePath,
    content,
    tool:    opts.tool || `${section}_write`,
    actor:   opts.actor || 'tool-call',
    claimId: opts.claimId || null,
  });
  if (!guard.allowed) return guard.refusal;

  const fileDir  = dirname(fullPath);
  if (!existsSync(fileDir)) mkdirSync(fileDir, { recursive: true });
  const isNew = !existsSync(fullPath);
  // v13.70.0 (WORK-ORDER-2026-12-15-01 Amendment 2 MW2): the record a write is verified by after it lands, taken
  // before and after the bytes change: the file as it was (null when created) and the content written.
  const before = isNew ? { sha256: null, bytes: null } : fileDigest(fullPath);
  const after  = contentDigest(content);
  writeFileSync(fullPath, content, 'utf8');
  const wpResult  = await pushContentToWp(section, filePath, content, changeNote);
  const lineCount = content.split('\n').length;
  return {
    success:    true,
    filename:   filePath,
    line_count: lineCount,
    action:     isNew ? 'created' : 'updated',
    wp_backup:  formatWpResult(wpResult),
    path:       fullPath,
    resolved_path: fullPath,
    before_sha256: before.sha256,
    after_sha256:  after.sha256,
    before_bytes:  before.bytes,
    after_bytes:   after.bytes,
  };
}

// ---------------------------------------------------------------------------
// Tool Definitions
// ---------------------------------------------------------------------------

export const moduleWriteToolDefinition = {
  name: 'module_write',
  description:
    'Write or overwrite a module file on the Railway volume by its relative path within modules/ ' +
    '(e.g. "music-analysis/music-analysis-somatic.md" or "philosophy/new-topic.md"). ' +
    'Use this to directly edit or create modular skill files without leaving Claude. ' +
    'PATH CONVENTION: pass the path WITHOUT a "modules/" prefix. The prefix is stripped ' +
    'automatically if present, so "meta/x.md" and "modules/meta/x.md" both resolve to the same ' +
    'canonical file /data/skill/ava/modules/meta/x.md; the unprefixed form is the convention. ' +
    'The response reports resolved_path, which is the authoritative record of where the write landed. ' +
    'v12.21.0: writing a .md module AUTOMATICALLY registers it in a manifest fragment under ' +
    'references/manifest/ (per MANIFEST_DIRECTORY_PROTOCOL.md), so skill_compile, skill_recompile, ' +
    'skill_load_specialist, and brain_scan catalog it immediately — no manual MANIFEST.json edit and ' +
    'no manifest_rebuild.py run is required. ' +
    'REGISTRATION CONTENT (WO-2026-11-21-02): nothing is derived from the module body, its headings or its path. ' +
    'triggers come from the frontmatter triggers: block (keywords, phrases, task_class) if present and non-empty, used verbatim, ' +
    'else from manifest_entry.triggers, else the module is registered with NO triggers (triggers_source "none") and a warning: ' +
    'it is then reachable by explicit specialist load only, not by dispatch. provides comes from frontmatter provides: (else ' +
    'manifest_entry.provides, else empty with a warning); title from frontmatter title: (else manifest_entry.title, else the id); ' +
    'version from frontmatter version: at every write; line_count_estimate from the file written. A keyword that is a segment ' +
    'of the module\'s own path, or module/skill/note, is dropped; a phrase is dropped unless it has two or more words, at least ' +
    '12 characters, is not made only of stopwords (WO-2026-11-24-03; a stopword at either end no longer refuses it) and is ' +
    'not part of another phrase on the module. Every drop is listed in registration_warnings and persisted in the ' +
    'registration\'s trigger_dropped block beside triggers, as [{ phrase, reason }] (or keyword / task_class), so the ' +
    'fragment records what the write refused. A string that does not survive UTF-8 unchanged refuses the write (registration_encoding_loss). ' +
    'An update with no triggers or provides supplied keeps the existing registration\'s triggers and provides unchanged. ' +
    'REGISTRATION PLACE: an id already registered at this path is updated in place, never registered again; an id registered ' +
    'in MANIFEST.json or MANIFEST_APPEND.json gets no fragment registration (the reply names the frozen manifest; updating it is ' +
    'an external decision); an id registered at a different path is REFUSED (code id_registered_elsewhere) naming every ' +
    'registration and its path, unless acknowledge_existing_registration names the fragment registration to update; a new id ' +
    'goes into its category\'s existing fragment. ' +
    'Only .md module files are registered as dispatchable modules; a .json module file is written as data ' +
    'and is intentionally NOT registered, so skill_compile / skill_load_specialist will not dispatch it. ' +
    'Backs up the updated file to WordPress after a successful write.\n\n' +
    'SAFETY GUARDRAIL — OVERWRITE PROTECTION:\n' +
    'If the target file already exists, the write is BLOCKED and the existing file stats are returned. ' +
    'To proceed with an intentional overwrite you MUST:\n' +
    '  1. Read the existing file content (e.g. via skill_read or skill_load_specialist) so you know what you are replacing.\n' +
    '  2. Explicitly notify Brian that you intend to overwrite this specific file and explain why.\n' +
    '  3. Set force: true ONLY after Brian has confirmed the overwrite.\n' +
    'New files (paths that do not yet exist) are created immediately; force: true is not required for new files.\n\n' +
    'DUPLICATE GUARD (v13.39.0): before touching any file, module_write resolves the module id it is about to write ' +
    '(the content\'s frontmatter id, else the file name, plus manifest_entry.id if given) with the resolver skill_compile uses. ' +
    'It REFUSES (code duplicate_id_path) when that id already resolves to a different path, naming resolved_path and every ' +
    'candidate with its hash; to write to the resolved file instead pass acknowledge_resolved_path equal to resolved_path, ' +
    'or quarantine the existing file first with module_delete. It REFUSES (code path_holds_other_id) when the path already ' +
    'holds a file of a different module id; force does not override either refusal. A module id that exists nowhere is ' +
    'created normally. dry_run: true returns the same verdict, including any refusal, and writes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      file:        { type: 'string', description: 'Path relative to the modules/ directory, WITHOUT a "modules/" prefix — e.g. "meta/meta-deflection-watch.md" or "music-analysis/music-analysis-somatic.md". Must be category/filename.md or filename.md. No leading slash. A "modules/" prefix is stripped automatically if you include one, so both spellings write to the same canonical file, but the unprefixed form is the convention.' },
      content:     { type: 'string', description: 'Full content to write to the file.' },
      change_note: { type: 'string', description: 'Brief description of the change (used for WP backup metadata). Optional.' },
      force:       { type: 'boolean', description: 'Set to true to confirm overwrite of an EXISTING file. Only accepted after Brian has been notified and has explicitly confirmed the overwrite. Do NOT pass true speculatively. Default: false.' },
      manifest_entry: { type: 'object', description: 'Optional manifest module entry (MANIFEST_APPEND schema: id, title, category, triggers{keywords,phrases,task_class}, provides, depends_on, load_priority, load_strategy, always_load). Used verbatim where the frontmatter does not supply the field: frontmatter triggers, provides, title and version take precedence. path and line_count_estimate are always set from the file written. Pass triggers: { keywords: [], phrases: [], task_class: [] } to register explicitly with no triggers. Nothing is derived from the body.' },
      dispatch_rule:  { type: 'object', description: 'Optional dispatch rule to register alongside the module in the same fragment (fragment schema: id, trigger_description, trigger_patterns{keywords,phrases,task_class}, module_to_add, confidence). Omit to register the module without a routing rule.' },
      skip_manifest:  { type: 'boolean', description: 'Set true to write the module file WITHOUT registering a manifest fragment (e.g. editing a body whose registration already exists and should not be touched). Default: false — registration is automatic.' },
      dry_run:        { type: 'boolean', description: 'Set true to get the verdict without writing anything: the same duplicate_id_path or path_holds_other_id refusal a real call would return, or what a real call would do (create, overwrite, or be blocked by the overwrite guard). Default: false.' },
      acknowledge_resolved_path: { type: 'string', description: 'Only after a duplicate_id_path refusal: the resolved_path it named (e.g. "modules/meta/x.md"). The write then goes to that resolved file instead of the requested path. Must match exactly; the overwrite guard still applies.' },
      acknowledge_existing_registration: { type: 'string', description: 'Only after an id_registered_elsewhere refusal: the source of the fragment registration to update, exactly as the refusal lists it (e.g. "references/manifest/100-existential.json"). That registration is updated in place to the path being written; no new registration is created and the others are left as they are. Refused where another FILE still holds the id; quarantine it first with module_delete.' },
    },
    required: ['file', 'content'],
  },
};

export const archiveListToolDefinition = {
  name: 'archive_list',
  description: 'List all files stored in the Ava archive directory on the Railway volume (/data/skill/ava/archive/). ' +
    'Returns filename, size, line count, and last modified date for each file. ' +
    'The archive holds IFA session records, OSC documents, and long-form conversation archives. Archive is flat (no subdirectories).',
  inputSchema: { type: 'object', properties: {}, required: [] },
};

export const archiveReadToolDefinition = {
  name: 'archive_read',
  description: 'Read a specific file from the Ava archive directory on the Railway volume. Archive is flat — filename only, no path separators.',
  inputSchema: {
    type: 'object',
    properties: {
      filename: { type: 'string', description: 'Filename within the archive directory (e.g. "INSTALLATION_PF37-OSC.md"). No path separators.' },
    },
    required: ['filename'],
  },
};

export const archiveWriteToolDefinition = {
  name: 'archive_write',
  description: 'Write or update a file in the Ava archive directory on the Railway volume. Immediately backs up to WordPress. Archive is flat — filename only, no subdirectories.',
  inputSchema: {
    type: 'object',
    properties: {
      filename:    { type: 'string', description: 'Filename within the archive directory. Must end with .md or .txt. No path separators.' },
      content:     { type: 'string', description: 'Full content to write to the file.' },
      change_note: { type: 'string', description: 'Brief description of the change. Optional.' },
      claim_id:    { type: 'string', description: 'Optional. The claim_id of an active store claim you hold (store_claim declare). Only the holder of a claim may write a claimed store; any other write is refused, names the holder, and is captured to forensics.' },
    },
    required: ['filename', 'content'],
  },
};

export const referenceListToolDefinition = {
  name: 'reference_list',
  description: 'List all files stored in the Ava references directory on the Railway volume (/data/skill/ava/references/). ' +
    'Returns relative paths including subdirectories (e.g. "erp/configuration-instructions-template.md", ' +
    '"recipe-scout/dietary_preferences.md"). Subdirectory structure: erp/, erp/platform-specific/, ' +
    'music-analysis/, recipe-scout/, toolkit/.',
  inputSchema: { type: 'object', properties: {}, required: [] },
};

export const referenceReadToolDefinition = {
  name: 'reference_read',
  description: 'Read a specific file from the Ava references directory on the Railway volume. ' +
    'Path may include subdirectory: "erp/configuration-instructions-template.md", ' +
    '"erp/platform-specific/dynamics365-fo-config-patterns.md", "music-analysis/music-analysis-skill-guide.md".',
  inputSchema: {
    type: 'object',
    properties: {
      filename: { type: 'string', description: 'Relative path within references/ (e.g. "erp/hallucination-checklists.md" or "recipe-scout/nutrition.md"). May include one or two subdirectory levels.' },
    },
    required: ['filename'],
  },
};

export const referenceWriteToolDefinition = {
  name: 'reference_write',
  description: 'Write or update a file in the Ava references directory on the Railway volume. ' +
    'Creates subdirectories as needed. Immediately backs up to WordPress. ' +
    'Path may include subdirectory: "erp/new-guide.md", "recipe-scout/new-file.md".',
  inputSchema: {
    type: 'object',
    properties: {
      filename:    { type: 'string', description: 'Relative path within references/. May include up to 3 subdirectory levels. E.g. "erp/new-guide.md" or "erp/platform-specific/new-platform.md".' },
      content:     { type: 'string', description: 'Full content to write to the file.' },
      change_note: { type: 'string', description: 'Brief description of the change. Optional.' },
      claim_id:    { type: 'string', description: 'Optional. The claim_id of an active store claim you hold (store_claim declare). Only the holder of a claim may write a claimed store; any other write is refused, names the holder, and is captured to forensics.' },
    },
    required: ['filename', 'content'],
  },
};

export const scriptListToolDefinition = {
  name: 'script_list',
  description: 'List all files stored in the Ava scripts directory on the Railway volume (/data/skill/ava/scripts/). ' +
    'Returns relative paths including subdirectories. Current structure: ' +
    'music-analysis/ (extract_somatic.py, extract_audio.py, extract_midi.py) and ' +
    'recipe-scout/ (recipe_card.py, meal_plan_card.py, weight_loss_calculator.py, etc.).',
  inputSchema: { type: 'object', properties: {}, required: [] },
};

export const scriptReadToolDefinition = {
  name: 'script_read',
  description: 'Read a specific file from the Ava scripts directory on the Railway volume. ' +
    'Path must include subdirectory: "music-analysis/extract_somatic.py", "music-analysis/extract_audio.py", ' +
    '"recipe-scout/recipe_card.py".',
  inputSchema: {
    type: 'object',
    properties: {
      filename: { type: 'string', description: 'Relative path within scripts/ including subdirectory (e.g. "music-analysis/extract_somatic.py" or "recipe-scout/weight_loss_calculator.py").' },
    },
    required: ['filename'],
  },
};

export const scriptWriteToolDefinition = {
  name: 'script_write',
  description: 'Write or update a script file in the Ava scripts directory on the Railway volume. ' +
    'Creates subdirectories as needed. Immediately backs up to WordPress. ' +
    'Path must include subdirectory: "music-analysis/new_script.py".',
  inputSchema: {
    type: 'object',
    properties: {
      filename:    { type: 'string', description: 'Relative path within scripts/ including subdirectory (e.g. "music-analysis/new_script.py"). Accepted extensions: .py, .sh, .js, .mjs, .cjs, .ts, .txt, .md, .json.' },
      content:     { type: 'string', description: 'Full content to write to the file.' },
      change_note: { type: 'string', description: 'Brief description of the change. Optional.' },
      claim_id:    { type: 'string', description: 'Optional. The claim_id of an active store claim you hold (store_claim declare). Only the holder of a claim may write a claimed store; any other write is refused, names the holder, and is captured to forensics.' },
    },
    required: ['filename', 'content'],
  },
};

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function handleModuleWrite(args, context = null) {
  const { content, change_note, force = false, manifest_entry = null, dispatch_rule = null, skip_manifest = false } = args;
  // FIX 1: accept file / filename / path interchangeably (gateway key drift).
  const file = firstStringKey(args, 'file', 'filename', 'path');

  // FIX 2/3: validation failures return a clean 400-shape instead of escaping
  // as a 500. Genuine internal failures below still propagate normally.
  let cleanPath;
  try {
    requireContent(content);

    // ── SPEC-TNX-150BLOCK: hard block on oversized interactive writes ──────
    //
    // Checked BEFORE any filesystem work, so a rejected payload is never
    // written and never backed up (spec 5.3). Returned as a normal tool error
    // rather than a throw, so the caller receives the structured suggestion
    // instead of a stack trace.
    //
    // The guard is here in the interactive handler and NOT in writeContentFile,
    // because that function is also the write path for the /restore-* bulk
    // recovery endpoints. Blocking there would fail any snapshot restore
    // containing a file over the limit.
    {
      const chunkCheck = checkChunkLimit( {
        tool:     'module_write',
        filename: firstStringKey(args, 'filename', 'path') || 'unknown',
        content,
        log:      chunkLog,
      } );
      if ( ! chunkCheck.allowed ) {
        return {
          content: [ { type: 'text', text: JSON.stringify( chunkCheck.rejection, null, 2 ) } ],
          isError: true,
        };
      }
    }
    // SPEC-FIX-MODULE-WRITE-001 §4.1. Normalise BEFORE validation, so a
    // 'modules/'-prefixed spelling and a bare one become the same string and
    // therefore resolve to the same physical file. Everything downstream --
    // the join below, the overwrite guard, the manifest entry, the WP backup
    // and the log lines -- reads cleanPath, so normalising once here is what
    // makes them all agree.
    cleanPath = validateContentPath(normaliseModulePath(file), ['md', 'json']);
  } catch (err) {
    if (err instanceof ToolValidationError) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: err.message, code: err.code }, null, 2) }], isError: true };
    }
    throw err;
  }

  const paths      = getContentPaths();
  const dryRun     = args.dry_run === true;

  // ── WO-2026-11-21-01 R1-R5: resolve before writing ───────────────────────
  //
  // Before any file operation, and before the overwrite guard below, ask the
  // shared resolver about the id this write carries. A second file for an id
  // that already resolves elsewhere, or a different id written over a file, is
  // refused here, in the dry run and the real call alike (R5), so the duplicate
  // set cannot regrow between audits. The call is unconditional: the guard
  // derives the id itself and falls back to the file name if the frontmatter
  // cannot be read.
  let writeGuard;
  try {
    writeGuard = moduleWriteGuard({
      requestedRel: `modules/${cleanPath}`,
      content,
      manifestEntryId: manifest_entry && typeof manifest_entry === 'object' ? manifest_entry.id : null,
      acknowledgeResolvedPath: firstStringKey(args, 'acknowledge_resolved_path'),
      acknowledgeExistingRegistration: firstStringKey(args, 'acknowledge_existing_registration'),
      paths: modularPathsForAvaDir(paths.avaDir),
    });
  } catch (err) {
    log('error', `[module_write] write guard failed for modules/${cleanPath}: ${err.message}`);
    writeGuard = { applies: true, verdict: 'refused', ids: [], redirected: false, resolutions: [],
      refusals: [{ code: MODULE_REFUSAL.WRITE_GUARD_UNVERIFIED, message: `The duplicate guard could not run (${err.message}); nothing was written.` }] };
  }
  const guardSummary = {
    verdict: writeGuard.verdict,
    ids: writeGuard.ids,
    redirected: writeGuard.redirected,
    ...(writeGuard.redirected ? { redirected_from: writeGuard.requested_rel, redirected_to: writeGuard.target_rel } : {}),
    resolutions: writeGuard.resolutions,
    ...(writeGuard.note ? { note: writeGuard.note } : {}),
  };

  // ── WO-2026-11-21-02: derive the registration and plan it, before writing ─
  //
  // Phase P derives the entry from the frontmatter or manifest_entry only (no
  // body scraping) and refuses a string that did not survive UTF-8 (P9).
  // Phase Q enumerates every existing registration of the id over the snapshot
  // the guard just read, which is the compile's resolver over the same tree,
  // and decides: update in place (Q2), refuse id_registered_elsewhere (Q3),
  // write no fragment for a frozen-manifest id (Q4), or create in the
  // category's existing fragment (Q5). Both run here, before any file
  // operation, in the dry run and the real call alike.
  const targetClean = writeGuard.redirected ? writeGuard.target_rel.slice('modules/'.length) : cleanPath;
  const isMarkdownModule = /\.md$/i.test(targetClean);
  const willRegister = !skip_manifest && isMarkdownModule;
  const ackRegistration = firstStringKey(args, 'acknowledge_existing_registration') || null;
  let derived = null;
  let regPlan = null;
  const preRefusals = [];
  if (isMarkdownModule) {
    try {
      derived = deriveRegistration(targetClean, content, manifest_entry || {});
    } catch (err) {
      log('error', `[module_write] manifest entry derivation FAILED for modules/${targetClean}: ${err.message}`);
      derived = null;
    }
    // P9 and the registration warnings concern what goes into a register, so
    // they apply only when a fragment registration is written: not to a
    // skip_manifest body edit, and not to a frozen-manifest id (Q4).
    if (derived && willRegister) {
      if (writeGuard.snapshot) {
        try {
          regPlan = registrationPlan({
            snapshot: writeGuard.snapshot, id: derived.entry.id, targetRel: `modules/${targetClean}`,
            category: derived.entry.category, acknowledgeExistingRegistration: ackRegistration,
          });
        } catch (err) {
          regPlan = { action: 'refused', write_fragment: false, registrations: [], refusal: { code: MODULE_REFUSAL.WRITE_GUARD_UNVERIFIED,
            message: `The registration plan could not be computed (${err.message}), so a duplicate registration cannot be ruled out. Nothing was written.` } };
        }
        if (regPlan.refusal) {
          preRefusals.push(regPlan.refusal);
        } else if (regPlan.action !== 'frozen' && derived.refusal) {
          preRefusals.push(derived.refusal);
        } else if (regPlan.existing_entry) {
          // Q2: derive against the registration being updated, so what no
          // source names is kept rather than reset (manifest-fragments.js).
          derived = deriveRegistration(targetClean, content, manifest_entry || {}, { existing: regPlan.existing_entry });
          if (derived.refusal) preRefusals.push(derived.refusal);
        }
      } else if (!writeGuard.refusals.length) {
        preRefusals.push({ code: MODULE_REFUSAL.WRITE_GUARD_UNVERIFIED,
          message: 'The duplicate guard returned no snapshot, so existing registrations could not be enumerated. Nothing was written.' });
      }
    }
  }
  const planSummary = regPlan && !regPlan.refusal ? {
    action: regPlan.action,
    target_fragment: regPlan.target_file ? `references/manifest/${regPlan.target_file}` : (regPlan.action === 'create' ? 'a new fragment for the category' : null),
    registrations: regPlan.registrations,
    ...(regPlan.frozen_sources ? { frozen_sources: regPlan.frozen_sources } : {}),
    ...(regPlan.acknowledged ? { acknowledged: regPlan.acknowledged, previous_path: regPlan.previous_path } : {}),
    ...(regPlan.other_registrations_at_this_path ? { other_registrations_at_this_path: regPlan.other_registrations_at_this_path } : {}),
    triggers_source: derived && derived.entry ? (derived.entry.triggers_source ?? null) : null,
  } : null;
  const registrationWarnings = derived && willRegister && !(regPlan && regPlan.action === 'frozen') ? derived.warnings : [];

  // A registration-only conflict (the id's registration names another path
  // whose file does not exist) is reported by its registration code first; a
  // file conflict keeps duplicate_id_path first, as WO-2026-11-21-01 R2 has it.
  const guardDuplicates = writeGuard.refusals.filter((r) => r.code === MODULE_REFUSAL.DUPLICATE_ID_PATH);
  const registrationFirst = preRefusals.some((r) => r.code === MODULE_REFUSAL.ID_REGISTERED_ELSEWHERE || r.code === MODULE_REFUSAL.ACK_REGISTRATION_REJECTED)
    && guardDuplicates.length === writeGuard.refusals.length && guardDuplicates.every((r) => r.registration_only);
  const refusals = registrationFirst ? [...preRefusals, ...writeGuard.refusals] : [...writeGuard.refusals, ...preRefusals];

  if (refusals.length) {
    log('warn', `[module_write] REFUSED modules/${cleanPath}: ${refusals.map((r) => r.code).join(', ')}${dryRun ? ' (dry run)' : ''}`);
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          blocked:         true,
          written:         false,
          dry_run:         dryRun,
          code:            refusals[0].code,
          refusals,
          write_guard:     guardSummary,
          requested_file:  file ?? null,
          normalised_file: cleanPath,
          note: 'Nothing was written. Each refusal names the evidence it used and the routes forward.',
        }, null, 2),
      }],
      ...(dryRun ? {} : { isError: true }),
    };
  }
  if (writeGuard.redirected) {
    // acknowledge_resolved_path matched resolved_path: write the resolved file.
    // Every check below (containment, the double-nest guard, the overwrite
    // guard) runs against the redirected path.
    cleanPath = writeGuard.target_rel.slice('modules/'.length);
  }

  // SPEC-FIX-MODULE-WRITE-001 §4.1, containment half.
  //
  // resolveContained rather than a bare join(), for the same reason
  // writeContentFile() uses it (v12.28.0, TNX-C-005): join() is lexical and
  // will happily place a file through a symlinked intermediate directory. This
  // handler was the one write path in this file still doing a bare join, so it
  // was also the one without the guard its siblings have.
  //
  // It handles a not-yet-existing target -- the normal case for a create -- by
  // walking to the deepest existing ancestor and verifying THAT is physically
  // inside the base.
  const fullPath = resolveContained(paths.modulesDir, cleanPath);
  if (!fullPath) {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          error: `Path escapes the modules directory, or resolves through a symbolic link: ${cleanPath}`,
          code:  'validation_error',
          requested_file: file ?? null,
        }, null, 2),
      }],
      isError: true,
    };
  }

  // §7, regression guard. The whole point of the normalisation is that this
  // can never happen; asserting it at the write boundary means a future edit
  // that reintroduces the double-nest fails loudly here instead of silently
  // writing to the wrong place and reporting success, which is precisely how
  // the original bug survived.
  if (/(^|\/)modules\/modules(\/|$)/.test(fullPath.replace(/\\/g, '/'))) {
    log('error', `[module_write] REFUSED double-nested path: ${fullPath} (from "${file}")`);
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          error: 'Refused: the resolved path is double-nested under modules/modules/. '
            + 'This is the SPEC-FIX-MODULE-WRITE-001 regression guard; the write was NOT performed.',
          code:           'module_path_double_nested',
          requested_file: file ?? null,
          normalised_file: cleanPath,
          resolved_path:  fullPath,
        }, null, 2),
      }],
      isError: true,
    };
  }

  const dir        = dirname(fullPath);
  const wpSkillUrl = (process.env.WP_SKILL_URL || '').replace(/\/$/, '');
  const wpSkillKey = process.env.WP_SKILL_KEY || '';

  const isNew = !existsSync(fullPath);

  // R5: a dry run reports what the real call would do, having passed the same
  // guard, and writes nothing.
  if (dryRun) {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          dry_run:         true,
          written:         false,
          refusals:        [],
          would:           isNew ? 'create' : (force ? 'overwrite' : 'be blocked by the overwrite guard (the file exists and force is not true)'),
          resolved_path:   fullPath,
          requested_file:  file ?? null,
          normalised_file: cleanPath,
          write_guard:     guardSummary,
          registration:    planSummary,
          registration_warnings: registrationWarnings,
        }, null, 2),
      }],
    };
  }

  // -------------------------------------------------------------------------
  // SAFETY GUARDRAIL: block overwrite of an existing file unless force=true.
  //
  // This prevents accidental truncation of established module content.
  // Required workflow before force=true:
  //   1. Read existing file (skill_read / skill_load_specialist).
  //   2. Notify Brian of the intended overwrite and reason.
  //   3. Receive explicit confirmation from Brian.
  //   4. Then call again with force: true.
  // -------------------------------------------------------------------------
  if (!isNew && !force) {
    let lineCount    = 0;
    let sizeKb       = '0';
    let lastModified = '';
    try {
      const existing = readFileSync(fullPath, 'utf8');
      lineCount = existing.split('\n').length;
    } catch { /* ignore read errors — stats still informative */ }
    try {
      const st   = statSync(fullPath);
      sizeKb       = (st.size / 1024).toFixed(1);
      lastModified = st.mtime.toISOString();
    } catch { /* ignore */ }

    log('warn', `[module_write] BLOCKED overwrite attempt on existing file: modules/${cleanPath} (${lineCount} lines)`);

    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          blocked:      true,
          reason:       `File already exists at modules/${cleanPath} (${lineCount} lines, ${sizeKb}KB). Overwrite blocked by safety guardrail.`,
          existing_file: {
            path:          `modules/${cleanPath}`,
            // SPEC-FIX-MODULE-WRITE-001 §4.2: the fully resolved physical path
            // is the authoritative record of WHICH file is being reported on.
            // The blocked branch needs it as much as the success branch does --
            // "this file already exists" is only actionable if you know which
            // file on disk it means.
            resolved_path: fullPath,
            line_count:    lineCount,
            size_kb:       parseFloat(sizeKb) || 0,
            last_modified: lastModified,
          },
          required_action: [
            '1. Read the existing file first so you know what you are replacing.',
            '2. Explicitly notify Brian: state which file, how many lines you are replacing, and why.',
            '3. Wait for Brian\'s explicit confirmation.',
            '4. Then call module_write again with force: true.',
          ],
          diagnostics: {
            resolved_file:   file ?? null,
            normalised_file: cleanPath,
            force_requested: force,
          },
          note: 'New files (non-existing paths) are created immediately without force: true.',
          write_guard: guardSummary,
        }, null, 2),
      }],
    };
  }

  // -------------------------------------------------------------------------
  // v13.39.0 (TENAX-2026-10-15-01): three gates on the module write path, in
  // order, before a byte of the body lands.
  //
  //   H-2  store-write discipline: the modules store (and, when the write will
  //        register, the references store that holds the manifest fragment)
  //        may have a declared writer. A write by anyone else is refused,
  //        names the holder, and is captured to forensics.
  //   H-11 intake gate: the checklist runs on a new module and on any content
  //        change, and its record is written BEFORE the body. A failed check
  //        refuses the write by name; a record that cannot be written refuses
  //        it too, because registration requires one.
  //   H-3  audit ledger: every mutation (body and fragment) appends before/
  //        after sha256, actor, reason and time.
  // -------------------------------------------------------------------------
  const actor = actorFrom(context);
  const claimId = firstStringKey(args, 'claim_id') || null;

  // Derived above, with the registration plan (WO-2026-11-21-02).
  const entry = derived ? derived.entry : null;

  const refusalResult = (payload) => ({ content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: true });

  const modulesGuard = guardStoreWrite({ family: 'modules', target: cleanPath, content, tool: 'module_write', actor, claimId });
  if (!modulesGuard.allowed) return refusalResult(modulesGuard.refusal);
  if (willRegister && (!regPlan || regPlan.write_fragment)) {
    const refsGuard = guardStoreWrite({
      family: 'references', target: 'manifest/(registration)', content: JSON.stringify({ module: entry, dispatch_rule }, null, 2),
      tool: 'module_write', actor, claimId,
    });
    if (!refsGuard.allowed) return refusalResult(refsGuard.refusal);
  }

  const beforeDigest = isNew ? { sha256: null, bytes: null } : fileDigest(fullPath);
  const afterDigest  = contentDigest(content);
  // v13.70.0 (Amendment 2 MW2): the line count of the file being replaced, for the write record; null when created.
  let beforeLines = null;
  if (!isNew) {
    try { beforeLines = readFileSync(fullPath, 'utf8').split('\n').length; } catch { beforeLines = null; }
  }
  const contentChanged = beforeDigest.sha256 !== afterDigest.sha256;
  const existingIntake = readIntakeRecord(cleanPath);

  let intake = existingIntake;
  if (isNew || contentChanged || !existingIntake || existingIntake.content_sha256 !== afterDigest.sha256) {
    let mergedManifest = { modules: [] };
    try {
      const freshJson = (path, fallback) => {
        try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback; } catch { return fallback; }
      };
      mergedManifest = loadMergedManifest({
        avaDir: paths.avaDir,
        manifestFile: paths.avaDir + 'MANIFEST.json',
        manifestAppendFile: paths.avaDir + 'MANIFEST_APPEND.json',
      }, freshJson).manifest;
    } catch (err) {
      log('warn', `[module_write] intake could not read the merged manifest (${err.message}); dependency checks run against an empty registry`);
    }
    if (regPlan && regPlan.action === 'update_acknowledged' && entry) {
      // Q3: the acknowledged registration is moved to this path by this write,
      // so the independence gate judges the registry as the write leaves it.
      mergedManifest = { ...mergedManifest, modules: (mergedManifest.modules || []).map((m) => (m && m.id === entry.id ? { ...m, path: entry.path } : m)) };
    }
    intake = runIntake({ cleanPath, content, entry, manifest: mergedManifest, isNew, actor });
    const written = writeIntakeRecord(cleanPath, intake);
    if (!written.ok) {
      return refusalResult({
        refused: true,
        code: 'intake_record_unwritable',
        message: `Refused: the intake record for modules/${cleanPath} could not be written (${written.error}). A module is not written or registered without one. Nothing was changed.`,
      });
    }
    if (!intake.passed) {
      log('warn', `[module_write] intake REFUSED modules/${cleanPath}: ${intake.failed.join(', ')}`);
      return refusalResult({
        refused: true,
        code: 'intake_check_failed',
        failed_checks: intake.failed,
        message: `Refused by the module intake gate: ${intake.checks.filter((c) => c.status === 'fail').map((c) => `${c.name}: ${c.detail}`).join(' | ')}. Nothing was written.`,
        intake,
      });
    }
  }

  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  if (!isNew) log('warn', `[module_write] Overwriting existing file (force=true confirmed): modules/${cleanPath}`);
  writeFileSync(fullPath, content, 'utf8');

  const bodyLedger = appendLedgerEntry({
    file: fullPath, kind: 'module', action: isNew ? 'create' : 'overwrite', actor,
    reason: change_note || '', tool: 'module_write', before: beforeDigest, after: afterDigest,
    extra: entry ? { module_id: entry.id } : null,
  });

  // -------------------------------------------------------------------------
  // v12.21.0: STRUCTURAL MANIFEST REGISTRATION.
  //
  // The previous behaviour ended with a note — "Remember to add an entry to
  // MANIFEST.json" — and the 2026-07-21 travel-module failure is what
  // discretionary registration produces: a module on disk that skill_compile
  // cannot see. Registration now happens in the same tool call: a manifest
  // fragment is created/updated in references/manifest/ per
  // MANIFEST_DIRECTORY_PROTOCOL.md, which skill_compile, skill_recompile,
  // skill_load_specialist, and brain_scan all read directly.
  //
  // Only .md module bodies are registered (a .json module file is data, not a
  // dispatchable module). skip_manifest opts out for body-only edits.
  //
  // v13.39.0 (H-11): registration goes through registerModuleWithIntake, which
  // refuses without a passing intake record taken over this exact content.
  // -------------------------------------------------------------------------
  let manifestResult = { registered: false, reason: 'skipped' };
  if (skip_manifest) {
    manifestResult = { registered: false, reason: 'skip_manifest=true — existing registration left untouched' };
  } else if (!isMarkdownModule) {
    manifestResult = { registered: false, reason: 'non-.md module file — data files are not registered as dispatchable modules' };
  } else if (!entry) {
    manifestResult = { registered: false, error: 'manifest entry could not be derived', required_action: 'Pass manifest_entry explicitly and re-run module_write.' };
  } else if (regPlan && regPlan.action === 'frozen') {
    // Q4: no fragment registration for an id a frozen manifest registers.
    manifestResult = {
      registered:      false,
      code:            MODULE_REFUSAL.FROZEN_REGISTRATION,
      frozen_manifest: regPlan.frozen_sources,
      registrations:   regPlan.registrations,
      module_id:       entry.id,
      reason:          regPlan.message,
    };
  } else {
    try {
      const fragmentDir = join(paths.avaDir, 'references', 'manifest');
      const fragmentsBefore = new Map();
      if (existsSync(fragmentDir)) {
        for (const name of readdirSync(fragmentDir)) fragmentsBefore.set(name, fileDigest(join(fragmentDir, name)));
      }
      const reg = registerModuleWithIntake({ avaDir: paths.avaDir, cleanPath, content, entry, dispatchRule: dispatch_rule,
        fragmentOptions: regPlan && regPlan.target_file ? { targetFile: regPlan.target_file } : {} });
      if (!reg.ok) {
        log('error', `[module_write] registration REFUSED for modules/${cleanPath}: ${reg.reason}`);
        manifestResult = { registered: false, code: reg.code, error: reg.reason };
      } else {
        const frag = reg.fragment;
        appendLedgerEntry({
          file: frag.path, kind: 'fragment', action: 'register', actor,
          reason: change_note || '', tool: 'module_write',
          before: fragmentsBefore.get(frag.file) || { sha256: null, bytes: null },
          after: fileDigest(frag.path),
          extra: { module_id: entry.id, module_path: entry.path, module_action: frag.module_action },
        });
        manifestResult = {
          registered:      true,
          fragment_file:   `references/manifest/${frag.file}`,
          fragment_action: frag.action,
          module_action:   frag.module_action,
          module_id:       entry.id,
          module_path:     entry.path,
          dispatch_rule:   dispatch_rule ? 'registered' : 'none',
          // WO-2026-11-21-02: what the plan decided, and where the triggers came from.
          registration_action: regPlan ? regPlan.action : null,
          triggers_source: entry.triggers_source ?? null,
          ...(regPlan && regPlan.acknowledged ? { acknowledged: regPlan.acknowledged, previous_path: regPlan.previous_path } : {}),
        };
      }
    } catch (err) {
      // A registration failure must never lose the module body write, but it
      // must also never pass silently — that silence is the original bug.
      log('error', `[module_write] manifest fragment registration FAILED for modules/${cleanPath}: ${err.message}`);
      manifestResult = {
        registered: false,
        error:      err.message,
        required_action: 'Registration failed. Create the fragment manually in references/manifest/ or re-run module_write.',
      };
    }
  }

  let wpResult = { skipped: true, reason: 'WP_SKILL_URL or WP_SKILL_KEY not configured' };
  if (wpSkillUrl && wpSkillKey) {
    const timeoutMs = wpTimeoutMs();
    try {
      const res = await fetch(`${wpSkillUrl}/modules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Ava-Skill-Key': wpSkillKey, 'User-Agent': `claude-connector/${connectorVersion()} (ava-module-write)` },
        body: JSON.stringify({ file: cleanPath, content, change_note: change_note || '', timestamp: new Date().toISOString(), line_count: content.split('\n').length }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      wpResult = res.ok ? { ok: true } : { ok: false, status: res.status, error: (await res.text().catch(() => '')).slice(0, 200) };
    } catch (err) {
      wpResult = (err && err.name === 'TimeoutError')
        ? { ok: false, error: `WP backup timed out after ${timeoutMs}ms` }
        : { ok: false, error: err.message };
    }
  }

  return {
    content: [{
      type: 'text',
      text: JSON.stringify({
        success:    true,
        file:       cleanPath,
        action:     isNew ? 'created' : 'overwritten',
        line_count: content.split('\n').length,
        path:       fullPath,
        // SPEC-FIX-MODULE-WRITE-001 §4.2. `path` above already carried the
        // resolved location, and it is what caught this bug in the first place
        // -- but only because someone read it on a response that said success.
        // These two make the normalisation legible instead of implicit: what
        // was asked for, and what it became. When they differ, the caller can
        // see the prefix was stripped rather than having to infer it.
        requested_file:  file ?? null,
        normalised_file: cleanPath,
        resolved_path:   fullPath,
        manifest_registration: manifestResult,
        // WO-2026-11-21-02 P3, P5, P6: every registration warning, by module id.
        registration_warnings: registrationWarnings,
        write_guard: guardSummary,
        // v13.82.0: what the intake check made of it, and whether the ledger has it. Both were in this answer until a merge
        // dropped them, so its advice on a module that passed went to nobody.
        intake: intake ? { passed: intake.passed, checks: intake.checks.map((c) => ({ name: c.name, status: c.status })), lint_warnings: intake.lint_warnings || [] } : null,
        ledger: { recorded: !!(bodyLedger && bodyLedger.ok) },
        wp_backup:  formatWpResult(wpResult),
        // v13.70.0 (WORK-ORDER-2026-12-15-01 Amendment 2 MW2, Brian's ruling "Restore four, post-hoc record"): what Brian
        // verifies after the write lands, in one object: where it landed, the file before and after, the line counts, the
        // WordPress backup, the registration and whether the mutation ledger recorded it.
        write_record: {
          resolved_path:  fullPath,
          action:         isNew ? 'created' : 'overwritten',
          before_sha256:  beforeDigest.sha256,
          after_sha256:   afterDigest.sha256,
          before_bytes:   beforeDigest.bytes,
          after_bytes:    afterDigest.bytes,
          before_lines:   beforeLines,
          after_lines:    content.split('\n').length,
          wp_backup:      formatWpResult(wpResult),
          registration:   manifestResult.registered
            ? { registered: true, fragment_file: manifestResult.fragment_file, fragment_action: manifestResult.fragment_action, module_id: manifestResult.module_id }
            : { registered: false, reason: manifestResult.reason || manifestResult.error || manifestResult.code || 'not performed' },
          ledger_recorded: !!(bodyLedger && bodyLedger.ok),
        },
        note: (manifestResult.registered
          ? `Module ${isNew ? 'created' : 'overwritten'} AND registered in ${manifestResult.fragment_file}. skill_compile, skill_recompile, skill_load_specialist, and brain_scan catalog it automatically — no MANIFEST.json edit or manifest_rebuild.py run is needed.`
          : `Module ${isNew ? 'created' : 'overwritten'}. Manifest registration: ${manifestResult.reason || manifestResult.error || 'not performed'}.`)
          + (registrationWarnings.some((w) => w.code === 'registered_without_triggers')
            ? ` WARNING: ${entry ? entry.id : 'this module'} is registered WITHOUT dispatch triggers and will not be selected by trigger until they are supplied; see registration_warnings.` : ''),
      }, null, 2),
    }],
  };
}

export function handleArchiveList(_args) {
  const paths = getContentPaths();
  ensureContentDirs(paths);
  const files = listContentDirRecursive(paths.archiveDir);
  return { content: [{ type: 'text', text: JSON.stringify({ section: 'archive', path: paths.archiveDir, file_count: files.length, files }, null, 2) }] };
}

export function handleArchiveRead(args) {
  try {
    const filename = firstStringKey(args, 'filename', 'path');
    const clean   = validateFilename(filename);
    const paths   = getContentPaths();
    const content = readContentFile(paths.archiveDir, clean);
    return { content: [{ type: 'text', text: JSON.stringify({ section: 'archive', filename: clean, line_count: content.split('\n').length, content }, null, 2) }] };
  } catch (err) {
    if (err instanceof ToolValidationError) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: err.message, code: err.code }, null, 2) }], isError: true };
    }
    throw err;
  }
}

export async function handleArchiveWrite(args) {
  try {
    const { content, change_note } = args;
    const filename = firstStringKey(args, 'filename', 'path');
    requireContent(content);
    const clean  = validateFilename(filename);
    const paths  = getContentPaths();
    const result = await writeContentFile(paths.archiveDir, 'archive', clean, content, change_note,
      { tool: 'archive_write', claimId: firstStringKey(args, 'claim_id') || null });
    if (result && result.refused) return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: true };
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    if (err instanceof ToolValidationError) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: err.message, code: err.code }, null, 2) }], isError: true };
    }
    throw err;
  }
}

export function handleReferenceList(_args) {
  const paths = getContentPaths();
  ensureContentDirs(paths);
  const files = listContentDirRecursive(paths.referencesDir);
  return { content: [{ type: 'text', text: JSON.stringify({ section: 'references', path: paths.referencesDir, file_count: files.length, files }, null, 2) }] };
}

export function handleReferenceRead(args) {
  try {
    const filename = firstStringKey(args, 'filename', 'path');
    const clean   = validateContentPath(filename, ['md', 'txt', 'json']);
    const paths   = getContentPaths();
    const content = readContentFile(paths.referencesDir, clean);
    return { content: [{ type: 'text', text: JSON.stringify({ section: 'references', filename: clean, line_count: content.split('\n').length, content }, null, 2) }] };
  } catch (err) {
    if (err instanceof ToolValidationError) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: err.message, code: err.code }, null, 2) }], isError: true };
    }
    throw err;
  }
}

export async function handleReferenceWrite(args) {
  try {
    const { content, change_note } = args;
    const filename = firstStringKey(args, 'filename', 'path');
    requireContent(content);

    // ── SPEC-TNX-150BLOCK: hard block on oversized interactive writes ──────
    //
    // Checked BEFORE any filesystem work, so a rejected payload is never
    // written and never backed up (spec 5.3). Returned as a normal tool error
    // rather than a throw, so the caller receives the structured suggestion
    // instead of a stack trace.
    //
    // The guard is here in the interactive handler and NOT in writeContentFile,
    // because that function is also the write path for the /restore-* bulk
    // recovery endpoints. Blocking there would fail any snapshot restore
    // containing a file over the limit.
    {
      const chunkCheck = checkChunkLimit( {
        tool:     'reference_write',
        filename: firstStringKey(args, 'filename', 'path') || 'unknown',
        content,
        log:      chunkLog,
      } );
      if ( ! chunkCheck.allowed ) {
        return {
          content: [ { type: 'text', text: JSON.stringify( chunkCheck.rejection, null, 2 ) } ],
          isError: true,
        };
      }
    }
    const clean  = validateContentPath(filename, ['md', 'txt', 'json']);
    const paths  = getContentPaths();
    const result = await writeContentFile(paths.referencesDir, 'references', clean, content, change_note,
      { tool: 'reference_write', claimId: firstStringKey(args, 'claim_id') || null });
    if (result && result.refused) return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: true };
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    if (err instanceof ToolValidationError) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: err.message, code: err.code }, null, 2) }], isError: true };
    }
    throw err;
  }
}

export function handleScriptList(_args) {
  const paths = getContentPaths();
  ensureContentDirs(paths);
  const files = listContentDirRecursive(paths.scriptsDir);
  return { content: [{ type: 'text', text: JSON.stringify({ section: 'scripts', path: paths.scriptsDir, file_count: files.length, files }, null, 2) }] };
}

export function handleScriptRead(args) {
  try {
    const filename = firstStringKey(args, 'filename', 'path');
    const clean   = validateContentPath(filename, ['py', 'sh', 'js', 'mjs', 'cjs', 'ts', 'txt', 'md', 'json']);
    const paths   = getContentPaths();
    const content = readContentFile(paths.scriptsDir, clean);
    return { content: [{ type: 'text', text: JSON.stringify({ section: 'scripts', filename: clean, line_count: content.split('\n').length, content }, null, 2) }] };
  } catch (err) {
    if (err instanceof ToolValidationError) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: err.message, code: err.code }, null, 2) }], isError: true };
    }
    throw err;
  }
}

export async function handleScriptWrite(args) {
  try {
    const { content, change_note } = args;
    const filename = firstStringKey(args, 'filename', 'path');
    requireContent(content);

    // ── SPEC-TNX-150BLOCK: hard block on oversized interactive writes ──────
    //
    // Checked BEFORE any filesystem work, so a rejected payload is never
    // written and never backed up (spec 5.3). Returned as a normal tool error
    // rather than a throw, so the caller receives the structured suggestion
    // instead of a stack trace.
    //
    // The guard is here in the interactive handler and NOT in writeContentFile,
    // because that function is also the write path for the /restore-* bulk
    // recovery endpoints. Blocking there would fail any snapshot restore
    // containing a file over the limit.
    {
      const chunkCheck = checkChunkLimit( {
        tool:     'script_write',
        filename: firstStringKey(args, 'filename', 'path') || 'unknown',
        content,
        log:      chunkLog,
      } );
      if ( ! chunkCheck.allowed ) {
        return {
          content: [ { type: 'text', text: JSON.stringify( chunkCheck.rejection, null, 2 ) } ],
          isError: true,
        };
      }
    }
    const clean  = validateContentPath(filename, ['py', 'sh', 'js', 'mjs', 'cjs', 'ts', 'txt', 'md', 'json']);
    const paths  = getContentPaths();
    const result = await writeContentFile(paths.scriptsDir, 'scripts', clean, content, change_note,
      { tool: 'script_write', claimId: firstStringKey(args, 'claim_id') || null });
    if (result && result.refused) return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: true };
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    if (err instanceof ToolValidationError) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: err.message, code: err.code }, null, 2) }], isError: true };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Restore handlers — called by server-http.js restore endpoints.
// Body: { files: { "relative/path.ext": "content" }, change_summary?, source? }
// Supports subdirectory paths for references and scripts.
// ---------------------------------------------------------------------------

function buildRestoreHandler(sectionLabel, getDirFn, validateFn) {
  return async function restoreFromWp(body) {
    const files = body.files || {};
    if (typeof files !== 'object' || Array.isArray(files)) {
      return { success: false, error: 'files must be an object mapping path to content' };
    }
    const fileEntries = Object.entries(files);
    if (fileEntries.length === 0) {
      return { success: false, error: 'files object is empty' };
    }
    const paths    = getContentPaths();
    const baseDir  = getDirFn(paths);
    const results  = {};
    let   success  = 0;
    let   failures = 0;

    // v13.39.0 (H-2): a restore REWRITES the store, so it declares a claim on
    // it for its duration. If another process already holds one, nothing is
    // written: the whole pushed payload is captured to forensics and the
    // refusal names the holder. While this restore holds the claim, an
    // interactive write to the same store is refused and captured in turn.
    const bulk = beginBulkRewrite({
      families: [sectionLabel],
      kind:     'restore',
      label:    'wordpress-restore',
      purpose:  `restore-${sectionLabel} from ${String(body.source || 'wordpress-push').slice(0, 60)} (${fileEntries.length} files)`,
      payload:  fileEntries.map(([rel, c]) => ({ family: sectionLabel, rel, content: typeof c === 'string' ? c : String(c) })),
      tool:     `restore-${sectionLabel}`,
      actor:    String(body.source || 'wordpress-push').slice(0, 60),
    });
    if (!bulk.ok) {
      return { success: false, section: sectionLabel, error: bulk.refusal.message, refusal: bulk.refusal, files_restored: 0, files_failed: fileEntries.length };
    }
    try {
    for (const [rawName, content] of fileEntries) {
      try {
        const clean    = validateFn(rawName);
        const fullPath = join(baseDir, clean);
        const fileDir  = dirname(fullPath);
        if (!existsSync(fileDir)) mkdirSync(fileDir, { recursive: true });
        writeFileSync(fullPath, typeof content === 'string' ? content : String(content), 'utf8');
        results[rawName] = { ok: true };
        success++;
      } catch (err) {
        results[rawName] = { ok: false, error: err.message };
        failures++;
        log('warn', `restore-${sectionLabel}: failed to write "${rawName}": ${err.message}`);
      }
    }
    } finally {
      bulk.release();
    }
    return { success: true, section: sectionLabel, files_restored: success, files_failed: failures, results, source: body.source || 'wordpress-push', timestamp: new Date().toISOString() };
  };
}

export const handleArchiveRestoreFromWp   = buildRestoreHandler('archive',    p => p.archiveDir,    validateFilename);
export const handleReferenceRestoreFromWp = buildRestoreHandler('references', p => p.referencesDir, p => validateContentPath(p, ['md', 'txt', 'json']));
export const handleScriptRestoreFromWp    = buildRestoreHandler('scripts',    p => p.scriptsDir,    p => validateContentPath(p, ['py', 'sh', 'js', 'mjs', 'cjs', 'ts', 'txt', 'md', 'json']));

// ===========================================================================
// v13.27.0 — module_read and module_resolve   (SPEC-SOCIAL-003 v1.1 §3, §14)
// ===========================================================================
//
// WHY THESE EXIST
// ---------------
// Until now the only way to obtain a module's CONTENT was skill_load_specialist,
// which takes a bare module_id and resolves it through MANIFEST.json. That is
// correct for session dispatch and wrong for a closed allowlist, because a bare
// id resolves through whatever the loader finds first and the failure is
// silent: the load succeeds, and a different file shaped the output.
//
// The risk is not hypothetical on this volume. The modules tree carries
// divergent duplicates, including modules/modules/philosophy/phil-identity-parfit.md
// and modules/modules/meta/meta-deflection-watch.md, both of which shadow
// modules the Response Studio bundle names by path. The double-nested tree is
// the residue of the module_write bug that SPEC-FIX-MODULE-WRITE-001 fixed; the
// fix stopped new ones being created and did not remove the ones already there.
//
// So: module_read addresses a file by path and reads exactly that file, and
// module_resolve reports whether the path resolves and what else on the tree
// carries the same basename. The second is the diagnostic that makes a shadow
// visible without reading the server.
//
// NEITHER TOOL WRITES. They are absent from SYSTEM_WRITE_TOOLS deliberately, so
// a non-owner tenant can read the modules that shape its own session while
// still being unable to modify them.

/**
 * Maximum files one module_read call may return.
 *
 * The Response Studio bundle is about twenty entries, and a compose call needs
 * all of them. Twenty HTTP round trips to the connector at the gateway's 30 s
 * per-call ceiling is not a viable shape, so the read batches. The cap is a
 * little above the largest legitimate bundle rather than unbounded, because an
 * unbounded batch is a whole-tree fetch wearing a different name.
 *
 * @returns {number}
 */
function moduleReadMaxFiles() {
  const raw = parseInt(process.env.MODULE_READ_MAX_FILES || '40', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 40;
}

/**
 * Maximum total characters one module_read call may return.
 *
 * A second, independent ceiling. The file cap alone does not bound the response
 * because file sizes vary by two orders of magnitude across this tree, and the
 * consumer of this payload is a model context window.
 *
 * @returns {number}
 */
function moduleReadMaxTotalChars() {
  const raw = parseInt(process.env.MODULE_READ_MAX_TOTAL_CHARS || '1048576', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 1048576;
}

/**
 * Maximum files the shadow index will walk before giving up.
 *
 * The modules tree holds a few hundred files. A cap exists so that a
 * misconfigured SKILL_FILE_PATH pointing at, say, a node_modules tree degrades
 * into a reported partial index rather than a request that never returns.
 *
 * @returns {number}
 */
function moduleIndexMaxFiles() {
  const raw = parseInt(process.env.MODULE_INDEX_MAX_FILES || '5000', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 5000;
}

/**
 * SHA-256 of a string, hex encoded.
 *
 * @param {string} content
 * @returns {string}
 */
function sha256(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Walk the modules tree once and index every file by basename.
 *
 * Returns base-relative paths with forward slashes on every platform, because
 * the caller compares them against bundle entries, which are written with
 * forward slashes.
 *
 * Directory symlinks are not followed. statSync would resolve one and the walk
 * would descend through it, which both breaks the containment property the read
 * path enforces and risks a cycle. lstatSync reports the link itself, so a
 * symlinked directory is simply skipped.
 *
 * @param {string} modulesDir Absolute path to the modules root.
 * @returns {{ index: Map<string, string[]>, fileCount: number, truncated: boolean }}
 */
function buildModuleIndex(modulesDir) {
  const index = new Map();
  const limit = moduleIndexMaxFiles();
  let fileCount = 0;
  let truncated = false;

  /**
   * @param {string} dir     Absolute directory to read.
   * @param {string} relBase Base-relative prefix for entries in that directory.
   * @returns {void}
   */
  function walk(dir, relBase) {
    if (truncated) return;
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      // An unreadable directory is reported by omission rather than by throwing.
      // A permissions fault on one subtree must not fail a resolve for entries
      // that live elsewhere.
      return;
    }
    for (const entry of entries) {
      if (truncated) return;
      const full = join(dir, entry);
      const rel = relBase ? `${relBase}/${entry}` : entry;
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (!st.isFile()) continue;
      fileCount += 1;
      if (fileCount > limit) {
        truncated = true;
        log('warn', `[module_resolve] module index truncated at ${limit} files under ${modulesDir}`);
        return;
      }
      const key = basename(entry);
      const list = index.get(key);
      if (list) list.push(rel);
      else index.set(key, [rel]);
    }
  }

  if (existsSync(modulesDir)) walk(modulesDir, '');
  return { index, fileCount, truncated };
}

/**
 * Collect the caller's requested paths from either the single or the batch key.
 *
 * Accepts `file`, `filename` or `path` for one entry (matching module_write's
 * argument aliasing, since the same callers address both tools), or `files` /
 * `paths` for a batch. Mixing the two is accepted and the results are unioned,
 * because rejecting it would be a validation failure with no safety value.
 *
 * @param {object} args
 * @returns {string[]} Raw, un-normalised paths in caller order, de-duplicated.
 * @throws {ToolValidationError} When no usable path was supplied.
 */
function collectRequestedModulePaths(args) {
  const raw = [];
  const single = firstStringKey(args, 'file', 'filename', 'path');
  if (single) raw.push(single);

  for (const key of ['files', 'paths']) {
    const list = args && args[key];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) {
      throw new ToolValidationError(`${key} must be an array of strings`);
    }
    for (const item of list) {
      if (typeof item !== 'string' || item.trim() === '') {
        throw new ToolValidationError(`${key} must contain only non-empty strings`);
      }
      raw.push(item.trim());
    }
  }

  if (!raw.length) {
    throw new ToolValidationError(
      'A module path is required. Supply `file` for one module, or `files` for several, '
      + 'each relative to the modules root (e.g. "voice/voice-reply-shapes.md").'
    );
  }

  // De-duplicate on the NORMALISED form, so 'modules/voice/x.md' and
  // 'voice/x.md' are recognised as the same request and the file is read once.
  const seen = new Set();
  const out = [];
  for (const candidate of raw) {
    let key;
    try {
      key = normaliseModulePath(candidate);
    } catch {
      // Leave an invalid path in the list so the per-entry error path reports it
      // by its original spelling rather than silently dropping it here.
      key = `\u0000invalid:${candidate}`;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
  }
  return out;
}

/**
 * Resolve one caller-supplied module path to a contained absolute path.
 *
 * Normalisation runs BEFORE validation for the same reason module_write does it
 * in that order: a 'modules/'-prefixed spelling and a bare one must become the
 * same string, or the two spellings address two different physical files.
 *
 * @param {string} modulesDir Absolute modules root.
 * @param {string} rawPath    Caller-supplied path.
 * @returns {{ normalised: string, fullPath: string }}
 * @throws {ToolValidationError} On an invalid, traversing or symlinked path.
 */
function resolveModulePath(modulesDir, rawPath) {
  const normalised = validateContentPath(normaliseModulePath(rawPath), ['md', 'json']);
  const fullPath = resolveContained(modulesDir, normalised);
  if (!fullPath) {
    throw new ToolValidationError(
      `Path escapes the modules directory, or resolves through a symbolic link: ${normalised}`
    );
  }
  return { normalised, fullPath };
}

export const moduleReadToolDefinition = {
  name: 'module_read',
  description:
    'Read one or more skill module files from the Railway volume BY PATH, relative to the modules root '
    + '(e.g. "voice/voice-reply-shapes.md" or "philosophy/phil-identity-parfit.md"). Unlike '
    + 'skill_load_specialist, which resolves a bare module id through MANIFEST.json and can silently load '
    + 'a shadow copy when the tree contains duplicates, this reads exactly the file named. Use it when the '
    + 'exact file matters: a versioned module allowlist, an audit, or a diff against a duplicate. '
    + 'Pass `file` for one module or `files` for several in one call. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      file: {
        type: 'string',
        description: 'One module path relative to the modules root, e.g. "humour/humour-aside-register.md". A leading "modules/" is accepted and stripped.',
      },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: 'Several module paths, read in one call. Order is preserved. Duplicates are collapsed.',
      },
    },
    required: [],
  },
};

export const moduleResolveToolDefinition = {
  name: 'module_resolve',
  description:
    'Report whether each supplied module path resolves to a file on the Railway volume, and name any other '
    + 'file in the modules tree carrying the same basename. Returns path, existence, match_count, size, line '
    + 'count and SHA-256 per entry, plus a `shadows` list of same-named files elsewhere in the tree. Use it '
    + 'to verify a module allowlist before relying on it, or to find which copy of a duplicated module is '
    + 'actually being loaded. Returns metadata only, never file content. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      file: {
        type: 'string',
        description: 'One module path relative to the modules root.',
      },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: 'Several module paths to resolve in one call.',
      },
    },
    required: [],
  },
};

/**
 * module_read. Read module files by path.
 *
 * A per-entry failure is reported in `errors` and does NOT fail the call, so a
 * caller reading a twenty-entry bundle learns about all of its bad entries in
 * one round trip rather than one per redeploy. The call is marked isError only
 * when the ARGUMENTS are unusable or when nothing at all could be read, because
 * those are the two cases where the caller has no partial result to work with.
 *
 * A caller that requires every entry (the Response Studio compose path does)
 * must check `errors.length === 0`, not merely the absence of isError. The
 * response states the requested and returned counts so that check is trivial.
 *
 * @param {object} args
 * @returns {{content: Array<{type: string, text: string}>, isError?: boolean}}
 */
export function handleModuleRead(args) {
  let requested;
  try {
    requested = collectRequestedModulePaths(args);
  } catch (err) {
    if (err instanceof ToolValidationError) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: err.message, code: err.code }, null, 2) }],
        isError: true,
      };
    }
    throw err;
  }

  const maxFiles = moduleReadMaxFiles();
  const maxChars = moduleReadMaxTotalChars();
  const paths = getContentPaths();

  const accepted = requested.slice(0, maxFiles);
  const refusedForCount = requested.slice(maxFiles);

  const files = [];
  const errors = [];
  let totalChars = 0;
  let charCapHit = false;

  for (const rawPath of accepted) {
    if (charCapHit) {
      errors.push({
        file: rawPath,
        error: `Not read: the ${maxChars}-character response ceiling was reached by an earlier entry in this batch.`,
        code: 'module_read_total_chars_exceeded',
      });
      continue;
    }

    let resolved;
    try {
      resolved = resolveModulePath(paths.modulesDir, rawPath);
    } catch (err) {
      if (err instanceof ToolValidationError) {
        errors.push({ file: rawPath, error: err.message, code: err.code });
        continue;
      }
      throw err;
    }

    if (!existsSync(resolved.fullPath)) {
      errors.push({
        file: rawPath,
        normalised: resolved.normalised,
        error: `File not found: modules/${resolved.normalised}`,
        code: 'module_not_found',
      });
      continue;
    }

    let content;
    try {
      content = readFileSync(resolved.fullPath, 'utf8');
    } catch (err) {
      errors.push({
        file: rawPath,
        normalised: resolved.normalised,
        error: `Could not read modules/${resolved.normalised}: ${err.message}`,
        code: 'module_unreadable',
      });
      continue;
    }

    if (totalChars + content.length > maxChars) {
      charCapHit = true;
      errors.push({
        file: rawPath,
        normalised: resolved.normalised,
        error: `Not read: including this file would exceed the ${maxChars}-character response ceiling.`,
        code: 'module_read_total_chars_exceeded',
      });
      continue;
    }

    totalChars += content.length;
    files.push({
      file: `modules/${resolved.normalised}`,
      normalised: resolved.normalised,
      resolved_path: resolved.fullPath,
      line_count: content.split('\n').length,
      size_bytes: Buffer.byteLength(content, 'utf8'),
      sha256: sha256(content),
      content,
    });
  }

  for (const rawPath of refusedForCount) {
    errors.push({
      file: rawPath,
      error: `Not read: this call already requested ${maxFiles} files, which is the per-call ceiling.`,
      code: 'module_read_max_files_exceeded',
    });
  }

  const payload = {
    section: 'modules',
    modules_dir: paths.modulesDir,
    requested: requested.length,
    returned: files.length,
    total_chars: totalChars,
    complete: errors.length === 0,
    files,
    errors,
  };

  // Nothing readable at all. The caller has no partial result, so this is a
  // failed call rather than a successful one carrying bad news.
  if (!files.length) {
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: true };
  }
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

/**
 * module_resolve. Report resolution and shadowing for module paths.
 *
 * `match_count` is 0 or 1 by construction, because the path is exact. That is
 * the point: the whole reason the bundle carries paths rather than ids is that
 * a path cannot resolve to more than one file. The field exists so a caller can
 * assert the property rather than assume it.
 *
 * `shadows` is the separate and more interesting number. It lists every OTHER
 * file in the modules tree with the same basename, which is what makes a
 * duplicate tree visible. A shadow is not an error here: which copy is correct
 * is a judgement about content, not about paths, and this tool reports rather
 * than decides.
 *
 * @param {object} args
 * @returns {{content: Array<{type: string, text: string}>, isError?: boolean}}
 */
export function handleModuleResolve(args) {
  let requested;
  try {
    requested = collectRequestedModulePaths(args);
  } catch (err) {
    if (err instanceof ToolValidationError) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: err.message, code: err.code }, null, 2) }],
        isError: true,
      };
    }
    throw err;
  }

  const paths = getContentPaths();
  const { index, fileCount, truncated } = buildModuleIndex(paths.modulesDir);

  const entries = [];
  let resolvedCount = 0;
  let shadowedCount = 0;

  for (const rawPath of requested) {
    let resolved;
    try {
      resolved = resolveModulePath(paths.modulesDir, rawPath);
    } catch (err) {
      if (err instanceof ToolValidationError) {
        entries.push({
          file: rawPath,
          normalised: null,
          exists: false,
          match_count: 0,
          error: err.message,
          code: err.code,
          shadows: [],
        });
        continue;
      }
      throw err;
    }

    const exists = existsSync(resolved.fullPath);
    const entry = {
      file: `modules/${resolved.normalised}`,
      normalised: resolved.normalised,
      exists,
      match_count: exists ? 1 : 0,
      resolved_path: resolved.fullPath,
      size_bytes: null,
      line_count: null,
      sha256: null,
      shadows: [],
    };

    if (exists) {
      resolvedCount += 1;
      try {
        const content = readFileSync(resolved.fullPath, 'utf8');
        entry.size_bytes = Buffer.byteLength(content, 'utf8');
        entry.line_count = content.split('\n').length;
        entry.sha256 = sha256(content);
      } catch (err) {
        // Existence is established; the stats are not. Report the entry as
        // resolved with null stats rather than as missing, because reporting it
        // missing would send a reader looking for a file that is right there.
        entry.stat_error = err.message;
      }
    } else {
      entry.error = `File not found: modules/${resolved.normalised}`;
      entry.code = 'module_not_found';
    }

    const siblings = index.get(basename(resolved.normalised)) || [];
    for (const rel of siblings) {
      if (rel === resolved.normalised) continue;
      const shadow = { path: `modules/${rel}`, size_bytes: null, line_count: null, sha256: null };
      try {
        const full = join(paths.modulesDir, rel);
        const content = readFileSync(full, 'utf8');
        shadow.size_bytes = Buffer.byteLength(content, 'utf8');
        shadow.line_count = content.split('\n').length;
        shadow.sha256 = sha256(content);
        shadow.identical = entry.sha256 !== null && shadow.sha256 === entry.sha256;
      } catch {
        // A shadow that cannot be read is still a shadow worth naming.
      }
      entry.shadows.push(shadow);
    }
    if (entry.shadows.length) shadowedCount += 1;

    entries.push(entry);
  }

  const payload = {
    section: 'modules',
    modules_dir: paths.modulesDir,
    indexed_files: fileCount,
    index_truncated: truncated,
    requested: requested.length,
    resolved: resolvedCount,
    unresolved: requested.length - resolvedCount,
    shadowed: shadowedCount,
    all_resolved: resolvedCount === requested.length,
    entries,
  };

  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}
