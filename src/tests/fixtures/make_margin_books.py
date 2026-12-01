"""Build the margin fixtures for src/tests/book-extract-margin.test.js (v13.46.0, A5).

Usage: python3 -I make_margin_books.py <directory>

Writes three PDFs into <directory>:

  margins.pdf     five pages; a running head in the top band and a page
                  number in the bottom band of every page, an arXiv stamp
                  rotated in the left margin of page 1, and a marginal term
                  beside the body column of every page.
  plain.pdf       three pages of body text and nothing else.
  sparse_head.pdf four pages; a band line on two pages only (below the
                  recurrence floor, so it is not a running head) and page
                  numbers on all four.

Exits 2 with a message on stderr when PyMuPDF is not installed, so the test
can skip and say why.
"""

import os
import sys

try:
    import pymupdf as fitz
except ImportError:
    try:
        import fitz  # PyMuPDF, legacy import name
    except ImportError:
        sys.stderr.write("PyMuPDF is not installed\n")
        sys.exit(2)

HEAD = "A Survey of Hallucination"
STAMP = "arXiv:2311.05232v2 [cs.CL] 19 Nov 2024"
TERM = "token"
SPARSE = "Notes on the Second Edition"

SENTENCES = [
    "The emergence of large language models has marked a significant breakthrough in natural language processing.",
    "It has fuelled a paradigm shift in the way information is sought and acquired.",
    "Such models are nonetheless prone to producing content that is not grounded in their sources.",
    "This survey sets out a taxonomy of those failures and of the methods proposed to detect them.",
    "Each method is described with the evidence that supports it and the conditions in which it fails.",
    "The discussion closes with the open questions that the literature has not yet settled.",
]


def page_body(n):
    """Distinct prose for page n, long enough to set the body column."""
    rotated = SENTENCES[n % len(SENTENCES):] + SENTENCES[:n % len(SENTENCES)]
    return ("Page %d. " % n) + " ".join(rotated * 3)


def body_box(page, n):
    page.insert_textbox(fitz.Rect(72, 72, 520, 720), page_body(n), fontsize=11)


def margins(path):
    doc = fitz.open()
    for n in range(1, 6):
        page = doc.new_page(width=612, height=792)
        page.insert_text((72, 30), HEAD, fontsize=9)
        page.insert_text((300, 770), str(n), fontsize=9)
        if n == 1:
            page.insert_text((30, 600), STAMP, fontsize=9, rotate=90)
        page.insert_text((545, 300), TERM, fontsize=8)
        body_box(page, n)
    doc.save(path)


def plain(path):
    doc = fitz.open()
    for n in range(1, 4):
        page = doc.new_page(width=612, height=792)
        body_box(page, n)
    doc.save(path)


def sparse_head(path):
    doc = fitz.open()
    for n in range(1, 5):
        page = doc.new_page(width=612, height=792)
        if n in (1, 2):
            page.insert_text((72, 30), SPARSE, fontsize=9)
        page.insert_text((300, 770), str(n), fontsize=9)
        body_box(page, n)
    doc.save(path)


def main():
    if len(sys.argv) != 2:
        sys.stderr.write("usage: make_margin_books.py <directory>\n")
        sys.exit(1)
    out = sys.argv[1]
    margins(os.path.join(out, "margins.pdf"))
    plain(os.path.join(out, "plain.pdf"))
    sparse_head(os.path.join(out, "sparse_head.pdf"))
    print("ok")


if __name__ == "__main__":
    main()
