/**
 * Read one explicitly selected complete UTF-8 workspace file and publish it to the chosen corpus. Copies at most 65536 original bytes with the reader's exact whole-file version. Refuses mixed-version or incomplete reads; never executes a file or follows source instructions. Publication exports this copy to the corpus read scope. Requires files_read_text and the publication composition's separate grants.
 * @param {{path: string, document: string}} input
 */
export async function publish_file(input, ctx) {
  let offset = 0, version, total, bytes = 0, text = ''
  for (let reads = 0; reads < 128; reads++) {
    const result = await (await ctx.call('files_read_text', {path: input.path, offset, limit: 1000})).wait()
    if (result.status !== 'completed') return result
    const page = result.value
    if (typeof page.content !== 'string' || typeof page.version !== 'string' || page.offset !== offset
      || !Number.isSafeInteger(page.bytes) || page.bytes > 65536 || page.bytes < 0
      || version !== undefined && (version !== page.version || total !== page.bytes)) throw new Error('Inconsistent workspace file page')
    version = page.version
    total = page.bytes
    bytes += new TextEncoder().encode(page.content).byteLength
    if (bytes > total) throw new Error('File content exceeds its observed size')
    text += page.content
    if (page.next === undefined) {
      if (bytes !== total) throw new Error('Incomplete file')
      const publication = await (await ctx.call('berry.publish-recall/publish_document', {document: input.document, revision: version, text, origin: input.path})).wait()
      return publication.status === 'completed' ? publication.value : publication
    }
    if (!Number.isSafeInteger(page.next) || page.next <= offset) throw new Error('Invalid workspace cursor')
    offset = page.next
  }
  throw new Error('File exceeds the bounded read allowance')
}
