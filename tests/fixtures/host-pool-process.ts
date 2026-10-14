import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {HostPool} from '../../composition/host-pool.ts'

const [root, bundlePath] = process.argv.slice(2)
if (!root || !bundlePath) throw new Error('Expected isolated state root and assembly bundle')
const bundle = await readFile(bundlePath), pool = new HostPool(root, 1, 32)
const stop = () => {void pool.close().catch(() => {process.exitCode = 1})}
process.once('SIGTERM', stop)
try {
  const uses = ['first', 'second'].map(name => pool.open(name, {bundle, token: name.padEnd(48, '-'),
    components: {state: join(root, name + '.sqlite'), workspace: join(root, name), environment: {}}}))
  console.log(JSON.stringify({hosts: await Promise.all(uses.map(use => use.ready))}))
  await Promise.all(uses.map(use => use.closed))
} finally {
  process.removeListener('SIGTERM', stop)
  await pool.close()
}
