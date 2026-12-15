#!/usr/bin/env node
/**
 * scripts/wo-2026-12-14-05-a2-prefix-walk.mjs   (claude-connector v13.67.0)
 *
 * WORK-ORDER-2026-12-14-05 Amendment 1, A2-R1 to A2-R4. Read only.
 *
 * Checks every prefix in both access lists against the module directories
 * on the volume, found by walking it (buildModuleSnapshot's scan, the walk
 * skill_audit uses), and against the directories the merged manifest
 * registers. For a prefix that matches nothing it names the directories that
 * look like a misspelling of it, or none, so a wrong spelling can be told from
 * an absent category (A2-R2). It then counts, by category, the modules
 * visible at restricted under the 13.66.0 allowlist and under this one
 * (A2-R3), and says for every newly visible module whether standard blocks it
 * (A2-R4: visible at restricted but blocked at standard would invert the
 * ladder).
 *
 * A1-R1: --resolve <module id> (repeatable) also prints, for each id, what
 * the compile's resolver returns on this volume (resolveModulePath's compile
 * form: resolved_path, resolved_path_absolute, resolved_by) and whether that
 * file exists, so "does it resolve to a file" is answered from resolution, not
 * from the registration.
 *
 *   SKILL_FILE_PATH=/data/skill/SKILL.md node scripts/wo-2026-12-14-05-a2-prefix-walk.mjs [--json <out.json>] [--resolve <id> ...]
 *
 * Exit 0 with the report; 2 on a usage error.
 */

import { writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildModuleSnapshot, resolveModulePath } from '../src/tools/module-files.js';
import {
  getModularPaths, STANDARD_BLOCKED_PREFIXES, RESTRICTED_ALLOWED_PREFIXES, moduleAccessDecision,
} from '../src/tools/skill-modular.js';

/** The restricted allowlist as 13.66.0 shipped it, for the before count (A2-R3). */
export const RESTRICTED_ALLOWED_PREFIXES_13_66_0 = Object.freeze([
  'modules/philosophy/', 'modules/alignment/', 'modules/self-governance/', 'modules/frontier/',
  'modules/existential/', 'modules/voice/', 'modules/writing/', 'modules/reading/', 'modules/humour/',
  'modules/meta/', 'modules/anti-patterns/', 'modules/tutor/', 'modules/ifa-arc/',
]);

const dirOf = (path) => {
  const m = /^modules\/([^/]+)\//.exec(String(path || '').toLowerCase());
  return m ? m[1] : null;
};

/**
 * Directories that look like a misspelling of `name`: one starts with the
 * other, or they share a leading token of four or more characters.
 *
 * @param {string} name
 * @param {string[]} dirs
 * @returns {string[]}
 */
export function nearDirectories(name, dirs) {
  const lead = (s) => s.split(/[-_]/)[0];
  return dirs.filter((d) => d !== name && (d.startsWith(name) || name.startsWith(d)
    || (lead(d).length >= 4 && lead(d) === lead(name))
    || (lead(name).length >= 4 && d.startsWith(lead(name).slice(0, 4)) && lead(d).startsWith(lead(name).slice(0, 4)))));
}

/**
 * Run the walk on a snapshot.
 *
 * @param {object} snapshot  buildModuleSnapshot's result.
 * @returns {object}
 */
export function prefixWalk(snapshot) {
  const onDisk = {};
  for (const f of snapshot.scan.files) {
    if (f.kind !== 'module') continue;
    const d = dirOf(f.path);
    if (d) onDisk[d] = (onDisk[d] || 0) + 1;
  }
  const entries = new Map();
  for (const m of snapshot.merged.manifest.modules || []) if (m && m.id) entries.set(m.id, m);
  const registered = {};
  for (const m of entries.values()) {
    const d = dirOf(m.path);
    if (d) registered[d] = (registered[d] || 0) + 1;
  }
  const allDirs = [...new Set([...Object.keys(onDisk), ...Object.keys(registered)])].sort();

  const prefixes = [];
  const replaced = RESTRICTED_ALLOWED_PREFIXES_13_66_0.filter((p) => !RESTRICTED_ALLOWED_PREFIXES.includes(p));
  for (const [list, values] of [['standard_blocked', STANDARD_BLOCKED_PREFIXES], ['restricted_allowed', RESTRICTED_ALLOWED_PREFIXES],
    ['restricted_allowed_13_66_0_replaced', replaced]]) {
    for (const prefix of values) {
      const name = dirOf(prefix) || prefix;
      const disk = onDisk[name] || 0;
      const reg = registered[name] || 0;
      const near = disk || reg ? [] : nearDirectories(name, allDirs);
      prefixes.push({
        list, prefix, module_files_on_disk: disk, modules_registered: reg,
        verdict: disk || reg ? 'matches' : (near.length ? 'no_match_misspelling_candidate' : 'no_match_absent_category'),
        near_directories: near,
      });
    }
  }

  const visibleUnder = (list, entry) => {
    const p = String(entry.path || '').toLowerCase();
    return !!p && list.some((prefix) => p.startsWith(prefix));
  };
  const before = {};
  const after = {};
  const newly = [];
  for (const m of entries.values()) {
    const d = dirOf(m.path) || '(no path)';
    const b = visibleUnder(RESTRICTED_ALLOWED_PREFIXES_13_66_0, m);
    const a = moduleAccessDecision(m.id, m.path || null, 'restricted').visible;
    if (b) before[d] = (before[d] || 0) + 1;
    if (a) after[d] = (after[d] || 0) + 1;
    if (a && !b) {
      const std = moduleAccessDecision(m.id, m.path || null, 'standard');
      newly.push({ id: m.id, category: d, blocked_at_standard: !std.visible, standard_reason: std.reason });
    }
  }
  const lost = [...entries.values()].filter((m) => visibleUnder(RESTRICTED_ALLOWED_PREFIXES_13_66_0, m)
    && !moduleAccessDecision(m.id, m.path || null, 'restricted').visible).map((m) => m.id);
  const sum = (o) => Object.values(o).reduce((n, v) => n + v, 0);

  return {
    directories: allDirs.map((d) => ({ directory: `modules/${d}/`, module_files_on_disk: onDisk[d] || 0, modules_registered: registered[d] || 0 })),
    prefixes,
    restricted_visible: {
      before_13_66_0: { total: sum(before), by_category: before },
      after_13_67_0: { total: sum(after), by_category: after },
      newly_visible: newly,
      no_longer_visible: lost,
      newly_visible_blocked_at_standard: newly.filter((n) => n.blocked_at_standard).map((n) => n.id),
    },
    scan: { files: snapshot.scan.files.length, truncated: snapshot.scan.truncated, unreadable: snapshot.scan.unreadable.length },
  };
}

/**
 * A1-R1: what the compile's resolver says for one id on this snapshot.
 *
 * @param {object} snapshot
 * @param {string} id
 * @returns {{ id: string, resolved_path: string|null, resolved_path_absolute: string|null, resolved_by: string, file_exists: boolean }}
 */
export function resolveReport(snapshot, id) {
  const r = resolveModulePath(id, { paths: snapshot.paths, manifest: snapshot.merged.manifest });
  return { id, resolved_path: r.resolved_path, resolved_path_absolute: r.resolved_path_absolute, resolved_by: r.resolved_by,
    file_exists: !!r.resolved_path_absolute && existsSync(r.resolved_path_absolute) };
}

function printReport(r, avaDir) {
  console.log(`A2 prefix walk over ${avaDir}modules/ (${r.scan.files} files${r.scan.truncated ? ', TRUNCATED' : ''}, ${r.scan.unreadable} unreadable)`);
  console.log('\nDirectories (module files on disk / modules registered):');
  for (const d of r.directories) console.log(`  ${d.directory.padEnd(34)} ${String(d.module_files_on_disk).padStart(4)} / ${d.modules_registered}`);
  console.log('\nPrefixes:');
  for (const p of r.prefixes) {
    console.log(`  ${p.list.padEnd(18)} ${p.prefix.padEnd(32)} ${p.verdict}${p.near_directories.length ? ` (${p.near_directories.join(', ')})` : ''}`);
  }
  const v = r.restricted_visible;
  console.log(`\nVisible at restricted: ${v.before_13_66_0.total} under 13.66.0's list, ${v.after_13_67_0.total} under this one`);
  for (const d of [...new Set([...Object.keys(v.before_13_66_0.by_category), ...Object.keys(v.after_13_67_0.by_category)])].sort()) {
    const b = v.before_13_66_0.by_category[d] || 0;
    const a = v.after_13_67_0.by_category[d] || 0;
    console.log(`  ${d.padEnd(24)} ${b} -> ${a}${a !== b ? '  CHANGED' : ''}`);
  }
  console.log(`Newly visible: ${v.newly_visible.map((n) => n.id).join(', ') || 'none'}`);
  console.log(`No longer visible: ${v.no_longer_visible.join(', ') || 'none'}`);
  console.log(`Newly visible and blocked at standard (A2-R4): ${v.newly_visible_blocked_at_standard.join(', ') || 'none'}`);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const argv = process.argv.slice(2);
  let out = null;
  const resolveIds = [];
  for (let k = 0; k < argv.length; k++) {
    if (argv[k] === '--json' && argv[k + 1]) out = argv[++k];
    else if (argv[k] === '--resolve' && argv[k + 1]) resolveIds.push(argv[++k]);
    else { console.error(`unknown argument: ${argv[k]}`); process.exit(2); }
  }
  const paths = getModularPaths();
  const snapshot = buildModuleSnapshot(paths);
  const report = prefixWalk(snapshot);
  report.resolved = resolveIds.map((id) => resolveReport(snapshot, id));
  printReport(report, paths.avaDir);
  for (const x of report.resolved) console.log(`\nresolve ${x.id}: ${JSON.stringify(x)}`);
  if (out) writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  process.exit(0);
}
