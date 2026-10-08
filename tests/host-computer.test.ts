import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {HostBridge} from '../adapters/discovery/bridge.ts'
import {ProcessOwners} from '../components/computer/owner.ts'

test('host transport loss preserves one original process and attach confirms stop without replay', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-')), workspace = join(directory, 'workspace'), owners = join(directory, 'owners'), marker = join(workspace, 'starts')
  await mkdir(workspace)
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined
    && ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'USERNAME', 'APPDATA', 'LOCALAPPDATA'].includes(name.toUpperCase()))) as Record<string, string>
  const bridges: HostBridge[] = []
  const open = () => {const bridge = new HostBridge({command: process.execPath, args: [fileURLToPath(new URL('../components/computer/host-worker.ts', import.meta.url))], environment}); bridges.push(bridge); return bridge}
  t.after(async () => {await Promise.allSettled(bridges.map(bridge => bridge.close())); await rm(directory, {recursive: true, force: true})})
  const signal = () => AbortSignal.timeout(10000), configure = {action: 'configure', component: 'foreign-computer', directory: owners, workspace}
  const first = open()
  const configuration = await first.request(configure, signal())
  const script = 'require("node:fs").appendFileSync(process.argv[1],"one\\n"); process.stdout.write("ready\\n"); setInterval(()=>{},1000)'
  await first.request({action: 'own', call: 'original', launch: {command: process.execPath, args: ['-e', script, marker], cwd: workspace, timeout: 15000, bytes: 65536}, environment: []}, signal())
  for (let i = 0; i < 30; i++) {
    const result = await first.request<{observation: {stdout: string}}>({action: 'observe', call: 'original', after: 0, milliseconds: 100}, signal())
    if (result.observation.stdout.includes('ready')) break
  }
  assert.equal(await readFile(marker, 'utf8'), 'one\n')
  await first.close()
  await assert.rejects(ProcessOwners.erase(owners), /unconfirmed/)
  const restored = open()
  assert.deepEqual(await restored.request(configure, signal()), configuration)
  await restored.request({action: 'attach', call: 'original'}, signal())
  await restored.request({action: 'stop', call: 'original'}, signal())
  assert.equal(await readFile(marker, 'utf8'), 'one\n', 'Neither attach nor loss can start another process')
  await ProcessOwners.erase(owners)
})

test('completed host turns release connection capacity while original duplicate calls refuse', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-capacity-')), workspace = join(directory, 'workspace'), owners = join(directory, 'owners')
  await mkdir(workspace)
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined
    && ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'USERNAME', 'APPDATA', 'LOCALAPPDATA'].includes(name.toUpperCase()))) as Record<string, string>
  const bridge = new HostBridge({command: process.execPath, args: [fileURLToPath(new URL('../components/computer/host-worker.ts', import.meta.url))], environment})
  t.after(async () => {await bridge.close(); await rm(directory, {recursive: true, force: true})})
  const signal = () => AbortSignal.timeout(10000)
  await bridge.request({action: 'configure', component: 'foreign-computer', directory: owners, workspace}, signal())
  for (let i = 0; i < 10; i++) {
    const request = {action: 'own', call: 'turn-' + i, launch: {command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd: workspace, timeout: 10000, bytes: 65536}, environment: []}
    await bridge.request(request, signal())
    await assert.rejects(bridge.request(request, signal()), /no launch was repeated/)
    await bridge.request({action: 'stop', call: request.call}, signal())
  }
  await ProcessOwners.erase(owners)
})
