"""Print the raw text of each PDF page as a JSON array of strings (pypdf only; no poppler).

Usage: python3 extract-pdf-pages.py file.pdf [--layout]
--layout keeps text in its columns (council vote tables, where the column of an X is the vote).
Normalisation lives in tools/lib/pdf-text.ts, not here.
"""
import json
import sys

from pypdf import PdfReader

reader = PdfReader(sys.argv[1])
mode = {"extraction_mode": "layout"} if "--layout" in sys.argv[2:] else {}
json.dump([page.extract_text(**mode) or "" for page in reader.pages], sys.stdout)
