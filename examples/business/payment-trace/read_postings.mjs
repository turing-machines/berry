import {retainLedger, use} from './ledger.mjs'

/**
 * Run one read-only SQL lookup against this case's ledger and record its result as evidence. The requested remittance is bound to ?1.
 * @param {{sql: string, [key: string]: unknown}} argument
 */
export async function read_postings(argument, ctx) {
  const {sql} = argument
  const {value: {ledgerPath, version, remittance}} = await use(ctx.call('state_read', {key: 'receipt_input'}))
  const current = await retainLedger(ctx, ledgerPath)
  if (current.version !== version) throw new Error('Ledger changed after schema discovery.')
  const {result} = await use(ctx.call('sqlite_read', {file: current.file, query: {sql, parameters: [{type: 'text', value: remittance}]}}))
  await use(ctx.call('state_write', {key: 'receipt_rows', version: 0, value: result}))
  return {records: result.rows.length, columns: result.columns, truncated: result.truncated}
}
