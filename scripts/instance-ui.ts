import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { instanceUIFixture } from '../tests/fixtures/instance-ui.ts'
import { Host } from '../composition/host.ts'

const directory = mkdtempSync(join(tmpdir(), 'berry-instance-ui-'))
console.log(`Instance UI witness: ${directory}`)
const f = await instanceUIFixture()
await f.machine.selectInstallation('notebook', 0, f.root)
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = await serveAssets(resolve('clients/app/dist'), 0)
const token = randomBytes(32).toString('hex')
// Keep the test notebook in the ordinary installed launcher, independently of
// the configured primary entry's one-chat client policy.
const entry = f.machine.installations.find(item => item.root === f.root)!.installation.exports.find(item => item.name === 'save')!
const host = new Host(f.machine, {token, entry, clientOrigin: assets.url,
  limits: {calls: 32, steps: 96, concurrency: 2, timeout: 180000}}, f.clock, [f.ui.resource])
try {
  const machine = await host.listen(), config = join(directory, 'configuration.json')
  writeFileSync(config, JSON.stringify({client: assets.url, machine, token, artifacts: directory}), {mode: 0o600})
  const child = spawn(process.execPath, ['clients/app/scripts/instance-ui.mjs', config], {stdio: 'inherit', timeout: 90000})
  const status = await new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('exit', resolve)})
  assert.equal(status, 0)
  const publications = await f.ui.surfaces.list()
  assert.equal(publications.length, 2)
  assert.equal(new Set(publications.map(item => item.instanceId)).size, 2)
  assert.deepEqual(await Promise.all(publications.map(async p => (await f.machine.state!.get('user', `notes:${p.instanceId}`)).value)),
    [['graphics A'], ['conversation B']])
  assert.equal(f.requests.length, 4, 'Only two explicit chat messages generate, with one tool result each')
  console.log('PASS: two instances, shared chat/graphical data, explicit attachment, no rendering inference')
} finally {await host.close(); await f.close(); await assets.close()}
