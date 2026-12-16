import {readFile} from 'node:fs/promises'
import {HistorySnapshot} from '../../sdk/node/index.ts'
import {runSessions} from './sessions.mjs'

const [payments, deliveries] = process.argv.slice(2)
if (!payments || !deliveries) throw new Error('Pass the payment-trace and delivery-claim entry bindings.')
const packet = new Blob([await readFile(new URL('./delivery-claim/shipment-packet.zip', import.meta.url))], {type: 'application/zip'})
const files = [{at: '/packet', filename: 'shipment-packet.zip', body: packet}]
const cases = [
  {remittance: 'WIRE-731', expected: 'unapplied_cash', cents: '15000'},
  {remittance: 'WIRE-732', expected: 'reconciled', cents: '0'},
  {remittance: 'WIRE-733', expected: 'investigate', cents: '0'},
  {remittance: 'WIRE-734', expected: 'unapplied_cash', cents: '6000'},
  {remittance: 'WIRE-799', expected: 'investigate'},
  {shipment: 'DN-481', expected: 'shortage', receipt: 'T-813'},
  {shipment: 'DN-482', expected: 'complete', receipt: 'T-814'},
  {shipment: 'DN-499', expected: 'needs_review'}
]

await runSessions(cases.length, cases.length, index => {
  const {remittance, shipment} = cases[index]
  return remittance ? {binding: payments, input: {remittance, ledgerPath: 'receivables.sqlite'}, persist: true}
    : {binding: deliveries, input: {shipment, packet: null}, files, persist: true}
}, async (index, {session, value, error}, client) => {
  const {remittance, shipment, expected, cents, receipt} = cases[index]
  const byCall = new Map()
  let exhibit
  if (session) {
    const history = await HistorySnapshot.open(client.history, {sessionId: session}, AbortSignal.timeout(30000))
    for await (const page of history) {
      for (const entry of page.entries) {
        if (entry.type === 'call.input' && ['sqlite.read', 'archive.read', 'pdf.read', 'pdf.edit'].includes(entry.binding)) {
          const {query, index, pages} = entry.input
          byCall.set(entry.call, {tool: entry.binding, query, index, pages})
        } else if (entry.type === 'call.outcome' && byCall.has(entry.call)) {
          const call = byCall.get(entry.call)
          call.status = entry.outcome.status
          if (call.query) call.rows = entry.outcome.value?.result?.rows?.length
        } else if (entry.type === 'io.output') {
          const part = entry.content?.parts?.find(item => item.mediaType === 'application/pdf')
          if (part) exhibit = {position: entry.position, ref: part.file.$ref, filename: part.filename}
        }
      }
    }
  }
  const calls = [...byCall.values()]
  const completed = calls.filter(call => call.status === 'completed')
  const status = value?.disposition ?? value?.status
  const grounded = remittance
    ? completed.some(call => call.query?.parameters?.[0]?.value === remittance && (cents === undefined ? call.rows === 0 : call.rows > 0))
      && value?.evidence?.unallocatedCents === cents
    : completed.some(call => call.tool === 'archive.read')
      && (!receipt || (completed.some(call => call.tool === 'pdf.read') && value?.page === 2 && value.evidence?.includes(receipt)))
      && Boolean(exhibit) === (expected === 'shortage')
  const passed = !error && status === expected && grounded
  console.log(JSON.stringify({case: remittance ?? shipment, session, expected, status, passed, calls, exhibit, error}))
  if (!passed) process.exitCode = 1
})
