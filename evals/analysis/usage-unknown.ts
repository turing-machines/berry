import {guardWorkload} from '../../scripts/workload.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {Redactor, credentials} from '../evidence.ts'

// Inspect original unknown receipts in an owned, closed fixture. No dispatch,
// ledger edits, inferred invoice or output of request bodies/credentials.
await guardWorkload()
const [path] = process.argv.slice(2)
if (!path || process.argv.length !== 3) throw new Error('Usage: usage-unknown.ts <closed-fixture.sqlite>')
const history = await History.open(new FileStore(path, {readOnly: true}), () => {throw new Error('Expected original fixture History')})
const redactor = new Redactor(credentials(process.env))
try {
  const state = new State(history), selected = new Map<string, Json>()
  let after: string | undefined
  for (;;) {
    const keys = state.keys('model-usage', undefined, after, 128)
    for (const key of keys) {
      const value = (await state.get('model-usage', key)).value
      if (isObject(value) && isObject(value.cost) && value.cost.usd === null) selected.set(key, value)
    }
    if (keys.length < 128) break
    after = keys.at(-1)
  }
  const calls = new Map<string, string>()
  for (const commit of history.commits) for (const event of commit.events) {
    if (!isObject(event) || !Array.isArray(event.calls)) continue
    for (const call of event.calls) if (isObject(call) && typeof call.id === 'string' && selected.has(address(call.id))) calls.set(address(call.id), call.id)
  }
  const generationIds = (value: Json): string[] => typeof value === 'string' ? /^gen-[\w.-]+$/.test(value) ? [value] : []
    : Array.isArray(value) ? value.flatMap(generationIds) : isObject(value) ? Object.values(value).flatMap(generationIds) : []
  for (const [key, value] of selected) if (isObject(value)) console.log(JSON.stringify({key, call: calls.get(key),
    connection: value.connection, cost: value.cost, provisionalUSD: value.provisional_usd ?? null,
    generationIds: [...new Set(generationIds(value))],
    error: isObject(value.evidence) ? redactor.value(value.evidence) : null}))
} finally {await history.close()}
