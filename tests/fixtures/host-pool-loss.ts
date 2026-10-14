import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {Worker} from 'node:worker_threads'
import {ResidentHosts as HostPool} from '../../composition/resident-hosts.ts'

const [root, bundlePath, mode] = process.argv.slice(2)
if (!root || !bundlePath || !['opening', 'committed', 'running'].includes(mode!)) throw new Error('Expected isolated root, bundle and failure point')
const bundle = await readFile(bundlePath), pool = new HostPool(root, 1, 32)
const original = Worker.prototype.postMessage, lost = Promise.withResolvers<void>()
let armed = false
Worker.prototype.postMessage = function(...args: Parameters<Worker['postMessage']>) {
  const request = args[0]
  if (armed && (request?.operation === 'append' || request?.operation === 'batch')) {
    armed = false
    console.log(JSON.stringify({stage: 'storage-loss'}))
    if (mode === 'committed') {
      this.removeAllListeners('message')
      this.once('message', () => {void this.terminate().then(() => lost.resolve(), lost.reject)})
      original.apply(this, args)
    } else void this.terminate().then(() => lost.resolve(), lost.reject)
    return
  }
  original.apply(this, args)
}
const start = (name: string) => pool.open(name, {bundle, token: name.padEnd(48, '-'),
  components: {workspace: join(root, name), state: join(root, name + '.sqlite'), environment: {}}})
const first = start('first'), endpoint = await first.ready
const second = start('second')
void second.ready.catch(() => {})
let request: Promise<unknown> | undefined
if (mode !== 'running') {
  const other = await second.readable
  console.log(JSON.stringify({stage: 'identities', machines: [endpoint.machineId, other.machineId]}))
  armed = true
} else {
  const other = await second.ready
  console.log(JSON.stringify({stage: 'identities', machines: [endpoint.machineId, other.machineId]}))
  armed = true
  request = fetch(endpoint.url + '/executions', {method: 'POST', headers: {
    'content-type': 'application/json', authorization: 'Bearer ' + 'first'.padEnd(48, '-')},
    body: JSON.stringify({requestId: 'before-loss', input: 'retained once'}), signal: AbortSignal.timeout(5000)}).catch(() => {})
}
await lost.promise
console.log(JSON.stringify({stage: 'closing'}))
try {await pool.close(); console.log(JSON.stringify({stage: 'released', failure: false}))}
catch {console.log(JSON.stringify({stage: 'released', failure: true}))}
await request
Worker.prototype.postMessage = original
