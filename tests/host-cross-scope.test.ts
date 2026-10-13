import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm, readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {HostComputerResource} from '../components/computer/host-resource.ts'
import {openHost, hostPath, wslDistributions, type HostInformation} from '../components/computer/host-location.ts'

test('Windows owns a WSL process in native private storage and retains its exact reset route', {skip: process.platform !== 'win32', timeout: 60000}, async t => {
  const distribution = (await wslDistributions(AbortSignal.timeout(10000)))[0]
  if (!distribution) {t.skip('No WSL distribution is installed'); return}
  const endpoint = {kind: 'wsl' as const, distribution, principal: ''}, signal = () => AbortSignal.timeout(20000)
  const observer = await openHost(endpoint, signal())
  const information = await observer.request<HostInformation>({action: 'info'}, signal())
  await observer.close(); endpoint.principal = information.principal
  const root = await mkdtemp(join(tmpdir(), 'berry-native-scope-')), routes = join(root, 'routes')
  const workspace = await hostPath(endpoint, root, signal())
  const resource = await HostComputerResource.open('native-test', endpoint, routes, workspace, signal())
  t.after(async () => {await resource.close(); await HostComputerResource.erase(routes); await rm(root, {recursive: true, force: true})})
  await assert.rejects(readdir(routes), {code: 'ENOENT'}, 'Discovery must not create a process cleanup obligation')
  await HostComputerResource.erase(routes)
  const handle = await resource.own('one', {command: resource.runtime, args: ['-e',
    'require("node:fs").appendFileSync("starts", "once\\n"); console.log("ready"); setInterval(()=>{},1000)'],
  cwd: workspace, timeout: 20000, bytes: 65536}, [], signal())
  assert.equal((await readdir(routes)).length, 1, 'The original route must be durable before the process is launched')
  for (let index = 0; index < 30; index++) {
    const result = await handle.observe(0, 250, signal())
    if (result.stdout.includes('ready')) break
  }
  assert.equal(await readFile(join(root, 'starts'), 'utf8'), 'once\n')
  await handle.stop()
  assert.equal(handle.finished, true)
  assert.equal(handle.cleanupFailure, undefined)
  const restored = await HostComputerResource.open('native-test', endpoint, routes, workspace, signal())
  try {
    const original = await restored.attach('one')
    assert.equal((await original.read()).state, 'exited')
    assert.equal(await readFile(join(root, 'starts'), 'utf8'), 'once\n')
  } finally {await restored.close()}
  await HostComputerResource.erase(routes)
  await assert.rejects(readdir(routes), {code: 'ENOENT'})
})
