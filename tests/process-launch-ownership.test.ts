import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {SystemClock} from '../adapters/clock/system.ts'

for (const durable of [false, true]) test(`${durable ? 'durable' : 'direct'} process admission retains the original launch and environment while custody waits`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-launch-capture-'))
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
  const computer = new LocalComputerResource('computer', environment, new SystemClock(), {
    version: 'controlled-custody', use: async () => {entered.resolve(); await release.promise; return {value: 'controlled-secret', version: 'original'}}},
  undefined, durable ? join(directory, 'owners') : undefined)
  t.after(async () => {release.resolve(); await computer.close(); await rm(directory, {recursive: true, force: true})})
  const launch = {command: process.execPath, args: ['-e', 'process.stdout.write("original:" + process.env.PUBLIC_LABEL)'],
    cwd: directory, timeout: 30000, bytes: 4096}
  const label = {name: 'PUBLIC_LABEL', value: 'original-value'}
  const added = [{name: 'HELD_CREDENTIAL', secret: 'credential'}, label]
  const opening = durable ? computer.own('original-operation', launch, added) : computer.start(launch, added)
  await entered.promise
  launch.args[1] = 'process.stdout.write("replacement:" + process.env.PUBLIC_LABEL)'
  label.value = 'replacement-value'
  release.resolve()
  const child = await opening
  try {
    await child.done
    const result = await child.read()
    assert.equal(result.exitCode, 0)
    assert.equal(result.stdout, 'original:original-value', 'Later caller edits cannot change the command or additions selected at admission')
  } finally {await child.stop(); await child.done}
})
