import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import type {DesktopSession} from '../windows/session.ts'

export default async function run(session: DesktopSession) {
  const {stdout} = await promisify(execFile)(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File',
      fileURLToPath(new URL('../../tests/desktop-launch.ps1', import.meta.url)), '-Node', process.execPath],
    {windowsHide: true, timeout: 30000, signal: session.signal})
  const launch = JSON.parse(stdout.trim())
  assert.equal(launch.status, 'pass')
  await session.evidence.json('launch-environment', launch)
  await session.connectLocal()
  const before = await session.api.info(session.signal), targets = await session.api.targets(session.signal)
  await session.close(); await session.launch(); await session.attachLocal()
  const after = await session.api.info(session.signal)
  assert.equal(after.machineId, before.machineId); assert.equal(after.generation, before.generation)
  assert.deepEqual(await session.api.targets(session.signal), targets)
  await session.evidence.json('result', {machineId: after.machineId, sameTargets: true, restartRetained: true})
}
