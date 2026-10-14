import {guardWorkload} from '../../scripts/workload.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {History} from '../../machine/history/history.ts'
import {isObject} from '../../utils/object.ts'

// Explicit, read-only inspection of one retained call. No execution, source
// mutation, retry or full-state output. Invoke only on an owned closed fixture.
await guardWorkload()
const [path, id] = process.argv.slice(2)
if (!path || !id || process.argv.length !== 4) throw new Error('Usage: history-call.ts <closed-history.sqlite> <exact-call-id>')
const history = await History.open(new FileStore(path, {readOnly: true}), () => {throw new Error('Expected retained fixture History')})
try {
  let found = false
  for (const commit of [...history.commits].reverse()) {
    for (const event of commit.events) {
      if (!isObject(event) || event.type !== 'execution.stepped' || !Array.isArray(event.calls)) continue
      const call = event.calls.find(call => isObject(call) && call.id === id)
      if (!isObject(call)) continue
      const args = call.args === null ? null : typeof call.args === 'string' ? await history.value(call.args) : undefined
      if (args === undefined) throw new Error('Retained call arguments are invalid')
      console.log(JSON.stringify({id, sequence: commit.sequence, target: isObject(call.target) ? call.target.id : null, args}))
      found = true; break
    }
    if (found) break
  }
  if (!found) throw new Error('Exact call is absent from this fixture History')
} finally {await history.close()}
