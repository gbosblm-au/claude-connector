#!/usr/bin/env python3
"""Fixture books for src/tests/book-extract-mobi.test.js (connector v13.71.0).

Writes into the directory named by argv[1]. Every book is built here, from
nothing, with the standard library alone, so the MOBI tests never depend on a
file that is not in the repo:

    palmdoc.mobi          BOOKMOBI version 6, UTF-8, PalmDOC compressed with
                          back-references and space pairs, extra-data flags 3
                          (a multibyte entry and one trailing entry on every
                          text record), EXTH title and author, three page-break
                          parts of which the second is short (it folds into the
                          first), accented and non-Latin text, and one PNG
                          image record named by recindex with publisher alt
                          text
    cp1252.mobi           uncompressed, Windows-1252, no extra-data flags
    huff.mobi             the palmdoc.mobi text, HUFF/CDIC compressed: 8-bit
                          and 16-bit codes, two CDIC records, and phrases that
                          are themselves compressed (expanded on first use)
    drm.mobi              palmdoc.mobi with encryption type 2
    kf8.mobi              BOOKMOBI version 8 (KF8 only): two HTML files, each
                          opening with <html>, and an image named by
                          kindle:embed
    textread.txt          a plain PalmDOC (TEXtREAd) of plain text with chapter
                          headings, named .txt: a MOBI by its content
    textread_markup.mobi  a TEXtREAd whose text is markup with a <body> and
                          page breaks: read as markup
    damaged.mobi          a record table whose last offset lies past the end
    huff_bad.mobi         huff.mobi with its HUFF record's header broken

The HUFF/CDIC encoder here exists only to make huff.mobi. It is not evidence
that the decoder reads real files: that was checked against a real
HUFF/CDIC-compressed book and the uncompressed copy of the same book (see
DELIVERY-v13.71.0.json).
"""

import os
import struct
import sys
import zlib

PARAGRAPH = ("The lamplighter came along the quay at dusk, and every lamp he "
             "touched answered him with a small yellow flame. Café owners "
             "pulled in their chairs, and the harbour smelled of tar, rope "
             "and the sea. ")

PART_ONE = ("<h2>Chapter One: The Quay</h2>"
            + "".join("<p>%s</p>" % (PARAGRAPH * 2) for _ in range(4))
            + '<p>Ἐν ἀρχῇ ἦν ὁ λόγος, and naïve façades \u2014 日本語のテキスト.</p>'
            + '<p><img recindex="00001" alt="A lighthouse at dusk"/></p>'
            + "<p>%s</p>" % PARAGRAPH)
PART_TWO = "<p>A short interlude.</p>"
PART_THREE = ("<h2>Chapter Two: The Tide</h2>"
              + "".join("<p>%s</p>" % (PARAGRAPH * 2) for _ in range(4)))
MARKUP = ("<html><head><guide></guide></head><body>"
          + PART_ONE + "<mbp:pagebreak/>" + PART_TWO + "<mbp:pagebreak/>"
          + PART_THREE + "</body></html>")

CP1252_MARKUP = ("<html><body><h2>Chapter One</h2>"
                 + "".join("<p>Résumé of the café at the harbour, said the "
                           "naïve clerk, and the tide came in. %s</p>" % PARAGRAPH
                           for _ in range(6))
                 + "<mbp:pagebreak/><h2>Chapter Two</h2>"
                 + "".join("<p>The second chapter begins where the tide turned. %s</p>" % PARAGRAPH
                           for _ in range(6))
                 + "</body></html>")

KF8_FILES = [
    ("<html><head><title>Part A</title></head><body aid=\"0\">"
     + "".join("<p>%s</p>" % (PARAGRAPH * 2) for _ in range(4))
     + '<p><img src="kindle:embed:0001?mime=image/png" alt="A harbour chart"/></p>'
     + "</body></html>"),
    ("<html><head><title>Part B</title></head><body aid=\"1\">"
     + "".join("<p>The second file holds the second chapter. %s</p>" % PARAGRAPH for _ in range(6))
     + "</body></html>"),
]

TEXTREAD_TEXT = "\n\n".join(
    ["CHAPTER I\n\n" + (PARAGRAPH * 14).replace("é", "e"),
     "CHAPTER II\n\n" + (PARAGRAPH * 14).replace("é", "e"),
     "CHAPTER III\n\n" + (PARAGRAPH * 14).replace("é", "e")])

RECORD_TEXT = 4096
# Text is cut into records of this many bytes, smaller than the 4096 a real
# file uses, so every book here has several text records and the trailing
# entries and the cut between records are exercised more than once.
FIXTURE_RECORD_BYTES = 1000


def png_1x1():
    """A valid 1x1 PNG, built with zlib (no Pillow)."""
    def chunk(kind, body):
        return (struct.pack(">L", len(body)) + kind + body
                + struct.pack(">L", zlib.crc32(kind + body) & 0xFFFFFFFF))
    ihdr = struct.pack(">LLBBBBB", 1, 1, 8, 2, 0, 0, 0)
    idat = zlib.compress(b"\x00\xff\x80\x00")
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def palmdoc_compress(data):
    """A greedy PalmDOC compressor: back-references of 3 to 10 bytes within
    2047, space pairs, and literal runs."""
    out = bytearray()
    i, n = 0, len(data)
    while i < n:
        best_len, best_dist = 0, 0
        for dist in range(1, min(i, 2047) + 1):
            length = 0
            while length < 10 and i + length < n and data[i + length - dist] == data[i + length]:
                length += 1
            if length > best_len:
                best_len, best_dist = length, dist
        if best_len >= 3:
            pair = 0x8000 | (best_dist << 3) | (best_len - 3)
            out += struct.pack(">H", pair)
            i += best_len
            continue
        c = data[i]
        if c == 0x20 and i + 1 < n and 0x40 <= data[i + 1] <= 0x7F:
            out.append(data[i + 1] ^ 0x80)
            i += 2
            continue
        if c == 0 or 0x09 <= c <= 0x7F:
            out.append(c)
            i += 1
            continue
        run = bytearray()
        while i < n and len(run) < 8 and not (data[i] == 0 or 0x09 <= data[i] <= 0x7F):
            run.append(data[i])
            i += 1
        out.append(len(run))
        out += run
    return bytes(out)


class HuffEncoder:
    """Builds HUFF and CDIC records the decoder reads, and encodes with them.

    Codes of 8 bits (first byte 0x01 to 0xFF) are single bytes; codes of 16
    bits (first byte 0x00) are words. Some word phrases are stored
    compressed, so the decoder must expand them on first use."""

    WORDS = [b"the ", b"and ", b"lamp", b" of ", b"ing ", b"harbour", b". ", b", "]

    def __init__(self):
        self.phrases = []
        for k in range(256):
            if k < len(self.WORDS):
                self.phrases.append((self.WORDS[k], k % 2 == 0))
            else:
                self.phrases.append((b"", True))
        for b in range(1, 256):
            self.phrases.append((bytes([b]), True))
        stored = []
        for text, literal in self.phrases:
            stored.append((text if literal else self.encode_bytes(text, words=False), literal))
        self.stored = stored

    def code_for_byte(self, b):
        return bytes([256 - b])

    def code_for_word(self, k):
        return bytes([0, 255 - k])

    def encode_bytes(self, data, words=True):
        out = bytearray()
        i = 0
        while i < len(data):
            if words:
                hit = next((k for k, w in enumerate(self.WORDS) if data.startswith(w, i)), None)
                if hit is not None:
                    out += self.code_for_word(hit)
                    i += len(self.WORDS[hit])
                    continue
            if data[i] == 0:
                raise ValueError("NUL cannot be encoded by this fixture")
            out += self.code_for_byte(data[i])
            i += 1
        return bytes(out)

    def huff_record(self):
        table1 = []
        for prefix in range(256):
            if prefix == 0:
                table1.append((0 << 8) | 0x00 | 9)
            else:
                table1.append((511 << 8) | 0x80 | 8)
        table2 = []
        for length in range(1, 33):
            if length == 16:
                table2 += [0, 0xFF]
            else:
                table2 += [(1 << length) - 1 if length < 32 else 0xFFFFFFFF, 0]
        head = b"HUFF" + struct.pack(">LLL", 0x18, 24, 24 + 1024) + b"\x00" * 8
        return head + struct.pack(">256L", *table1) + struct.pack(">64L", *table2)

    def cdic_records(self, bits=8):
        records = []
        total = len(self.stored)
        for start in range(0, total, 1 << bits):
            group = self.stored[start:start + (1 << bits)]
            offsets, body = [], bytearray()
            base = 2 * len(group)
            for text, literal in group:
                offsets.append(base + len(body))
                body += struct.pack(">H", len(text) | (0x8000 if literal else 0)) + text
            records.append(b"CDIC" + struct.pack(">LLL", 0x10, total, bits)
                           + struct.pack(">%dH" % len(group), *offsets) + bytes(body))
        return records


def split_records(data, size=FIXTURE_RECORD_BYTES, utf8=False):
    """Text into records of at most `size` bytes, never inside a UTF-8 character."""
    out, i = [], 0
    while i < len(data):
        j = min(i + size, len(data))
        if utf8:
            while j < len(data) and (data[j] & 0xC0) == 0x80:
                j -= 1
        out.append(data[i:j])
        i = j
    return out


def trailing(flags):
    """The trailing bytes a text record carries for these extra-data flags:
    a three-byte entry for bit 1, and a multibyte entry (size byte, count 0)
    for bit 0, which stands before the other entries."""
    tail = b""
    if flags & 1:
        tail += b"\x00"
    if flags & 2:
        tail += b"\xaa\xbb\x83"
    return tail


def record0(*, compression, text_length, text_records, encryption=0, encoding=65001,
            version=6, first_image=0xFFFFFFFF, huff_offset=0, huff_count=0,
            extra_flags=0, title="", author=""):
    palm = struct.pack(">HHLHHHH", compression, 0, text_length, text_records,
                       RECORD_TEXT, encryption, 0)
    header_length = 232
    exth_items = []
    if title:
        exth_items.append((503, title.encode("utf-8" if encoding == 65001 else "cp1252")))
    if author:
        exth_items.append((100, author.encode("utf-8" if encoding == 65001 else "cp1252")))
    exth = b""
    if exth_items:
        body = b"".join(struct.pack(">LL", k, 8 + len(v)) + v for k, v in exth_items)
        exth = b"EXTH" + struct.pack(">LL", 12 + len(body), len(exth_items)) + body
        exth += b"\x00" * ((4 - len(exth) % 4) % 4)
    # The full name differs from the EXTH title (upper case), so a reader that
    # skipped EXTH would report the full name instead.
    full_name = (title or "Untitled").upper().encode("utf-8" if encoding == 65001 else "cp1252")
    name_offset = 16 + header_length + len(exth)
    mobi = bytearray(header_length)
    mobi[0:4] = b"MOBI"
    struct.pack_into(">LLLLL", mobi, 4, header_length, 2, encoding, 0x1234, version)
    struct.pack_into(">LL", mobi, 0x54 - 16, name_offset, len(full_name))
    struct.pack_into(">L", mobi, 0x6C - 16, first_image)
    struct.pack_into(">LL", mobi, 0x70 - 16, huff_offset, huff_count)
    struct.pack_into(">L", mobi, 0x80 - 16, 0x40 if exth else 0)
    struct.pack_into(">H", mobi, 0xF2 - 16, extra_flags)
    return palm + bytes(mobi) + exth + full_name + b"\x00\x00"


def textread_record0(text_length, text_records, compression=2):
    return struct.pack(">HHLHHHH", compression, 0, text_length, text_records, RECORD_TEXT, 0, 0)


def pdb(name, kind, records):
    count = len(records)
    header = bytearray(78)
    header[0:len(name)] = name[:31]
    header[60:68] = kind
    struct.pack_into(">H", header, 76, count)
    offset = 78 + 8 * count + 2
    table = bytearray()
    offsets = []
    for rec in records:
        offsets.append(offset)
        offset += len(rec)
    for k, off in enumerate(offsets):
        table += struct.pack(">LBBH", off, 0, 0, k)
    return bytes(header) + bytes(table) + b"\x00\x00" + b"".join(records)


def book(text_bytes, *, compress, flags, encoding, version=6, images=(), title="", author="",
         encryption=0, kind=b"BOOKMOBI", huff=None):
    parts = split_records(text_bytes, utf8=(encoding == 65001))
    text_records = []
    for part in parts:
        body = compress(part) if compress else part
        text_records.append(body + trailing(flags))
    records = [None] + text_records
    huff_offset = huff_count = 0
    if huff is not None:
        huff_offset = len(records)
        huff_records = [huff.huff_record()] + huff.cdic_records()
        huff_count = len(huff_records)
        records += huff_records
    first_image = len(records) if images else 0xFFFFFFFF
    records += list(images)
    records[0] = record0(compression=17480 if huff is not None else (2 if compress else 1),
                         text_length=len(text_bytes), text_records=len(text_records),
                         encryption=encryption, encoding=encoding, version=version,
                         first_image=first_image, huff_offset=huff_offset,
                         huff_count=huff_count, extra_flags=flags, title=title, author=author)
    return pdb(b"fixture", kind, records)


def main(out):
    os.makedirs(out, exist_ok=True)
    utf8 = MARKUP.encode("utf-8")
    png = png_1x1()

    def write(name, data):
        with open(os.path.join(out, name), "wb") as handle:
            handle.write(data)

    write("palmdoc.mobi", book(utf8, compress=palmdoc_compress, flags=3, encoding=65001,
                               images=[png], title="The Lamplighter", author="A. Harbour"))
    write("cp1252.mobi", book(CP1252_MARKUP.encode("cp1252"), compress=None, flags=0,
                              encoding=1252, title="Résumé", author="Clerk"))
    enc = HuffEncoder()
    write("huff.mobi", book(utf8, compress=lambda part: enc.encode_bytes(part), flags=3,
                            encoding=65001, images=[png], title="The Lamplighter",
                            author="A. Harbour", huff=enc))
    write("drm.mobi", book(utf8, compress=palmdoc_compress, flags=3, encoding=65001,
                           encryption=2, title="Locked"))
    write("kf8.mobi", book("".join(KF8_FILES).encode("utf-8"), compress=palmdoc_compress,
                           flags=3, encoding=65001, version=8, images=[png], title="KF8 Only"))
    plain = TEXTREAD_TEXT.encode("cp1252")
    parts = [palmdoc_compress(p) for p in split_records(plain)]
    write("textread.txt", pdb(b"textread", b"TEXtREAd",
                              [textread_record0(len(plain), len(parts))] + parts))
    markup = CP1252_MARKUP.encode("cp1252")
    parts = [palmdoc_compress(p) for p in split_records(markup)]
    write("textread_markup.mobi", pdb(b"textreadm", b"TEXtREAd",
                                      [textread_record0(len(markup), len(parts))] + parts))
    good = book(utf8, compress=palmdoc_compress, flags=3, encoding=65001)
    count = struct.unpack_from(">H", good, 76)[0]
    damaged = bytearray(good)
    struct.pack_into(">L", damaged, 78 + 8 * (count - 1), len(good) + 4096)
    write("damaged.mobi", bytes(damaged))
    bad = bytearray(book(utf8, compress=lambda part: enc.encode_bytes(part), flags=3,
                         encoding=65001, huff=enc))
    marker = bad.find(b"HUFF\x00\x00\x00\x18")
    bad[marker:marker + 4] = b"HUFX"
    write("huff_bad.mobi", bytes(bad))


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: make_mobi_books.py OUT_DIR", file=sys.stderr)
        sys.exit(2)
    main(sys.argv[1])
