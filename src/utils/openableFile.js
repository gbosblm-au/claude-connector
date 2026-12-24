// src/utils/openableFile.js  (claude-connector 13.82.0)
// ---------------------------------------------------------------------------
// The files a tool may open by a path the assistant gives it.
//
// data_load and wordpress_upload_media opened any path at all. This process can
// read its own settings (/proc/self/environ), the credential store and the
// skill; the first tool would have put them in a conversation and the second on
// a public web site, and what the assistant asks for can come from a page or a
// message it has just read. They open what they are for: something uploaded,
// something this service made, or an image it downloaded.
// ---------------------------------------------------------------------------

import { statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { downloadsBase } from './downloadLinks.js';
import { resolveContained } from './pathContainment.js';

/** Where image_download saves when IMAGE_DOWNLOAD_DIR is not set (src/tools/imageDownloader.js). */
const IMAGES = resolve( dirname( fileURLToPath( import.meta.url ) ), '../../data/images' );

/** Where such files are. Read at each call, as the directories are set by environment variables. */
export function openableRoots() {
  return [ ...new Set( [
    process.env.USER_DATA_UPLOAD_DIR || '/data/uploads',
    downloadsBase(),
    config.imageDownloadDir || IMAGES,
  ].map( ( d ) => resolve( d ) ) ) ];
}

/**
 * @param {string} path  as given: absolute, or relative to one of the roots
 * @returns {string} the file to open
 * @throws when there is no such file in any of them. The answer is the same whether a file elsewhere exists or not.
 */
export function openableFile( path ) {
  const asked = String( path ?? '' ).trim();
  const roots = openableRoots();
  for ( const root of roots ) {
    const inside = isAbsolute( asked ) ? relative( root, asked ) : asked;
    if ( ! inside || inside.startsWith( '..' ) ) continue;
    const full = resolveContained( root, inside );
    try { if ( full && statSync( full ).isFile() ) return full; } catch { /* not there: the next */ }
  }
  throw new Error( `File not found: ${ asked }. A file can be opened from ${ roots.join( ', ' ) }: upload it, or use a file or image this service made or downloaded.` );
}
