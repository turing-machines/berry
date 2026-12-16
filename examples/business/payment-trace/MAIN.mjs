import {retainLedger, use} from './ledger.mjs'

/** @param {{remittance: string, ledgerPath: string, [key: string]: unknown}} argument */
export async function trace_payment(argument, ctx) {
  if (argument.remittance.length < 1) throw new RangeError("Invalid remittance")
  if (argument.ledgerPath.length < 1) throw new RangeError("Invalid ledgerPath")
  const {remittance, ledgerPath} = argument
  const review = reason => ({remittance, disposition: 'investigate', reason})
  const {file, version} = await retainLedger(ctx, ledgerPath)
  const {schema} = await use(ctx.call('sqlite_read', {file}))
  await use(ctx.call('state_write', {key: 'receipt_input', version: 0, value: {remittance, ledgerPath, version}}))
  await use(ctx.call('investigate', {remittance, schema}))
  const {value} = await use(ctx.call('state_read', {key: 'receipt_rows'}))
  if (!value) return review('The investigator did not retrieve receipt evidence.')
  const {columns, rows, truncated} = value
  if (truncated || columns.join(',') !== 'remittance,currency,received_cents,posting_id,invoice,applied_cents,memo')
    return review('The query did not return a complete allocation record.')
  if (!rows.length) return review('No matching receipt in the supplied ledger.')
  const [, currency, received] = rows[0]
  const postings = [], totals = new Map(), ids = new Set()
  let applied = 0n
  for (const [receipt, unit, amount, id, invoice, allocation, memo] of rows) {
    if (receipt.value !== remittance || unit.type !== 'text' || unit.value !== currency.value ||
        amount.type !== 'integer' || amount.value !== received.value) return review('Conflicting receipt records.')
    if (rows.length === 1 && [id, invoice, allocation, memo].every(cell => cell.type === 'null')) break
    if (id.type !== 'text' || ids.has(id.value) || invoice.type !== 'text' || allocation.type !== 'integer')
      return review('Incomplete or duplicate posting.')
    ids.add(id.value)
    const cents = BigInt(allocation.value)
    applied += cents
    totals.set(invoice.value, (totals.get(invoice.value) ?? 0n) + cents)
    postings.push({id: id.value, invoice: invoice.value, appliedCents: allocation.value, memo: memo.value ?? null})
  }
  const evidence = {currency: currency.value, receivedCents: received.value, appliedCents: String(applied),
    unallocatedCents: String(BigInt(received.value) - applied), postings,
    invoices: [...totals].map(([invoice, net]) => ({invoice, netCents: String(net)}))}
  return {remittance, disposition: await use(ctx.call('disposition', evidence)), evidence}
}
