function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Expected a calendar date (YYYY-MM-DD).')
  const time = Date.parse(value + 'T00:00:00Z')
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) throw new Error('Invalid calendar date: ' + value)
  return time / 86400000
}

function cents(value) {
  if (!Number.isSafeInteger(value)) throw new Error('Invoice exceeds exact integer arithmetic.')
  return value
}

/** @param {{invoice: string, shipment: string, currency: "USD", serviceDate: string, containers: string[], tariffs: {ref: string, charge: string, from: string, until: string, terms: string, [key: string]: unknown}[], lines: {id: string, charge: string, container?: string, billedCents: number, [key: string]: unknown}[], equipment: {container: string, freeThrough: string, returned: string, source: string, [key: string]: unknown}[], [key: string]: unknown}} argument */
export async function audit(argument, ctx) {
  if (argument.invoice.length < 1) throw new RangeError("Invalid invoice")
  if (argument.shipment.length < 1) throw new RangeError("Invalid shipment")
  if (argument.containers.length < 1 || new Set(argument.containers).size !== argument.containers.length || argument.containers.some(item => item.length < 1)) throw new RangeError("Invalid containers")
  if (argument.tariffs.some(item => item.ref.length < 1 || item.terms.length < 1)) throw new RangeError("Invalid tariffs")
  if (argument.lines.length < 1 || argument.lines.some(item => item.id.length < 1 || !Number.isInteger(item.billedCents) || item.billedCents < 0)) throw new RangeError("Invalid lines")
  if (argument.equipment.some(item => item.source.length < 1)) throw new RangeError("Invalid equipment")
  const {invoice, shipment, currency, serviceDate, containers, tariffs, lines, equipment} = argument
  const date = day(serviceDate)
  const active = tariffs.filter(rate => {
    const start = day(rate.from), end = day(rate.until)
    if (end <= start) throw new Error('Tariff validity must be a nonempty interval.')
    return start <= date && date < end
  })
  if (new Set(lines.map(line => line.id)).size !== lines.length) throw new Error('Duplicate invoice line ID.')
  const events = new Map(equipment.map(event => [event.container, event]))
  if (events.size !== equipment.length || equipment.some(e => !containers.includes(e.container))) throw new Error('Ambiguous equipment inventory.')
  const findings = []
  let overbilledCents = 0, underbilledCents = 0
  // Two rows billing the same charge and scope cannot both be independently priced at the full tariff.
  const scopes = new Map()
  const chargeLines = new Map()
  // Read each effective clause once, even when several invoice lines share it.
  const interpretations = new Map()
  async function interpret(rate) {
    const [basis, reading] = await Promise.all([ctx.call('billing_basis', rate.terms), ctx.call('read_rate', rate.terms)].map(async child => {
      const outcome = await (await child).wait()
      if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome))
      return outcome.value
    }))
    const price = reading.price
    if (!price || basis === 'unresolved') return null
    const amount = [...rate.terms.matchAll(/(?:\bUSD\s*|\$)(\d+)(?:\.(\d{2}))?(?!\d|[.,]\d)/g)].find(match => match[0] === price)
    if (!amount) return null
    return {...rate, basis, price, unitCents: cents(Number(amount[1]) * 100 + Number(amount[2] ?? 0))}
  }
  await Promise.all([...new Set(lines.map(line => line.charge))].map(async charge => {
    const matches = active.filter(rate => rate.charge === charge)
    if (matches.length === 1) interpretations.set(charge, await interpret(matches[0]))
  }))
  const priced = []
  for (const line of lines) {
    const rate = interpretations.get(line.charge)
    if (!rate) {
      priced.push({line})
      continue
    }
    const key = JSON.stringify([rate.charge, line.container ?? null])
    scopes.set(key, (scopes.get(key) ?? 0) + 1)
    chargeLines.set(rate.charge, (chargeLines.get(rate.charge) ?? 0) + 1)
    priced.push({line, rate, key})
  }
  for (const {line, rate, key} of priced) {
    const row = {line: line.id, billedCents: cents(line.billedCents)}
    const overlapsAggregate = rate?.basis === 'container' && chargeLines.get(rate.charge) > 1
      && scopes.has(JSON.stringify([rate.charge, null]))
    if (!rate || scopes.get(key) !== 1 || overlapsAggregate || (line.container !== undefined && !containers.includes(line.container))
      || (rate.basis === 'day' && !line.container) || (rate.basis === 'bill' && line.container !== undefined)) {
      findings.push({...row, status: 'needs_review', reason: 'unresolved_tariff_or_scope'})
      continue
    }
    let units = rate.basis === 'container' && !line.container ? containers.length : 1
    let source = rate.ref
    if (rate.basis === 'day') {
      let event = events.get(line.container)
      if (!event) {
        await ctx.io.write({action: 'request_gate_record', invoice, line: line.id, container: line.container})
        const reply = await ctx.io.read()
        if (!reply.done && reply.value?.container === line.container && typeof reply.value.source === 'string' && reply.value.source.trim()) {
          event = reply.value
          events.set(line.container, event)
        }
      }
      if (!event) {
        findings.push({...row, status: 'needs_review', reason: 'missing_gate_record'})
        continue
      }
      units = Math.max(0, day(event.returned) - day(event.freeThrough))
      source = event.source
    }
    const expectedCents = cents(units * cents(rate.unitCents)), delta = cents(row.billedCents - expectedCents)
    overbilledCents = cents(overbilledCents + Math.max(0, delta))
    underbilledCents = cents(underbilledCents + Math.max(0, -delta))
    findings.push({...row, tariff: rate.ref, source, price: rate.price, basis: rate.basis, units, expectedCents, differenceCents: delta,
      status: delta > 0 ? 'draft_dispute' : delta < 0 ? 'underbilled' : 'matched'})
  }
  return {invoice, shipment, serviceDate, currency, overbilledCents, underbilledCents, findings}
}
