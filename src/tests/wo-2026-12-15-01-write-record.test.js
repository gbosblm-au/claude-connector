// src/tests/wo-2026-12-15-01-write-record.test.js  (claude-connector 13.70.0)
// ---------------------------------------------------------------------------
// WORK-ORDER-2026-12-15-01 Amendment 2 Part E, MW2, with Brian's ruling
// "Restore four, post-hoc record": module_write and reference_write are on
// the model's path again (Gateway 2.440.0), and what Brian verifies after a
// write lands is the record the write returns: where it landed, the file
// before and after (sha256 and bytes), the line counts, the WordPress backup,
// and for a module the registration and the mutation ledger.
//
// Drives the real handlers against a throwaway volume, as
// src/tests/module-ledger.test.js does.
// ---------------------------------------------------------------------------

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = mkdtempSync( join( tmpdir(), 'mw2-record-' ) );
const SKILL = join( ROOT, 'skill' );
const AVA = join( SKILL, 'ava' );
process.env.SKILL_FILE_PATH = join( SKILL, 'SKILL.md' );
process.env.TS_CLIENT_MODE = 'owner';
process.env.WP_SKILL_URL = '';
process.env.WP_SKILL_KEY = '';

const SC = await import( '../tools/skill-content.js' );

const sha = ( s ) => createHash( 'sha256' ).update( s ).digest( 'hex' );
const bytes = ( s ) => Buffer.byteLength( s, 'utf8' );
const body = ( r ) => JSON.parse( r.content[ 0 ].text );

describe( 'MW2: the record a write is verified by', () => {
  before( () => {
    for ( const d of [ 'modules/meta', 'references/manifest', 'references/improvement' ] ) mkdirSync( join( AVA, d ), { recursive: true } );
    writeFileSync( join( AVA, 'MANIFEST.json' ), JSON.stringify( { modules: [] } ) );
    writeFileSync( join( AVA, 'DISPATCH_RULES.json' ), JSON.stringify( { learned_linkages: { rules: [] } } ) );
  } );
  after( () => rmSync( ROOT, { recursive: true, force: true } ) );

  test( 'module_write: a create records no before, the after hash and bytes, the lines, the backup and the registration', async () => {
    const v1 = '# Record probe\nAbout widgets and their care.\n';
    const r = body( await SC.handleModuleWrite( { file: 'meta/record-probe.md', content: v1, change_note: 'first draft' }, { tenant_id: 't1', user_id: 7 } ) );
    assert.equal( r.success, true, JSON.stringify( r ) );
    const w = r.write_record;
    assert.equal( w.action, 'created' );
    assert.equal( w.resolved_path, r.resolved_path );
    assert.equal( w.before_sha256, null );
    assert.equal( w.before_bytes, null );
    assert.equal( w.before_lines, null );
    assert.equal( w.after_sha256, sha( v1 ) );
    assert.equal( w.after_bytes, bytes( v1 ) );
    assert.equal( w.after_lines, v1.split( '\n' ).length );
    assert.deepEqual( w.wp_backup, r.wp_backup );
    assert.equal( typeof w.registration.registered, 'boolean' );
    assert.equal( w.ledger_recorded, true );
    assert.equal( sha( readFileSync( w.resolved_path, 'utf8' ) ), w.after_sha256, 'the record names the bytes on disk' );
  } );

  test( 'module_write: an overwrite records the file it replaced', async () => {
    // Its own file, so the test stands alone when run by name.
    const v1 = '# Overwrite probe\nAbout gadgets and their care.\n';
    const v2 = '# Overwrite probe\nAbout gadgets, their care\nand their feeding.\n';
    const r0 = body( await SC.handleModuleWrite( { file: 'meta/overwrite-probe.md', content: v1, change_note: 'first draft' } ) );
    assert.equal( r0.success, true, JSON.stringify( r0 ) );
    const r = body( await SC.handleModuleWrite( { file: 'meta/overwrite-probe.md', content: v2, change_note: 'add feeding', force: true } ) );
    assert.equal( r.success, true, JSON.stringify( r ) );
    const w = r.write_record;
    assert.equal( w.action, 'overwritten' );
    assert.equal( w.before_sha256, sha( v1 ) );
    assert.equal( w.before_bytes, bytes( v1 ) );
    assert.equal( w.before_lines, v1.split( '\n' ).length );
    assert.equal( w.after_sha256, sha( v2 ) );
    assert.equal( w.after_lines, v2.split( '\n' ).length );
  } );

  test( 'reference_write: the work-order chain is filed with before and after hashes', async () => {
    const a = '# WORK-ORDER-2026-12-15-01 Amendment 2\n\nFiled.\n';
    const r1 = body( await SC.handleReferenceWrite( { filename: 'improvement/wo-2026-12-15-01-amendment-2.md', content: a } ) );
    assert.equal( r1.success, true, JSON.stringify( r1 ) );
    assert.equal( r1.action, 'created' );
    assert.equal( r1.before_sha256, null );
    assert.equal( r1.after_sha256, sha( a ) );
    assert.equal( r1.after_bytes, bytes( a ) );
    assert.equal( r1.resolved_path, r1.path );
    const b = `${ a }Amended.\n`;
    const r2 = body( await SC.handleReferenceWrite( { filename: 'improvement/wo-2026-12-15-01-amendment-2.md', content: b } ) );
    assert.equal( r2.action, 'updated' );
    assert.equal( r2.before_sha256, sha( a ) );
    assert.equal( r2.before_bytes, bytes( a ) );
    assert.equal( r2.after_sha256, sha( b ) );
  } );
} );
