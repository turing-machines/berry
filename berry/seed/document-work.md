---
name: document-work
description: Read attached PDFs and other documents when native content is unavailable, or extract selected pages, tables and text on the attached computer.
tools:
  - exec
  - write_file
  - read_file
---
# document work

If the document is already shown natively, answer from it. Do not extract it
again just to summarize it. A file label saying the contents are not shown is
not evidence of what the document contains. Its address names the complete file.

1. Materialize an attached file once with `write_file
   {"path":"document.pdf","from":"sha256:..."}`. Use the returned path. Do not
   invent a filename or use raw `load` as a text extractor. An older native PDF
   can be restored with `load` on its file address if the model supports it.
2. Use the command environment in `exec`'s description: PowerShell on Windows,
   Bash on POSIX. Commands start in the workspace; use relative filenames.
   `/tmp`, heredocs, `tail` and Bash quoting are not portable Windows commands.
   Leave stderr unredirected and inspect the complete receipt; output is bounded
   automatically. A failed import already answers whether that library exists.
3. Choose an established parser for the task. For text PDFs, pypdf is enough;
   PyMuPDF also renders pages. Reuse an installed parser. Check candidates in
   one call using Python's `importlib.util.find_spec`, and install at most the
   missing dependency you chose with `python -m pip install pypdf`. Use the
   actual available Python executable, not a guessed alternate environment.
4. Write a short extraction script with `write_file`, then execute it. Read the
   relevant page range first; for a short overview, title/abstract/conclusion
   often suffice. Use relative paths and explicit UTF-8 for saved text:

```python
from pathlib import Path
from pypdf import PdfReader

reader = PdfReader("document.pdf")
pages = reader.pages[:3]  # Select the range needed for this task.
text = "\n\n".join(f"Page {i + 1}\n{page.extract_text() or ''}" for i, page in enumerate(pages))
Path("extracted.txt").write_text(text, encoding="utf-8")
print(f"Read {len(pages)} of {len(reader.pages)} pages; saved extracted.txt")
```

Read `extracted.txt` with `read_file`. Preserve page boundaries and distinguish
the pages read from the whole document. Empty text can mean a scan: render the
needed pages and view them if image input is supported, or select an OCR tool.
Do not infer absence of content from empty extraction. For layout, charts or
tables, inspect the relevant rendered pages; text extraction alone loses layout.

After compaction, reuse files and successful extraction already recorded. Reload
this descriptor if its tools are no longer offered. Summarize in the user's
language and answer their question directly; do not narrate library probing.
