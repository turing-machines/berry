import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import type {DesktopSession} from '../windows/session.ts'
import {buildComposition} from '../../native/build.ts'
import type {DeviceInventory, DeviceReference} from '../../machine/device.ts'
import type {AudioCaptureResult} from '../../machine/audio.ts'
import type {Json} from '../../machine/memory/value.ts'

export default async function run(session: DesktopSession, input: {endpoint: string}) {
  assert.ok(typeof input.endpoint === 'string' && input.endpoint.length > 0, 'An explicitly selected microphone endpoint is required')
  await session.connectLocal()
  const tools = ['windows-audio.devices', 'windows-audio.capture']
  const source = `---
name: capture_witness
description: Exercise an explicitly selected finite microphone through ordinary admission, without inference.
language: javascript
tools: [windows-audio.devices, windows-audio.capture]
---
export default async function(input, tools) {
  if (input.action === 'devices') return tools['windows-audio.devices']({});
  try { return await tools['windows-audio.capture']({device: input.device, samples: input.samples}); }
  catch (error) { if (!error.outcome) throw error; return error.outcome.content; }
}`
  const root = await session.api.admit(buildComposition([{path: 'capture_witness.md', content: source}], 'capture_witness', [], tools), session.signal)
  const prepared = await session.api.prepare(root, tools, session.signal)
  let sequence = 0
  const start = (input: Json) => session.api.invoke(prepared.root, 'capture_witness', 'audio-device-' + ++sequence, session.signal, input)
  const done = (id: string) => session.wait(() => session.api.inspect(id, session.signal), value => value.outcome !== null)
  const discover = async () => {
    const view = await done(await start({action: 'devices'}))
    assert.equal(view.outcome?.status, 'completed')
    const inventory = view.outcome!.content as DeviceInventory
    assert.equal(inventory.complete, true)
    const device = inventory.devices.find(item => item.device.observation.locator === input.endpoint)
    assert.ok(device, 'The selected endpoint is unavailable; no default microphone will be substituted')
    return device.device.reference
  }
  const selected = await discover()
  await session.evidence.json('selection', {endpoint: input.endpoint, reference: selected})
  const capture = (device: DeviceReference, samples: number) => start({action: 'capture', device, samples})
  const complete = await done(await capture(selected, 32000))
  await session.evidence.json('complete', complete)
  assert.equal((complete.outcome!.content as AudioCaptureResult).status, 'complete')
  const segment = (complete.outcome!.content as AudioCaptureResult).segment!
  await session.evidence.save('microphone.pcm', Buffer.from(segment.pcm16, 'base64'), 'application/octet-stream')

  const first = await capture(selected, 32000)
  await session.wait(() => session.api.inspect(first, session.signal), value => value.calls.some(call => call.dispatched && !call.outcome))
  const busy = await done(await capture(selected, 32000))
  await session.evidence.json('contention', busy)
  assert.equal((busy.outcome!.content as AudioCaptureResult).status, 'refused')
  const concurrent = await done(first)
  await session.evidence.json('concurrent', concurrent)
  assert.equal((concurrent.outcome!.content as AudioCaptureResult).status, 'complete')

  const cancelled = await capture(selected, 240000)
  await session.wait(() => session.api.inspect(cancelled, session.signal), value => value.calls.some(call => call.dispatched && !call.outcome))
  await delay(500, undefined, {signal: session.signal})
  await session.evidence.json('cancelled', await session.api.cancel(cancelled, session.signal))
  // Cancellation is a request, not proof of stop. Leave the native bounded stop
  // interval for its late observation; the grader checks that original receipt.
  await delay(2000, undefined, {signal: session.signal})
  const afterCancel = await done(await capture(selected, 8000))
  await session.evidence.json('after-cancel', afterCancel)
  assert.equal((afterCancel.outcome!.content as AudioCaptureResult).status, 'complete')

  const lost = await capture(selected, 240000)
  await session.wait(() => session.api.inspect(lost, session.signal), value => value.calls.some(call => call.dispatched && !call.outcome))
  const connection = JSON.parse(await readFile(join(session.profile, 'machine/connection.json'), 'utf8'))
  assert.ok(Number.isSafeInteger(connection.pid) && connection.pid > 0)
  const powershell = (script: string) => promisify(execFile)(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], {encoding: 'utf8', timeout: 10000, windowsHide: true, signal: session.signal})
  const helpers = await session.wait(async () => {
    const reply = await powershell(`$items = @(Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${connection.pid}' | Where-Object Name -eq 'wasapi.exe' | ForEach-Object { $p = Get-Process -Id $_.ProcessId -ErrorAction Stop; @{pid=$p.Id; started=$p.StartTime.ToUniversalTime().Ticks.ToString()} }); ConvertTo-Json -Compress -InputObject $items`)
    return JSON.parse(reply.stdout) as {pid: number; started: string}[]
  }, values => values.length === 1)
  const helper = helpers[0]!
  assert.ok(Number.isSafeInteger(helper.pid) && helper.pid > 0 && /^\d+$/.test(helper.started))
  await session.evidence.json('native-owner-before', helper)
  const beforeLoss = await session.api.inspect(lost, session.signal)
  await session.evidence.json('before-loss', beforeLoss)
  assert.ok(beforeLoss.calls.some(call => call.dispatched && !call.outcome), 'Fault injection must interrupt an unfinished capture')
  process.kill(connection.pid, 'SIGKILL')
  await session.wait(async () => {try {process.kill(connection.pid, 0); return false} catch {return true}}, Boolean)
  const exited = await session.wait(async () => {
    const reply = await powershell(`$p = Get-Process -Id ${helper.pid} -ErrorAction SilentlyContinue; if ($p) { $p.StartTime.ToUniversalTime().Ticks.ToString() } else { 'absent' }`)
    return {pid: helper.pid, originalStart: helper.started, currentStart: reply.stdout.trim()}
  }, value => value.currentStart !== helper.started)
  await session.evidence.json('native-owner-after', exited)
  await session.page.evaluate('window.berry.connection()')
  await session.attachLocal()
  const restored = await session.api.inspect(complete.id, session.signal)
  await session.evidence.json('restored', restored)
  assert.deepEqual(restored, complete, 'Reopening retains the completed capture without dispatch')
  await session.evidence.json('after-loss', await done(lost))
  const current = await discover()
  assert.notEqual(current.instance, selected.instance)
  const stale = await done(await capture(selected, 8000))
  await session.evidence.json('stale', stale)
  assert.equal((stale.outcome!.content as AudioCaptureResult).status, 'refused')
  const fresh = await done(await capture(current, 8000))
  await session.evidence.json('fresh', fresh)
  assert.equal((fresh.outcome!.content as AudioCaptureResult).status, 'complete')
}
