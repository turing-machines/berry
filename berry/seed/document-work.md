---
model: generation
name: document-work
description: Create and verify documents, or extract selected pages, tables and text when native document input is unavailable.
tools:
  - exec
  - write_file
  - read_file
---
# document work

Render a PDF from HTML with the Chromium and Playwright's module that `exec`'s
description names, in a script run with node:
`const { chromium } = require("<Playwright's module>")`, then
`chromium.launch({ executablePath: "<the Chromium>" })`, `page.goto("file://<absolute
path of the HTML>")` and `page.pdf({ path, printBackground: true })`. Where it names
no Chromium, choose among the programs and modules it names, and check that
renderer on a small sample first: an installed Python package does not bring its
native libraries. Name in CSS a font family that covers the report's language;
the description lists those covering Cyrillic. Verify the finished PDF with
`read_file`, which reads its text page by page, and view rendered pages
containing tables and charts. A successful conversion alone proves neither
readability nor layout. Deliver the PDF itself with its named file link; source
HTML and build scripts are additional deliverables only when requested.

If the document is already shown natively, answer from it. Do not extract it
again just to summarize it. A file label saying the contents are not shown is
not evidence of what the document contains. Its address names the complete file.

1. Materialize an attached file once with `write_file
   {"path":"document.pdf","from":"sha256:..."}`. Use the returned path. Do not
   invent a filename or use raw `load` as a text extractor. An older native PDF
   can be restored with `load` on its file address if the model supports it.
2. Read the saved PDF with `read_file`. The installed reader extracts text with
   page boundaries; its header links the exact original PDF. Use that source
   address when copying or publishing the PDF, and the result address for its
   extracted text. Line windows refer to the extracted text, not page numbers.
3. Use a specialized parser only when the built-in view cannot answer the task,
   for example rendering, OCR or layout-sensitive table extraction. Reuse an
   installed tool and save its output as a file rather than transcribing it.

Preserve page boundaries and distinguish
the pages read from the whole document. Empty text can mean a scan: render the
needed pages and view them if image input is supported, or select an OCR tool.
Do not infer absence of content from empty extraction. For layout, charts or
tables, inspect the relevant rendered pages; text extraction alone loses layout.

After compaction, reuse files and successful extraction already recorded. Reload
this descriptor if its tools are no longer offered. Summarize in the user's
language and answer their question directly; do not narrate library probing.
