import assert from 'node:assert/strict'
import {mkdir, readFile, readdir} from 'node:fs/promises'
import {join, dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import type {DesktopSession} from '../windows/session.ts'
import resetPresentation from './reset-presentation.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const runtime = join(dirname(await session.app.evaluate(() => process.execPath)), 'resources/runtime/host')
  const {HostComputerResource} = await import(pathToFileURL(join(runtime, 'components/computer/host-resource.ts')).href) as typeof import('../../components/computer/host-resource.ts')
  const {openHost, hostPath, wslDistributions} = await import(pathToFileURL(join(runtime, 'components/computer/host-location.ts')).href) as typeof import('../../components/computer/host-location.ts')
  const distribution = (await wslDistributions(session.signal))[0]
  assert.ok(distribution, 'This packaged lifecycle witness requires the nominated Windows/WSL boundary')
  const endpoint = {kind: 'wsl' as const, distribution, principal: ''}
  const observer = await openHost(endpoint, session.signal)
  try {endpoint.principal = (await observer.request<{principal: string}>({action: 'info'}, session.signal)).principal}
  finally {await observer.close()}
  const root = join(session.profile, 'native-reset-witness'), routes = join(root, 'routes'), workspace = join(root, 'workspace')
  await mkdir(workspace, {recursive: true})
  const nativeWorkspace = await hostPath(endpoint, workspace, session.signal)
  let resource = await HostComputerResource.open('reset-witness', endpoint, routes, nativeWorkspace, session.signal)
  const times: Record<string, number> = {}
  try {
    await assert.rejects(readdir(routes), {code: 'ENOENT'})
    const started = performance.now()
    await resource.close()
    times.idleCloseMs = performance.now() - started
    assert.ok(times.idleCloseMs < 750, 'Idle native cleanup cannot wait for the forced-exit deadline')
    await HostComputerResource.erase(routes)
    resource = await HostComputerResource.open('reset-witness', endpoint, routes, nativeWorkspace, session.signal)
    const handle = await resource.own('original', {command: resource.runtime,
      args: ['-e', 'require("node:fs").appendFileSync("starts", "once\\n");console.log("ready");setInterval(()=>{},1000)'],
      cwd: nativeWorkspace, timeout: 20000, bytes: 65536}, [], session.signal)
    assert.equal((await readdir(routes)).length, 1)
    await session.wait(() => handle.observe(0, 100, session.signal), value => value.stdout.includes('ready'))
    await resource.close()
    assert.equal(handle.finished, true)
    assert.equal(handle.cleanupFailure, undefined)
    const erasing = performance.now()
    await HostComputerResource.erase(routes)
    times.processEraseMs = performance.now() - erasing
    assert.equal(await readFile(join(workspace, 'starts'), 'utf8'), 'once\n')
    await assert.rejects(readdir(routes), {code: 'ENOENT'})
  } finally {await resource.close()}
  await session.evidence.json('native-lifecycle', {times, noIdleRoute: true, exactProcessStopped: true, noReplay: true})
  // The shared UI journey verifies actual reset admission, refusal, exact one
  // dispatch, preserved setup and automatic return to usable Home.
  await resetPresentation(session)
}
