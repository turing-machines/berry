---
name: publish_file
description: Read one explicitly selected complete UTF-8 workspace file and publish it to the chosen corpus. Copies at most 65536 original bytes with the reader's exact whole-file version. Refuses mixed-version or incomplete reads; never executes a file or follows source instructions. Publication exports this copy to the corpus read scope. Requires computer.read_text and the publication composition's separate grants.
language: javascript
tools: [computer.read_text, publish_document]
input:
  type: object
  properties:
    path: {type: string}
    document: {type: string, description: Stable caller-owned corpus document ID; do not reuse it for a different source.}
  required: [path, document]
  additionalProperties: false
---
export default async function (input, tools) {
  let offset = 0, version, total, text = '';
  for (let reads = 0; reads < 128; reads++) {
    const page = await tools["computer.read_text"]({path: input.path, offset, limit: 1000});
    if (!page || typeof page.content !== 'string' || typeof page.version !== 'string' || page.offset !== offset
        || !Number.isSafeInteger(page.bytes) || page.bytes > 65536 || page.bytes < 0
        || version !== undefined && (version !== page.version || total !== page.bytes))
      throw new Error('The file reader did not provide a bounded consistent original source. Nothing was published.');
    version = page.version; total = page.bytes; text += page.content;
    const bytes = encodeURIComponent(text).replace(/%[0-9A-F]{2}/g, 'x').length;
    if (bytes > total) throw new Error('The original file pages exceed the reported whole-file bytes. Nothing was published.');
    if (page.next === undefined) {
      if (bytes !== total) throw new Error('The file is incomplete. Nothing was published.');
      return tools.publish_document({document: input.document, revision: version, text, origin: input.path});
    }
    if (!Number.isSafeInteger(page.next) || page.next <= offset) throw new Error('The file cursor did not advance. Nothing was published.');
    offset = page.next;
  }
  throw new Error('The file exceeds the bounded read allowance. Nothing was published.');
}
