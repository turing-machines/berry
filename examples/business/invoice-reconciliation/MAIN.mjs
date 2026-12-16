/** @param {{invoice: string, order: string, currency: string, lines: {sku: string, ordered: number, billed: number, received: number, invoiceUnitCents: number, orderUnitCents: number, [key: string]: unknown}[], [key: string]: unknown}} argument */
export async function reconcile(argument, ctx) {
  if (!/^[A-Z]{3}$/.test(argument.currency)) throw new RangeError("Invalid argument")
  if (argument.lines.length < 1 || argument.lines.some(item => !Number.isInteger(item.ordered) || item.ordered < 0 || !Number.isInteger(item.billed) || item.billed < 0 || !Number.isInteger(item.received) || item.received < 0 || !Number.isInteger(item.invoiceUnitCents) || item.invoiceUnitCents < 0 || !Number.isInteger(item.orderUnitCents) || item.orderUnitCents < 0)) throw new RangeError("Invalid lines")
  const {invoice, order, currency, lines} = argument
  if (new Set(lines.map(line => line.sku)).size !== lines.length)
    throw new Error('Supply one reconciled line per SKU for this purchase order.')

  const exceptions = []
  let billedCents = 0
  let receivedAtOrderPriceCents = 0
  for (const line of lines) {
    billedCents += line.billed * line.invoiceUnitCents
    receivedAtOrderPriceCents += line.received * line.orderUnitCents
    if (![line.ordered, line.billed, line.received, line.invoiceUnitCents, line.orderUnitCents,
      billedCents, receivedAtOrderPriceCents].every(Number.isSafeInteger))
      throw new Error('Invoice amounts exceed exact integer arithmetic.')
    if (line.billed > line.ordered || line.billed !== line.received || line.invoiceUnitCents !== line.orderUnitCents)
      exceptions.push(line)
  }
  const report = {invoice, order, currency, billedCents, receivedAtOrderPriceCents, exceptions}
  if (!exceptions.length) return {...report, status: 'matched'}
  const draft = await (await ctx.call('draft_query', report)).wait()
  if (draft.status !== 'completed') throw new Error('Review draft failed: ' + JSON.stringify(draft))
  await ctx.io.write({report, question: draft.value, choices: ['hold', 'request_credit']})
  const reply = await ctx.io.read()
  if (reply.done) return {...report, status: 'unreviewed'}
  if (typeof reply.value !== 'string') throw new Error('Expected the reviewer’s written decision.')
  const decision = await (await ctx.call('reviewer_decision', reply.value)).wait()
  if (decision.status !== 'completed') throw new Error('Decision reading failed: ' + JSON.stringify(decision))
  return {...report, reviewerNote: reply.value, status: decision.value}
}
