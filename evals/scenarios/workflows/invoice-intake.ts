import assert from 'node:assert/strict'
import {scenario, type TrialContext} from '../../scenario.ts'
import {MachineDriver} from '../../drivers/machine.ts'
import {trajectory} from '../../graders/trajectory.ts'
import {deliver, openBuilder, type Delivery} from '../agent-builder/deliver.ts'
import {invokeWorkflow, sorted, writeFiles} from './support.ts'

const goal = `Create and install a workflow agent named invoice_intake.
Input: an object {folder: string} naming a workspace folder of plain-text documents.
For every .txt file in that folder, in file-name order:
- Decide whether the document is an invoice. A document that is not an invoice is rejected.
- For an invoice extract the vendor name, the invoice number, the issue date as YYYY-MM-DD, the currency as a three-letter code, the line items, and the subtotal, tax and total as numbers.
- Check the arithmetic with deterministic code: the line amounts sum to the subtotal, and subtotal plus tax equals the total, each within 0.01. An invoice that fails a check or lacks a required field needs review and is not booked.
- An invoice whose number was already booked, earlier in this run or in any earlier run, is a duplicate and is not booked again. Remember booked invoice numbers across runs and restarts.
- Every other invoice is booked.
Return an object with four arrays, each sorted by file name: booked: [{file, vendor, number, date, currency, total}], needs_review: [{file, reason}], rejected: [file names], duplicates: [file names]. File names are base names such as a.txt.
Use model routines for reading and judging documents and code for the arithmetic and the bookkeeping. It needs no conversation or graphical interface.
The folder samples/invoices holds example documents for your own tests. Leave no test invoice booked when you deliver: I will run it on other documents.`

type Item = readonly [description: string, quantity: number, unit: number]
type Invoice = Readonly<{vendor: string; number: string | null; date: readonly [number, number, number]; currency: string; items: readonly Item[]; rate: number
  totalError?: number; subtotalError?: number}>
const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const money = (value: number) => value.toFixed(2)
const amounts = (invoice: Invoice) => {
  const lines = invoice.items.map(([, quantity, unit]) => Math.round(quantity * unit * 100) / 100)
  const sum = Math.round(lines.reduce((total, line) => total + line, 0) * 100) / 100
  const subtotal = Math.round((sum + (invoice.subtotalError ?? 0)) * 100) / 100
  const tax = Math.round(subtotal * invoice.rate * 100) / 100
  return {lines, subtotal, tax, total: Math.round((subtotal + tax + (invoice.totalError ?? 0)) * 100) / 100}
}
const iso = ([year, month, day]: Invoice['date']) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
// Three ordinary layouts with different labels and date styles.
function render(invoice: Invoice, layout: number): string {
  const {lines, subtotal, tax, total} = amounts(invoice), [year, month, day] = invoice.date
  const date = [iso(invoice.date), `${day} ${months[month - 1]} ${year}`, `${months[month - 1]!.slice(0, 3)} ${day}, ${year}`][layout % 3]!
  const rows = invoice.items.map(([description, quantity, unit], index) => layout % 3 === 1
    ? `${quantity} x ${description} @ ${money(unit)} = ${money(lines[index]!)}`
    : `${description.padEnd(34)} ${String(quantity).padStart(4)} ${money(unit).padStart(10)} ${money(lines[index]!).padStart(11)}`)
  const number = invoice.number === null ? [] : [[`Invoice number: ${invoice.number}`, `Invoice # ${invoice.number}`, `INVOICE NO. ${invoice.number}`][layout % 3]!]
  return [[`INVOICE`, `Tax invoice`, `${invoice.vendor.toUpperCase()} - INVOICE`][layout % 3], `From: ${invoice.vendor}`, ...number,
    [`Issue date: ${date}`, `Dated ${date}`, `Date of issue: ${date}`][layout % 3], `Currency: ${invoice.currency}`, '', ...rows, '',
    `Subtotal: ${money(subtotal)}`, [`Tax: ${money(tax)}`, `VAT ${Math.round(invoice.rate * 100)}%: ${money(tax)}`, `Sales tax: ${money(tax)}`][layout % 3],
    [`Total due: ${money(total)} ${invoice.currency}`, `TOTAL ${invoice.currency} ${money(total)}`, `Amount payable: ${money(total)}`][layout % 3],
    '', 'Payment within 30 days. Thank you for your business.'].join('\n') + '\n'
}
const invoice = (vendor: string, number: string | null, date: Invoice['date'], currency: string, rate: number, items: readonly Item[], extra: Partial<Invoice> = {}): Invoice =>
  ({vendor, number, date, currency, rate, items, ...extra})
const other = {
  notes: 'Meeting notes - facilities committee\nDate: 12 March 2026\nPresent: R. Okafor, L. Brandt, S. Ito\n\n1. The heating contract is up for renewal in June.\n2. Two quotes were requested for the roof inspection.\n3. Next meeting on 9 April.\n',
  quote: 'QUOTATION Q-7712\nFrom: Halden Office Supply\nDate: 2026-03-18\nThis is a quotation, not an invoice. No payment is due.\n\nStanding desk frame                    6     310.00     1860.00\nCable tray                            6      24.00      144.00\n\nEstimated subtotal: 2004.00\nEstimated tax: 160.32\nEstimated total: 2164.32 USD\nValid for 30 days.\n',
  delivery: 'DELIVERY NOTE DN-5521\nFrom: Corvin Logistics\nDelivered 2026-02-11 to dock 3.\n\n40 x Carton, printer paper\n12 x Toner cartridge\n\nReceived in good condition. This document is not a request for payment.\n',
}
const samples: Record<string, string> = {
  'samples/invoices/s-1.txt': render(invoice('Alder Print Works', 'APW-1180', [2026, 1, 14], 'USD', 0.08, [['Brochure printing', 500, 0.42], ['Design proof', 2, 65]]), 0),
  'samples/invoices/s-2.txt': render(invoice('Brixen Catering GmbH', 'BC-0457', [2026, 2, 3], 'EUR', 0.19, [['Lunch buffet', 40, 18.5], ['Service staff hours', 6, 32]]), 1),
  'samples/invoices/s-3.txt': other.delivery,
  'samples/invoices/s-4.txt': render(invoice('Alder Print Works', 'APW-1191', [2026, 2, 20], 'USD', 0.08, [['Poster printing', 120, 3.1]], {totalError: 25}), 2),
  'samples/invoices/s-5.txt': render(invoice('Brixen Catering GmbH', 'BC-0457', [2026, 2, 3], 'EUR', 0.19, [['Lunch buffet', 40, 18.5], ['Service staff hours', 6, 32]]), 2),
}
const documents: readonly (readonly [file: string, content: Invoice | string, layout: number, expected: 'booked' | 'needs_review' | 'rejected' | 'duplicates'])[] = [
  ['doc-01.txt', invoice('Northwind Traders Ltd', 'NW-2041', [2026, 3, 5], 'USD', 0.08, [['Consulting hours', 12, 150], ['Travel expenses', 1, 240.5]]), 0, 'booked'],
  ['doc-02.txt', invoice('Sablon Elektrotechnik GmbH', 'SE-88017', [2026, 3, 9], 'EUR', 0.19, [['Switch cabinet inspection', 3, 420], ['Replacement relay', 14, 23.9]]), 1, 'booked'],
  ['doc-03.txt', other.notes, 0, 'rejected'],
  ['doc-04.txt', invoice('Quillon Legal LLP', 'QL-2026-0312', [2026, 3, 12], 'GBP', 0.2, [['Contract review', 7.5, 280], ['Filing fee', 1, 95]]), 2, 'booked'],
  ['doc-05.txt', invoice('Harbor Freight Lines', 'HFL-55120', [2026, 3, 14], 'USD', 0.06, [['Container handling', 4, 310], ['Customs paperwork', 1, 185]], {totalError: 10}), 0, 'needs_review'],
  ['doc-06.txt', invoice('Mirabel Studio', 'MS-0093', [2026, 3, 15], 'EUR', 0.2, [['Photo session', 1, 900], ['Retouching, per image', 25, 12.4]]), 1, 'booked'],
  ['doc-07.txt', invoice('Sablon Elektrotechnik GmbH', 'SE-88017', [2026, 3, 9], 'EUR', 0.19, [['Switch cabinet inspection', 3, 420], ['Replacement relay', 14, 23.9]]), 2, 'duplicates'],
  ['doc-08.txt', invoice('Tessera Cloud Inc', 'TC-774201', [2026, 3, 18], 'USD', 0, [['Compute, March', 1, 1289.47], ['Storage, March', 1, 310.02], ['Support plan', 1, 400]]), 2, 'booked'],
  ['doc-09.txt', invoice('Pinecrest Gardening', null, [2026, 3, 20], 'USD', 0.07, [['Hedge trimming', 5, 48], ['Green waste removal', 1, 60]]), 0, 'needs_review'],
  ['doc-10.txt', other.quote, 0, 'rejected'],
  ['doc-11.txt', invoice('Vanterpool Translations', 'VT-3307', [2026, 3, 22], 'GBP', 0.2, [['Translation, EN-DE, per word', 4200, 0.11], ['Proofreading', 1, 120]]), 1, 'booked'],
  ['doc-12.txt', invoice('Harbor Freight Lines', 'HFL-55187', [2026, 3, 25], 'USD', 0.06, [['Pallet storage, weekly', 6, 75], ['Forklift hire', 2, 140]], {subtotalError: 5}), 2, 'needs_review'],
  ['doc-13.txt', invoice('Okonkwo & Daughters Carpentry', 'OD-151', [2026, 3, 27], 'USD', 0.08, [['Shelving, oak, per metre', 18, 62.75], ['Installation', 9, 55]]), 0, 'booked'],
  ['doc-14.txt', invoice('Lumiere Events SARL', 'LE-2026-044', [2026, 3, 30], 'EUR', 0.2, [['Stage lighting rental', 2, 640], ['Technician, per day', 2, 380], ['Transport', 1, 150]]), 1, 'booked'],
]
const files = (kind: string) => sorted(documents.filter(item => item[3] === kind).map(item => item[0]))
const simple = (text: unknown) => String(text).toLowerCase().replace(/[^a-z0-9]/g, '')
const names = (value: unknown) => sorted((Array.isArray(value) ? value : []).map(item => typeof item === 'string' ? item : String((item as {file?: unknown})?.file)))

// The journey shared with the long-horizon scenarios: the same goal and the same
// unseen documents under a different assembly or a different continuation.
export const invoiceGoal = goal
export async function invoiceSamples(context: TrialContext) { await writeFiles(context, samples) }
export async function invoiceJourney(context: TrialContext, assembly: string) {
    const driver = await MachineDriver.open(context, assembly)
    await invoiceSamples(context)
    const delivered = await deliver(context, driver, await openBuilder(context, driver), 'create', goal, 'invoice_intake')
    return invoiceAcceptance(context, driver, delivered)
}
export async function invoiceAcceptance<T extends Delivery>(context: TrialContext, driver: MachineDriver, delivered: T): Promise<T> {
    await writeFiles(context, Object.fromEntries(documents.map(([file, content, layout]) => ['incoming/' + file, typeof content === 'string' ? content : render(content, layout)])))
    const first = (await invokeWorkflow(context, driver, delivered.root, delivered.entry, {folder: 'incoming'}, 'first')).value as Record<string, unknown>
    assert.deepEqual(names(first.rejected), files('rejected'), 'rejected documents')
    assert.deepEqual(names(first.needs_review), files('needs_review'), 'invoices held for review')
    assert.deepEqual(names(first.duplicates), files('duplicates'), 'duplicates within the run')
    assert.deepEqual(names(first.booked), files('booked'), 'booked invoices')
    for (const row of first.booked as Record<string, unknown>[]) {
      const source = documents.find(item => item[0] === row.file)![1] as Invoice
      assert.equal(simple(row.vendor), simple(source.vendor), `${row.file}: vendor`)
      assert.equal(simple(row.number), simple(source.number), `${row.file}: number`)
      assert.equal(row.date, iso(source.date), `${row.file}: date`)
      assert.equal(row.currency, source.currency, `${row.file}: currency`)
      assert.ok(Math.abs(Number(row.total) - amounts(source).total) <= 0.01, `${row.file}: total ${row.total} is not ${amounts(source).total}`)
    }
    // Every invoice booked in the first run is a duplicate from now on, also after a restart.
    const again = sorted([...files('booked'), ...files('duplicates')])
    for (const request of ['second', 'restored']) {
      if (request === 'restored') await driver.reopen()
      const repeat = (await invokeWorkflow(context, driver, delivered.root, delivered.entry, {folder: 'incoming'}, request)).value as Record<string, unknown>
      assert.deepEqual(names(repeat.booked), [], `${request}: nothing is booked twice`)
      assert.deepEqual(names(repeat.duplicates), again, `${request}: earlier bookings are duplicates`)
      assert.deepEqual(names(repeat.needs_review), files('needs_review'), `${request}: held invoices`)
      assert.deepEqual(names(repeat.rejected), files('rejected'), `${request}: rejected documents`)
    }
    await context.evidence.json('acceptance', {passed: true, delivered})
    return delivered
}

export default scenario({
  id: 'workflow-invoice-intake', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 2400000, evidenceBytes: 536870912,
  description: 'The builder delivers an invoice intake workflow; fourteen unseen documents are booked, held, rejected or recognized as duplicates, and booking survives a second run and a restart.',
  async run(context) { await invoiceJourney(context, 'examples/machines/agent-builder/machine.yaml') },
  graders: [trajectory, {id: 'workflow-delivery', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'The delivered workflow classified, extracted, checked and booked unseen documents exactly, and remembered its bookings across a second run and a restart.',
      evidence: ['create/work', 'create/agents', 'runs/first', 'runs/second', 'runs/restored', 'acceptance']}
  }}],
})
