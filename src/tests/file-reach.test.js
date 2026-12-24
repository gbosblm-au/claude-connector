// src/tests/file-reach.test.js  (claude-connector 13.82.0)
//
// What this service's own keys can be read by. Two tools opened any path they
// were given, and a script could read its parent's settings. What the assistant
// asks for can come from a page or a message it has just read, so neither may.
//
// WRITES: a temporary directory under os.tmpdir(), removed in after().

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import ExcelJS from 'exceljs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const DIR = mkdtempSync( join( tmpdir(), 'file-reach-' ) );
const at = ( ...p ) => join( DIR, ...p );
for ( const d of [ 'uploads', 'downloads', 'images', 'scripts', 'secret', 'skill' ] ) mkdirSync( at( d ) );
Object.assign( process.env, { USER_DATA_UPLOAD_DIR: at( 'uploads' ), DOWNLOADS_DIR: at( 'downloads' ), IMAGE_DOWNLOAD_DIR: at( 'images' ), SCRIPTS_DIR: at( 'scripts' ), MCP_API_KEY: 'file-reach-key-that-is-not-real', SKILL_FILE_PATH: at( 'skill', 'SKILL.md' ) } );
after( () => rmSync( DIR, { recursive: true, force: true } ) );

const { handleDataLoad, handleDataPreview } = await import( '../tools-stats/dataManagement.js' );
const { handleWpUploadMedia } = await import( '../tools/wordpressMedia.js' );
const { handleScriptExecute } = await import( '../tools/script-execute.js' );
const { openableFile } = await import( '../utils/openableFile.js' );

writeFileSync( at( 'secret', 'key.csv' ), 'a,b\nTOPSECRET,2\n' );
writeFileSync( at( 'uploads', 'sales.csv' ), '\ufeffmonth,total\nJan,10\nFeb,20\n' );
symlinkSync( at( 'secret', 'key.csv' ), at( 'uploads', 'link.csv' ) );
mkdirSync( at( 'uploads_other' ) ); writeFileSync( at( 'uploads_other', 'x.csv' ), 'a\nTOPSECRET\n' );

const OUTSIDE = [ '/proc/self/environ', `/proc/${ process.pid }/environ`, '/etc/passwd', at( 'secret', 'key.csv' ), at( 'uploads', '..', 'secret', 'key.csv' ), '../secret/key.csv', at( 'uploads', 'link.csv' ), at( 'uploads_other', 'x.csv' ), at( 'uploads' ), '', '.', 'src/config.js' ];

test( 'data_load opens an upload and a file this service made, and nothing else on the server', async () => {
  for ( const file_path of OUTSIDE ) await assert.rejects( handleDataLoad( { name: 'x', file_path, format: 'csv', has_header: false } ), /File not found|is required/, file_path );
  await handleDataLoad( { name: 'sales', file_path: at( 'uploads', 'sales.csv' ) } );
  const shown = JSON.stringify( await handleDataPreview( { dataset: 'sales' } ) );
  assert.match( shown, /Feb/ );
  assert.match( shown, /month/ );
  assert.doesNotMatch( shown, /\ufeff/, 'the mark a spreadsheet puts at the start of a file is not part of the first column\'s name' );
  await handleDataLoad( { name: 'short', file_path: 'sales.csv' } );
} );
test( 'data_load still reads a workbook', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet( 'Q1' );
  ws.addRows( [ [ 'region', 'total' ], [ 'NSW', 12.5 ], [ 'VIC', 7 ] ] );
  await wb.xlsx.writeFile( at( 'downloads', 'book.xlsx' ) );
  await handleDataLoad( { name: 'book', file_path: at( 'downloads', 'book.xlsx' ) } );
  assert.match( JSON.stringify( await handleDataPreview( { dataset: 'book' } ) ), /NSW.*12\.5/ );
  await assert.rejects( handleDataLoad( { name: 'x', file_path: '/etc/passwd', format: 'excel' } ), /File not found/ );
} );
test( 'wordpress_upload_media publishes nothing but those files', async () => {
  for ( const file_path of OUTSIDE.filter( Boolean ) ) await assert.rejects( handleWpUploadMedia( { file_path } ), /File not found/, file_path );
  writeFileSync( at( 'images', 'a.png' ), 'x' );
  assert.equal( openableFile( at( 'images', 'a.png' ) ), at( 'images', 'a.png' ) );
  // Past the check, it stops for want of a WordPress to send to.
  await assert.rejects( handleWpUploadMedia( { file_path: at( 'images', 'a.png' ) } ), ( e ) => ! /File not found/.test( e.message ) );
} );

const python = spawnSync( 'python3', [ '--version' ] ).status === 0;
test( 'a script cannot read the settings or memory of the service that runs it', { skip: python ? false : 'python3 is not installed' }, async () => {
  const run = async ( name, body ) => { writeFileSync( at( 'scripts', name ), body ); return handleScriptExecute( { script_path: name, args: [] } ); };
  const tries = {
    'opened.py': 'import os\nprint(open("/proc/%d/environ" % os.getppid(), "rb").read())',
    'by_link.py': 'import os,tempfile\nd=tempfile.mkdtemp()\nos.symlink("/proc/%d" % os.getppid(), d + "/p")\nprint(open(d + "/p/environ", "rb").read())',
    'low_level.py': 'import os\nf=os.open("/proc/%d/environ" % os.getppid(), os.O_RDONLY)\nprint(os.read(f, 100000))',
    'memory.py': 'import os\nprint(open("/proc/%d/maps" % os.getppid()).read())\nprint("KEYLESS")',
    'child.py': 'import os,subprocess\nprint(subprocess.run(["cat", "/proc/%d/environ" % os.getppid()], capture_output=True).stdout)',
    'shell.py': 'import os\nprint(os.popen("cat /proc/%d/environ" % os.getppid()).read())',
    'every.py': 'import os\nos.system("cat /proc/[0-9]*/environ")',
  };
  for ( const [ name, body ] of Object.entries( tries ) ) {
    const r = await run( name, body );
    assert.doesNotMatch( JSON.stringify( r ), /file-reach-key|KEYLESS/, name );
    assert.match( `${ r.stderr } ${ r.error }`, /process_secrets/, `${ name }: ${ JSON.stringify( r ).slice( 0, 400 ) }` );
  }
  const own = await run( 'own.py', 'import os\nprint(len(open("/proc/self/environ").read()) > 0, open("/proc/%d/stat" % os.getppid()).read()[:1] != "", open("/proc/meminfo").read()[:8], os.environ.get("MCP_API_KEY"))' );
  assert.match( own.stdout, /^True True MemTotal None/, JSON.stringify( own ).slice( 0, 400 ) );
} );
test( 'in the image, node can be run and not read, so the kernel refuses it too', () => {
  const lines = readFileSync( join( ROOT, 'Dockerfile' ), 'utf8' ).split( '\n' ).filter( ( l ) => ! l.startsWith( '#' ) );
  const lock = lines.findIndex( ( l ) => l === 'RUN chmod 0711 "$(readlink -f "$(command -v node)")"' );
  const user = lines.findIndex( ( l ) => l === 'USER mcp' );
  assert.ok( lock > 0 && user > lock, 'while still root, and before the service starts' );
} );
