import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildAssembly} from '../composition/assembly.ts'
import {Reset, retainMachineSetup} from '../composition/reset.ts'
import {runHost, type StartupPhase} from '../composition/run-host.ts'

const token = 'a'.repeat(64)

// Incident 2026-10-18: the desktop host kept its own activation loop beside
// runHost, so fixes landed in one of them only: the desktop awaited its
// listener inside the machine's handoff, started without updating retired
// conversations the way the other did not, and reopened on account sign-in
// only where the other did. One activation now serves both; the desktop adds
// its reset, startup phases and readiness as options.
test('one activation serves a resettable machine: readiness holds activation, and a reset reopens the next generation', {timeout: 60000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-run-host-')), declaration = join(directory, 'machine.yaml')
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(declaration, 'capabilities: []\nentry: null\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}\n')
  const workspace = join(directory, 'workspace'), phases: StartupPhase[] = []
  const opened: {generation: number; url: string; activated: boolean}[] = []
  let ready = Promise.withResolvers<void>()
  const stopped = new AbortController()
  const run = runHost({bundle: await buildAssembly(declaration), token, port: 0,
    components: {workspace, state: join(directory, 'machine.sqlite'), environment: {}}, reset: new Reset(directory, retainMachineSetup),
    progress: phase => phases.push(phase),
    readable: async ({machine, url}) => {
      opened.push({generation: machine.generation, url, activated: phases.includes('restoring')})
      ready.resolve()
    }}, stopped.signal)
  t.after(async () => {stopped.abort(); await run.closed.catch(() => {})})
  await ready.promise
  assert.deepEqual(opened.map(item => [item.generation, item.activated]), [[0, false]], 'Readiness comes before the machine restores its work')
  assert.ok(existsSync(workspace), 'The workspace exists before components open')
  ready = Promise.withResolvers<void>()
  const response = await fetch(opened[0]!.url + '/reset', {method: 'POST', headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
    body: JSON.stringify({generation: 0})})
  assert.equal(response.status, 202)
  await ready.promise
  assert.ok(opened.at(-1)!.generation > opened[0]!.generation, 'The machine reopens as its next generation')
  assert.ok(existsSync(workspace), 'A reset that erased the workspace leaves it present for the next opening')
  assert.deepEqual(phases.slice(0, 5), ['components', 'assembly', 'history', 'restoring', 'services'])
  stopped.abort()
  await run.closed
  await run.released
})
