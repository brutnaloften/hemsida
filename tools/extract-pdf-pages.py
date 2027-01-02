"""Print the raw text of each PDF page as a JSON array of strings (pypdf only; no poppler).

Usage: python3 extract-pdf-pages.py file.pdf [--layout | --grid]
--layout keeps text in its columns (council vote tables, where the column of an X is the vote).
--grid places each piece of text by its x coordinate, for tables whose columns --layout does not keep.
Normalisation lives in tools/lib/pdf-text.ts, not here.
"""
import json
import sys

from pypdf import PdfReader


# Points per character column in --grid: narrow enough to tell two vote columns apart.
GRID = 3


def grid(page):
    rows = {}

    def visit(text, cm, tm, _font, _size):
        if text.strip():
            x = tm[4] * cm[0] + tm[5] * cm[2] + cm[4]
            y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5]
            rows.setdefault(round(y), []).append((x, text.replace("\n", " ").rstrip()))

    page.extract_text(visitor_text=visit)
    lines = []
    for y in sorted(rows, reverse=True):
        line = ""
        for x, text in sorted(rows[y], key=lambda piece: piece[0]):
            line = line.ljust(round(x / GRID)) + text
        lines.append(line)
    return "\n".join(lines)


reader = PdfReader(sys.argv[1])
mode = {"extraction_mode": "layout"} if "--layout" in sys.argv[2:] else {}
if "--grid" in sys.argv[2:]:
    json.dump([grid(page) for page in reader.pages], sys.stdout)
else:
    json.dump([page.extract_text(**mode) or "" for page in reader.pages], sys.stdout)
