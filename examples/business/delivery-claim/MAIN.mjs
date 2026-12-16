/** @param {{shipment: string, packet: object, [key: string]: unknown}} argument */
export async function review_delivery(argument, ctx) {
  if (argument.shipment.length < 1) throw new RangeError("Invalid shipment")
  const {shipment, packet} = argument
  async function use(pending) {
    const outcome = await (await pending).wait()
    if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome))
    return outcome.value
  }
  const {document: directory} = await use(ctx.call('archive_read', {file: packet}, {permissions: ['archive_read', 'content_retain']}))
  const candidates = directory.entries.filter(entry => entry.readable && !entry.encrypted && entry.name.toLowerCase().endsWith('.pdf'))
  const {index} = await use(ctx.call('choose_receipt', {shipment, candidates: candidates.map(({index, name}) => ({index, name}))}))
  if (!candidates.some(entry => entry.index === index)) return {shipment, status: 'needs_review', reason: 'No unique receiver copy.'}
  const member = await use(ctx.call('archive_read', {file: packet, index}, {permissions: ['archive_read', 'content_retain']}))
  const source = member.document.entry.name
  if (member.mediaType !== 'application/pdf') return {shipment, source, status: 'needs_review', reason: 'Receiver copy is not a PDF.'}
  const read = await use(ctx.call('pdf_read', {file: member.file}))
  const document = read.parts[0].data.document
  if (document.nextPage || document.visualReview.included.length)
    return {shipment, source, status: 'needs_review', reason: 'The receiver copy needs further page or visual review.'}
  const pages = document.selected.map(({number, blocks}) => ({number, text: blocks.map(block =>
    block.type === 'text' ? block.text : block.cells.map(cell => cell.text).join(' ')).join('\n')}))
  const selection = await use(ctx.call('locate_page', {shipment, pages}))
  const page = pages.find(item => item.number === selection.page)
  if (!page) return {shipment, source, status: 'needs_review', reason: 'No acknowledged receiving page.'}
  const status = await use(ctx.call('finding', {shipment, text: page.text}))
  const result = {shipment, status, source, page: page.number, evidence: page.text}
  if (status === 'shortage') {
    const {file, filename, mediaType, bytes} = await use(ctx.call('pdf_edit', {file: member.file, pages: [page.number], filename: 'receiving-evidence.pdf'}, {permissions: ['pdf_edit', 'content_retain']}))
    await ctx.io.write({parts: [{file, filename, mediaType, bytes}]})
  }
  return result
}
