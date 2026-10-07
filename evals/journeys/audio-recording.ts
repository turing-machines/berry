import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import type {DesktopSession} from '../windows/session.ts'
import {buildComposition} from '../../native/build.ts'
import type {DeviceInventory} from '../../machine/device.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {AudioRecordingResult} from '../../machine/audio.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'

export default async function run(session: DesktopSession, input: {endpoint: string}) {
  assert.ok(typeof input.endpoint === 'string' && input.endpoint)
  await session.connectLocal()
  const components = await session.api.resource('components', session.signal) as unknown as ComponentSnapshot
  const selected = components.permissions!.selected
  await session.api.resource('components', session.signal, {action: 'permissions', version: selected.version,
    permissions: [...new Set([...selected.permissions, 'windows-audio.record'])]})
  await session.close(); await session.launch(); await session.connectLocal()
  const tools = ['windows-audio.devices', 'windows-audio.record']
  const source = `---
name: recording_witness
description: Observe one explicitly selected task-scoped recording without inference.
language: javascript
tools: [windows-audio.devices, windows-audio.record]
---
export default async function(input, tools) {
  if (input.action === 'devices') return tools['windows-audio.devices']({});
  try {return await tools['windows-audio.record']({device:input.device,seconds:input.seconds});}
  catch (error) {if (!error.outcome) throw error; return error.outcome.content;}
}`
  const root = await session.api.admit(buildComposition([{path: 'recording_witness.md', content: source}], 'recording_witness', [], tools), session.signal)
  const prepared = await session.api.prepare(root, tools, session.signal)
  let sequence = 0
  const start = (value: Json) => session.api.invoke(prepared.root, 'recording_witness', 'recording-' + ++sequence, session.signal, value)
  const done = (id: string) => session.wait(() => session.api.inspect(id, session.signal), view => view.outcome !== null)
  const inventory = (await done(await start({action: 'devices'}))).outcome!.content as DeviceInventory
  const device = inventory.devices.find(item => item.device.observation.locator === input.endpoint)?.device.reference
  assert.ok(device, 'Authorized microphone is absent; no default substitution')
  await session.evidence.json('selection', {endpoint: input.endpoint, device})
  const recording = async (seconds: number) => {
    const id = await start({device, seconds})
    const view = await session.wait(() => session.api.inspect(id, session.signal), view => view.calls.some(call => call.dispatched))
    return {id, use: view.calls.find(call => call.target?.id === 'windows-audio.record')!.id}
  }
  const first = (use: string) => session.wait(() => session.api.read(use, 0, session.signal), page => page.records.some(record => record.direction === 'output'))
  const connection = JSON.parse(await readFile(join(session.profile, 'machine/connection.json'), 'utf8'))
  assert.ok(Number.isSafeInteger(connection.pid) && connection.pid > 0)
  const nativeOwner = async () => {
    const result = await promisify(execFile)(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', `$items = @(Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${connection.pid}' | Where-Object Name -eq 'wasapi.exe' | ForEach-Object { $p = Get-Process -Id $_.ProcessId; @{pid=$p.Id; started=$p.StartTime.ToUniversalTime().Ticks.ToString()} }); ConvertTo-Json -Compress -InputObject $items`],
      {encoding: 'utf8', timeout: 10000, windowsHide: true, signal: session.signal})
    return JSON.parse(result.stdout) as {pid: number; started: string}[]
  }
  const complete = await recording(20)
  await session.evidence.json('complete-first', await first(complete.use))
  const owner = await nativeOwner(); assert.equal(owner.length, 1)
  await session.evidence.json('native-first', owner)
  await session.wait(() => session.api.read(complete.use, 0, session.signal), page => page.records.filter(record => record.direction === 'output').length >= 5)
  const later = await nativeOwner(); assert.deepEqual(later, owner)
  await session.evidence.json('native-later', later)
  const finished = await done(complete.id)
  await session.evidence.json('complete', finished)
  await session.evidence.json('complete-output', await session.api.read(complete.use, 0, session.signal))
  assert.equal((finished.outcome!.content as AudioRecordingResult).samples, 320000)

  const stopped = await recording(20)
  await session.evidence.json('stopped-first', await first(stopped.use))
  await session.api.send(stopped.use, {id: 'explicit-stop', content: {stop: true}}, session.signal)
  await session.evidence.json('stopped', await done(stopped.id))
  await session.evidence.json('stopped-output', await session.api.read(stopped.use, 0, session.signal))

  const lost = await recording(20)
  const prefix = await first(lost.use)
  await session.evidence.json('lost-first', prefix)
  await session.evidence.json('lost-before', await session.api.inspect(lost.id, session.signal))
  process.kill(connection.pid, 'SIGKILL')
  await session.wait(async () => {try {process.kill(connection.pid, 0); return false} catch {return true}}, Boolean)
  await session.page.evaluate('window.berry.connection()'); await session.attachLocal()
  await session.evidence.json('lost', await done(lost.id))
  await session.evidence.json('lost-output', await session.api.read(lost.use, 0, session.signal))
  await session.evidence.json('restored-complete', await session.api.inspect(complete.id, session.signal))
  await session.evidence.json('restored-output', await session.api.read(complete.use, 0, session.signal))
}
