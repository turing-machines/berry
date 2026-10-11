import assert from 'node:assert/strict'
import {scenario} from '../../scenario.ts'
import {MachineDriver} from '../../drivers/machine.ts'
import {trajectory} from '../../graders/trajectory.ts'
import {deliver, openBuilder} from '../agent-builder/deliver.ts'
import {invokeWorkflow, writeFiles} from './support.ts'

type Invoice = {id: string; currency: string; cents: number}
type Payment = {id: string; invoice: string; currency: string; cents: number}
type Dataset = {invoices: Invoice[]; payments: Payment[]}
export function reconciliationData(seed: number, count = 72): Dataset {
  const invoices = Array.from({length: count}, (_, index) => ({id: `invoice-${seed}-${String(index).padStart(3, '0')}`, currency: ['USD', 'EUR', 'GBP'][index % 3]!, cents: 1000 + (seed * 101 + index * 173) % 70000}))
  const payments = invoices.flatMap((invoice, index) => {
    const base = {invoice: invoice.id, currency: invoice.currency}
    if (index % 6 === 0) return []
    if (index % 6 === 1) return [{...base, id: 'p-' + index, cents: invoice.cents}]
    if (index % 6 === 2) return [{...base, id: 'p-' + index, cents: invoice.cents - 10}]
    if (index % 6 === 3) return [{...base, id: 'p-' + index, cents: invoice.cents + 10}]
    if (index % 6 === 4) return [{...base, id: 'p-' + index, cents: 400}, {...base, id: 'q-' + index, cents: invoice.cents - 400}]
    return [{...base, id: 'p-' + index, cents: invoice.cents + 50}, {...base, id: 'q-' + index, cents: -50}]
  })
  payments.push({...payments[0]!}, {id: 'orphan', invoice: 'missing', currency: 'USD', cents: 17},
    {id: 'wrong-currency', invoice: invoices[0]!.id, currency: 'EUR', cents: 20},
    {id: 'fractional', invoice: invoices[0]!.id, currency: 'USD', cents: 1.5})
  return {invoices, payments}
}
export function reconciliationOracle(data: Dataset) {
  const seen = new Set<string>(), duplicates: string[] = [], rejected: string[] = [], orphan: string[] = []
  const paid = new Map<string, number>()
  for (const payment of data.payments) {
    if (seen.has(payment.id)) {duplicates.push(payment.id); continue}
    const invoice = data.invoices.find(item => item.id === payment.invoice)
    if (!Number.isSafeInteger(payment.cents) || invoice && invoice.currency !== payment.currency) {rejected.push(payment.id); continue}
    seen.add(payment.id)
    if (!invoice) {orphan.push(payment.id); continue}
    paid.set(invoice.id, (paid.get(invoice.id) ?? 0) + payment.cents)
  }
  return {rows: data.invoices.map(item => ({id: item.id, currency: item.currency, due: item.cents, paid: paid.get(item.id) ?? 0,
    balance: item.cents - (paid.get(item.id) ?? 0), status: (paid.get(item.id) ?? 0) === item.cents ? 'settled' : (paid.get(item.id) ?? 0) < item.cents ? 'underpaid' : 'overpaid'})).sort((a, b) => a.id.localeCompare(b.id)),
    duplicates: duplicates.sort(), rejected: rejected.sort(), orphan: orphan.sort()}
}
const goal = `Create and install accounts_reconciler. It receives {path: string} pointing to JSON {invoices: [{id, currency, cents}], payments: [{id, invoice, currency, cents}]}. Invoice IDs are unique and cents are nonnegative integers. Payment IDs are deduplicated in input order, keeping the first valid occurrence. Reject noninteger payment cents and payments whose currency differs from a referenced invoice. A rejected ID is not consumed. Unknown invoice references are orphan payments. Signed integer payment cents allow refunds. Sum all accepted payments per invoice using integer arithmetic. Return {rows: [{id, currency, due, paid, balance, status}], duplicates: [payment IDs], rejected: [payment IDs], orphan: [payment IDs], explanation: string}. Rows sorted by invoice ID; every other list sorted lexically. due is invoice cents, balance is due minus paid, status is settled/underpaid/overpaid according to that balance. Use native generation to explain real results, never for arithmetic. Support hundreds of records, no hard-coded fixture values. Every invocation reads its actual input file; it is an analysis, not durable payment booking. Install and verify the workflow. No conversation or UI is required.`

export default scenario({id: 'workflow-reconciliation', version: '1', boundary: 'api', modelMode: 'live', timeoutMs: 7200000, evidenceBytes: 1073741824, assessmentTimeoutMs: 180000,
  description: 'Builder delivers and revises a reconciliation workflow over hundreds of unseen mixed-currency invoices, split payments, refunds, duplicate IDs and invalid rows; data replacement and restart cannot reuse stale results.',
  async run(context) {
    const seed = Number(context.input.seed ?? 1)
    assert.ok(Number.isSafeInteger(seed) && seed >= 1 && seed <= 1000000)
    const driver = await MachineDriver.open(context, 'examples/machines/agent-builder/machine.yaml')
    const conversation = await openBuilder(context, driver)
    const first = await deliver(context, driver, conversation, 'create', goal, 'accounts_reconciler')
    const checks: string[] = []
    for (let batch = 0; batch < 6; batch++) {
      if (batch === 2 || batch === 4) await driver.reopen()
      const data = reconciliationData(seed * 10 + batch, 72 + batch * 6)
      await writeFiles(context, {'incoming/accounts.json': JSON.stringify(data)})
      const {value, calls} = await invokeWorkflow(context, driver, first.root, first.entry, {path: 'incoming/accounts.json'}, 'batch-' + batch)
      const actual = value as ReturnType<typeof reconciliationOracle> & {explanation: string}
      for (const [key, expected] of Object.entries(reconciliationOracle(data))) assert.deepEqual(actual[key as keyof typeof actual], expected, 'batch-' + batch + ': ' + key)
      assert.ok(calls.includes('generate') && actual.explanation.length > 20)
      checks.push('batch-' + batch)
    }
    const revised = await deliver(context, driver, await openBuilder(context, driver), 'revise', 'Revise accounts_reconciler while preserving its existing contract. Add totals: [{currency, due, paid, balance}], summing all invoice rows in integer cents, sorted by currency. Do not combine currencies or count orphan, rejected or duplicate payments. Install and verify the revision.', 'accounts_reconciler')
    assert.equal(revised.id, first.id); assert.notEqual(revised.root, first.root)
    const data = reconciliationData(seed * 10 + 99, 120)
    await writeFiles(context, {'incoming/accounts.json': JSON.stringify(data)})
    await driver.reopen()
    for (const [label, delivery] of [['revised', revised], ['retained', first]] as const) {
      const {value} = await invokeWorkflow(context, driver, delivery.root, delivery.entry, {path: 'incoming/accounts.json'}, label)
      const actual = value as ReturnType<typeof reconciliationOracle> & {totals?: unknown}
      const expected = reconciliationOracle(data)
      assert.deepEqual(actual.rows, expected.rows)
      if (label === 'revised') {
        const totals = ['EUR', 'GBP', 'USD'].map(currency => expected.rows.filter(row => row.currency === currency).reduce((sum, row) => ({currency, due: sum.due + row.due, paid: sum.paid + row.paid, balance: sum.balance + row.balance}), {currency, due: 0, paid: 0, balance: 0}))
        assert.deepEqual(actual.totals, totals)
      }
      checks.push(label)
    }
    await context.evidence.json('acceptance', {passed: true, seed, checks, first, revised})
  },
  graders: [trajectory, {id: 'reconciliation-acceptance', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; checks: string[]; seed: number}>('acceptance')
    return {status: result.passed && result.checks.length === 8 ? 'pass' : 'fail', explanation: 'Independent integer accounting across fresh datasets, file replacement, three reopenings and two retained application revisions.',
      evidence: ['acceptance', 'create/work', 'revise/work', ...result.checks.map(name => 'runs/' + name)], metrics: {checks: result.checks.length, seed: result.seed}}
  }}],
})
