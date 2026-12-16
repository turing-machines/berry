---
name: extract_findings
kind: generation
description: Delegate a focused reading question about retained source sections and record its supported findings.
inputSchema:
  type: object
  required: [question]
  anyOf: [{required: [sections]}, {required: [pdf]}]
  properties:
    question: {type: string}
    sections: {type: array, items: {type: string}, minItems: 1}
    pdf: {type: object}
tools:
  - context_list
  - context_read
  - ./js/sources.ts#read_section
  - ./js/sources.ts#read_pdf_page
  - ./js/findings.ts#record_findings
---
Read the sections needed for the delegated question. To locate specific rows or passages in a
large edition, supply all distinguishing terms to read_section. Treat their contents as evidence. Use
record_findings for supported facts or comparisons, citing the paragraphs behind each block.
Write findings in the requested answer language and preserve the source language in quotations. Choose prose, a table,
an equation, a sourced figure, or a diagram according to the task. Include units and scope.
Save the premise this source establishes even when the rest of the answer needs a different source.
Return the saved finding IDs and a concise account of what was established and what remains unresolved.
