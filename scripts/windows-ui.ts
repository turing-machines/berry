import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {randomBytes} from 'node:crypto'
import {spawn, spawnSync} from 'node:child_process'
import {agentFixture} from '../tests/fixtures/agent-ui.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Api} from '../clients/shared/api.ts'

const directory = mkdtempSync(join(tmpdir(), 'berry-windows-ui-'))
console.log(`Independent presentation witness: ${directory}`)
const fixture = await agentFixture(join(directory, 'machine.sqlite'))
const token = randomBytes(32).toString('hex')
const executable = process.env.BERRY_DESKTOP_EXECUTABLE
const clientPort = Number(process.env.BERRY_CLIENT_PORT ?? 18891)
const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
const assets = executable ? undefined : await serveAssets(resolve('clients/app/dist'), clientPort)
const client = assets?.url ?? `http://127.0.0.1:${clientPort}`
const host = new Host(fixture.machine, {token, entry: fixture.entry, clientOrigin: client,
  limits: {calls: 128, steps: 512, concurrency: 4, timeout: 300000}}, new SystemClock())
try {
  const machine = await host.listen(), api = new Api({url: machine, token}, fetch)
  const signal = AbortSignal.timeout(20000)
  for (let index = 0; index < 10; index++) await api.startAgent(fixture.tutor.id, `window-${index}`, signal)
  const translate = (path: string) => {
    if (!executable || process.platform === 'win32') return path
    const value = spawnSync('wslpath', ['-w', resolve(path)], {encoding: 'utf8'})
    assert.equal(value.status, 0); return value.stdout.trim()
  }
  const configuration = join(directory, 'configuration.json')
  writeFileSync(configuration, JSON.stringify({machine, token, client, artifacts: translate(directory), ...(executable ? {executable} : {})}), {mode: 0o600})
  const node = executable ? process.env.BERRY_WINDOWS_NODE : process.execPath
  if (!node) throw new Error('BERRY_WINDOWS_NODE is required for Windows acceptance')
  const child = spawn(node, [translate(resolve('clients/app/scripts/windows.mjs')), translate(configuration)], {stdio: 'inherit', timeout: 240000})
  const status = await new Promise<number | null>((done, fail) => {child.once('error', fail); child.once('exit', done)})
  assert.equal(status, 0)
  assert.equal(fixture.requests.length, 12, 'Only twelve explicit messages perform work across all views')
  assert.equal((await api.instances(AbortSignal.timeout(5000))).length, 10, 'Presentation cannot create instances')
  console.log('PASS: 2/5/10 independent presentations, isolated drafts, delayed delivery, navigation, close/reopen and exact identity')
} finally {await host.close(); await assets?.close()}
