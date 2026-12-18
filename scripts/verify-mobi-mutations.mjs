#!/usr/bin/env node
/**
 * scripts/verify-mobi-mutations.mjs   (claude-connector v13.71.0)
 *
 * The named mutations of MOBI reading in scripts/book_extract.py and the
 * upload route's known types, run through scripts/mutation-verifier.mjs: for
 * each, the claim's probe passes on this tree with at least one test
 * executed, the mutation is applied to a scratch copy (each patched text
 * occurring exactly once), and the same probe must then FAIL.
 *
 * Each mutation re-creates a way a MOBI could be misread: a decompression
 * step wrong, the trailing entries left in, the encoding ignored, the DRM
 * refusal skipped, the parts not split, the KF8 files run together, a
 * misnamed MOBI read as text, an image not found, or the format refused.
 *
 *   node scripts/verify-mobi-mutations.mjs
 *   node scripts/verify-mobi-mutations.mjs C-MOBI-HUFF
 */

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyMutations } from './mutation-verifier.mjs';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );

const T = 'src/tests/book-extract-mobi.test.js';
const BE = 'scripts/book_extract.py';
const SERVER = 'src/server-http.js';

const MUTATIONS = [
  { claim: 'C-MOBI', name: 'a PalmDOC back-reference copies the last byte', test: T, pattern: 'unit by unit',
    edits: [ { file: BE, find: '                out.append(out[-distance])\n', replace: '                out.append(out[-1])\n' } ] },
  { claim: 'C-MOBI', name: 'a PalmDOC space pair loses its space', test: T, pattern: 'unit by unit',
    edits: [ { file: BE, find: '            out.append(0x20)\n            out.append(c ^ 0x80)\n', replace: '            out.append(c ^ 0x80)\n' } ] },
  { claim: 'C-MOBI', name: 'the multibyte entry is not counted', test: T, pattern: 'unit by unit',
    edits: [ { file: BE, find: '        total += (record[size - total - 1] & 0x3) + 1\n', replace: '        total += 0\n' } ] },
  { claim: 'C-MOBI', name: 'a trailing entry\'s size ignores its stop bit', test: T, pattern: 'unit by unit',
    edits: [ { file: BE, find: '            if byte & 0x80 or shift >= 28:\n', replace: '            if shift >= 28:\n' } ] },
  { claim: 'C-MOBI-PALMDOC', name: 'the trailing entries are left on each text record', test: T, pattern: 'C-MOBI-PALMDOC',
    edits: [ { file: BE, find: '            chunk = chunk[:len(chunk) - mobi_trailing_size(chunk, head["extra_flags"])]\n', replace: '            chunk = chunk\n' } ] },
  { claim: 'C-MOBI-PALMDOC', name: 'the text is not split at its page breaks', test: T, pattern: 'C-MOBI-PALMDOC',
    edits: [ { file: BE, find: '        documents = MOBI_PAGEBREAK.split(text)\n', replace: '        documents = [text]\n' } ] },
  { claim: 'C-MOBI-PALMDOC', name: 'a short part is not folded into the part before', test: T, pattern: 'C-MOBI-PALMDOC',
    edits: [ { file: BE, find: '        if sections and len(text) < MIN_CHAPTER_CHARS:\n', replace: '        if False:\n' } ] },
  { claim: 'C-MOBI-PALMDOC', name: 'a MOBI is not dispatched to its reader', test: T, pattern: 'C-MOBI-PALMDOC',
    edits: [ { file: BE, find: '        elif fmt == "mobi":\n            body, meta = extract_mobi(args.path, images)\n', replace: '' } ] },
  { claim: 'C-MOBI-PALMDOC', name: 'the EXTH title is not read (the full name is reported)', test: T, pattern: 'C-MOBI-PALMDOC',
    edits: [ { file: BE, find: '            if kind == MOBI_EXTH_UPDATED_TITLE and value:\n', replace: '            if False:\n' } ] },
  { claim: 'C-MOBI-PALMDOC', name: 'the EXTH author is not read', test: T, pattern: 'C-MOBI-PALMDOC',
    edits: [ { file: BE, find: '            elif kind == MOBI_EXTH_AUTHOR and value and not head["author"]:\n', replace: '            elif False:\n' } ] },
  { claim: 'C-MOBI-HUFF', name: 'a compressed phrase is never expanded', test: T, pattern: 'C-MOBI-HUFF',
    edits: [ { file: BE, find: '                    entry[0] = self.unpack(entry[0])\n', replace: '                    entry[0] = entry[0]\n' } ] },
  { claim: 'C-MOBI-HUFF', name: 'codes longer than the first table are not followed', test: T, pattern: 'C-MOBI-HUFF',
    edits: [ { file: BE, find: '                    while codelen < 32 and code < self.mincode[codelen]:\n', replace: '                    while False:\n' } ] },
  { claim: 'C-MOBI-CP1252', name: 'the header\'s text encoding is ignored', test: T, pattern: 'C-MOBI-CP1252',
    edits: [ { file: BE, find: '    codec = MOBI_ENCODINGS.get(head["encoding"], "cp1252")\n', replace: '    codec = "utf-8"\n' } ] },
  { claim: 'C-MOBI-DRM', name: 'an encrypted MOBI is decoded anyway', test: T, pattern: 'C-MOBI-DRM',
    edits: [ { file: BE, find: '    if head["encryption"]:\n', replace: '    if False:\n' } ] },
  { claim: 'C-MOBI-KF8', name: 'a KF8 file is not split where each HTML file opens', test: T, pattern: 'C-MOBI-KF8',
    edits: [ { file: BE, find: '        starts = [m.start() for m in KF8_FILE_START.finditer(text)]\n', replace: '        starts = [0]\n' } ] },
  { claim: 'C-MOBI-KF8', name: 'the title runs into the first word (no boundary after </head>)', test: T, pattern: 'C-MOBI-KF8',
    edits: [ { file: BE, find: '        markup = HEAD_END.sub(lambda m: m.group(0) + "\\n\\n", markup)\n', replace: '        markup = markup\n' } ] },
  { claim: 'C-MOBI-TEXTREAD', name: 'a MOBI under another name is not known by its content', test: T, pattern: 'C-MOBI-TEXTREAD',
    edits: [ { file: BE, find: '        elif signature[60:68] in MOBI_PDB_TYPES:\n            fmt = "mobi"\n', replace: '' } ] },
  { claim: 'C-MOBI-TEXTREAD', name: 'a TEXtREAd with a <body> is read as plain text', test: T, pattern: 'C-MOBI-TEXTREAD',
    edits: [ { file: BE, find: '    if not head["mobi"] and not MOBI_MARKUP.search(text):\n', replace: '    if not head["mobi"]:\n' } ] },
  { claim: 'C-MOBI-TEXTREAD', name: 'a plain TEXtREAd is read as markup', test: T, pattern: 'C-MOBI-TEXTREAD',
    edits: [ { file: BE, find: '    if not head["mobi"] and not MOBI_MARKUP.search(text):\n', replace: '    if False:\n' } ] },
  { claim: 'C-MOBI-DAMAGE', name: 'a record outside the file is read anyway', test: T, pattern: 'C-MOBI-DAMAGE',
    edits: [ { file: BE, find: '        if start < table_end or start > end or end > len(data):\n', replace: '        if False:\n' } ] },
  { claim: 'C-MOBI-DAMAGE', name: 'a HUFF record without its header is read anyway', test: T, pattern: 'C-MOBI-DAMAGE',
    edits: [ { file: BE, find: '        if huff[0:8] != b"HUFF\\x00\\x00\\x00\\x18":\n', replace: '        if False:\n' } ] },
  { claim: 'C-MOBI-IMAGES', name: 'a recindex image is not named', test: T, pattern: 'are placed where their tags stood',
    edits: [ { file: BE, find: '            index = int(attrs["recindex"].strip())\n', replace: '            index = None\n' } ] },
  // The replacement changes the line's length on purpose. A same-length edit
  // ("32" to "10") written within a second of the control run leaves Python's
  // bytecode cache valid (it checks the source's size and its mtime in whole
  // seconds), so the probe ran the unmutated code and the mutation read green.
  { claim: 'C-MOBI-IMAGES', name: 'kindle:embed is read in base 10', test: T, pattern: 'is not an image reads as asset_missing',
    edits: [ { file: BE, find: '                index = int(embed.group(1), 32)\n', replace: '                index = int(embed.group(1))\n' } ] },
  { claim: 'C-MOBI-IMAGES', name: 'a record that is not an image is named as one', test: T, pattern: 'are placed where their tags stood',
    edits: [ { file: BE, find: '        if not self.first or self.first == 0xFFFFFFFF or index < 1:\n', replace: '        if True:\n' } ] },
  { claim: 'C-MOBI-CONTRACT', name: '--format mobi is refused by the argument parser', test: T, pattern: 'C-MOBI-CONTRACT',
    edits: [ { file: BE, find: 'choices=["pdf", "epub", "mobi", "txt", "paste"]', replace: 'choices=["pdf", "epub", "txt", "paste"]' } ] },
  { claim: 'C-MOBI-UPLOAD', name: '.mobi is not a known upload type', test: T, pattern: 'C-MOBI-UPLOAD',
    edits: [ { file: SERVER, find: "  '.rtf', '.epub', '.mobi',", replace: "  '.rtf', '.epub'," } ] },
];

const only = process.argv[ 2 ] || null;
const code = verifyMutations( {
  root:          ROOT,
  mutations:     MUTATIONS,
  defaultTest:   T,
  scratchPrefix: 'mobi-mutations-',
  only,
} );
const claims = new Set( MUTATIONS.map( ( m ) => m.claim ) );
console.log( `${ MUTATIONS.length } named mutations over ${ claims.size } claims (MOBI reading, connector v13.71.0).` );
process.exit( code );
