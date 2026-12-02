#!/usr/bin/env node
// scripts/verify-wo-2026-12-01-04-mutations.mjs   (connector v13.49.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-01-04 L1 and Amendment 1 criteria 5 and 6: every pin in
// src/tests/wo-2026-12-01-04-log-and-budget.test.js shown able to fail. The
// harness is verify-wo-2026-12-01-01-mutations.mjs's: a sandbox copy, a
// control run that must pass with no skip, the mutation, a parse check
// (node --check; a syntax error is INVALID, not red), the same tests, at least
// one failure required, and the file restored. 13.49.0 returns skill_compile
// to 13.47.0, so the A5 and A6 mutations reintroduce, into that unchanged
// code, the behaviours the pins exclude.
//
// Usage: node scripts/verify-wo-2026-12-01-04-mutations.mjs [name filter]
// ---------------------------------------------------------------------------

import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const WO = 'src/tests/wo-2026-12-01-04-log-and-budget.test.js';
const SM = 'src/tools/skill-modular.js';
const LG = 'src/utils/logger.js';
const SH = 'src/server-http.js';

/** { name, file, find, replace, test, tests (name pattern), extra? } */
const MUTATIONS = [
  // Amendment 1 criterion 5
  { name: 'A5: over the token cap the largest optional module is demoted', file: SM, test: WO, tests: 'dispatched whole',
    find: '  // Separate meta-self-check (always last)',
    replace: "  if (estimateCompiledTokens(survivingIds) > 0 && survivingIds.includes('cooking') && (manifest.budget || {}).max_compiled_tokens) survivingIds = survivingIds.filter(id => id !== 'cooking');\n  // Separate meta-self-check (always last)",
    append: "\nfunction estimateCompiledTokens(ids) { return ids.length; }\n" },
  { name: 'A5: a token-side stage is named in the compile source', file: SM, test: WO, tests: 'no token-side demotion stage',
    find: '  // Separate meta-self-check (always last)', replace: "  const tokenStage = 'token_budget';\n  // Separate meta-self-check (always last)" },
  // Amendment 1 criterion 6
  { name: 'A6: the core reserve is not subtracted', file: SM, test: WO, tests: 'maxLines - coreLines - lane|the reserve decides',
    find: 'specialistLines: maxLines - coreLines - lane, problem };', replace: 'specialistLines: maxLines - lane, problem };' },
  { name: 'A6: the lane is not subtracted', file: SM, test: WO, tests: 'maxLines - coreLines - lane',
    find: 'specialistLines: maxLines - coreLines - lane, problem };', replace: 'specialistLines: maxLines - coreLines, problem };' },
  // L1
  { name: 'L1: info goes to stderr under HTTP', file: LG, test: WO, tests: 'no \\[INFO\\] line',
    find: 'return (LEVELS[level] ?? LEVELS.error) >= LEVELS.warn ? "stderr" : "stdout";', replace: 'return "stderr";' },
  { name: 'L1: warn goes to stdout under HTTP', file: LG, test: WO, tests: 'transportFor and streamFor',
    find: '>= LEVELS.warn ? "stderr" : "stdout";', replace: '>= LEVELS.error ? "stderr" : "stdout";' },
  { name: 'L1: stdio writes info to stdout (corrupting the protocol)', file: LG, test: WO, tests: 'transportFor and streamFor',
    find: '  if (t !== "http") return "stderr";\n', replace: '' },
  { name: 'L1: the HTTP server does not set its transport', file: SH, test: WO, tests: 'sets its transport at start',
    find: 'setLogTransport("http");', replace: '' },
  { name: 'L1: the transport is detected from any entry', file: LG, test: WO, tests: 'transportFor and streamFor',
    find: 'return /(^|[\\\\/])server-http\\.js$/.test(String(entry || "")) ? "http" : "stdio";', replace: 'return "http";' },
];

function run( dir, testFile, pattern ) {
  const r = spawnSync( process.execPath, [ '--test', `--test-name-pattern=${ pattern }`, testFile ], { cwd: dir, encoding: 'utf8', env: process.env } );
  const out = ( r.stdout || '' ) + ( r.stderr || '' );
  const num = ( k ) => { const m = out.match( new RegExp( `^# ${ k } (\\d+)`, 'm' ) ); return m ? Number( m[ 1 ] ) : 0; };
  return { pass: num( 'pass' ), fail: num( 'fail' ), skipped: num( 'skipped' ), out };
}

const filter = process.argv[ 2 ] ? new RegExp( process.argv[ 2 ], 'i' ) : null;
const box = mkdtempSync( join( tmpdir(), 'wo120104-mut-' ) );
cpSync( join( ROOT, 'src' ), join( box, 'src' ), { recursive: true } );
cpSync( join( ROOT, 'scripts' ), join( box, 'scripts' ), { recursive: true } );
cpSync( join( ROOT, 'package.json' ), join( box, 'package.json' ) );
if ( existsSync( join( ROOT, 'node_modules' ) ) ) symlinkSync( realpathSync( join( ROOT, 'node_modules' ) ), join( box, 'node_modules' ) );

let red = 0;
let failures = 0;
const list = MUTATIONS.filter( ( m ) => ! filter || filter.test( m.name ) );
try {
  for ( const mu of list ) {
    const control = run( box, mu.test, mu.tests );
    if ( control.fail || ! control.pass || control.skipped ) {
      console.log( `FAIL  control  ${ mu.name }  (pass ${ control.pass }, fail ${ control.fail }, skipped ${ control.skipped })` );
      failures += 1;
      continue;
    }
    const target = join( box, mu.file );
    const original = readFileSync( target, 'utf8' );
    try {
      const eol = original.includes( '\r\n' ) ? '\r\n' : '\n';
      const find = mu.find.split( '\n' ).join( eol );
      if ( original.split( find ).length !== 2 ) { console.log( `FAIL  not-applied  ${ mu.name }  (${ mu.file }: the find text does not occur exactly once)` ); failures += 1; continue; }
      let mutated = original.replace( find, () => mu.replace.split( '\n' ).join( eol ) );
      let extraMissing = false;
      for ( const x of mu.extra || [] ) {
        const xf = x.find.split( '\n' ).join( eol );
        if ( mutated.split( xf ).length !== 2 ) { extraMissing = true; break; }
        mutated = mutated.replace( xf, () => x.replace.split( '\n' ).join( eol ) );
      }
      if ( extraMissing ) { console.log( `FAIL  not-applied  ${ mu.name }  (${ mu.file }: an extra find text does not occur exactly once)` ); failures += 1; continue; }
      writeFileSync( target, mutated + ( mu.append ? mu.append.split( '\n' ).join( eol ) : '' ) );
      const parse = spawnSync( process.execPath, [ '--check', target ], { encoding: 'utf8' } );
      if ( 0 !== parse.status ) { console.log( `FAIL  INVALID  ${ mu.name }  (the mutated ${ mu.file } does not compile)` ); failures += 1; continue; }
      const m = run( box, mu.test, mu.tests );
      if ( m.fail > 0 ) { red += 1; console.log( `red   ${ mu.name }  (control pass ${ control.pass }; mutated fail ${ m.fail })` ); }
      else { failures += 1; console.log( `FAIL  SURVIVED  ${ mu.name }  (mutated pass ${ m.pass }, fail ${ m.fail })` ); }
    } finally {
      writeFileSync( target, original );
    }
  }
} finally {
  rmSync( box, { recursive: true, force: true } );
}
console.log( `${ red } of ${ list.length } red` );
process.exit( failures ? 1 : 0 );
