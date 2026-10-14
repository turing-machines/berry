import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import type {DesktopSession} from '../windows/session.ts'
import {settings} from '../../tests/fixtures/client-navigation.ts'
import {compose} from '../../composition/compose.ts'
import {seedResetConversation} from '../fixtures/reset-workload.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'

type Launch = {label: string; windowMs: number; homeMs: number; composerMs: number; initializedMs: number}

// Each launch is measured from the harness request to the packaged shell, its
// usable Home composer and the backend's completed initialization. Runtime
// milestones come from the application's own logs, not from the harness.
export default async function run(session: DesktopSession) {
  const composer = () => session.page.getByRole('textbox', {name: 'Message', exact: true})
  const launch = async (label: string): Promise<Launch> => {
    const started = performance.now()
    await session.launch(undefined, {credentials: false})
    const windowMs = performance.now() - started
    await session.attachLocal()
    const homeMs = performance.now() - started
    await session.expect(composer()).toBeEditable()
    const composerMs = performance.now() - started
    await session.ready()
    return {label, windowMs, homeMs, composerMs, initializedMs: performance.now() - started}
  }
  // The first launch has no machine, compile cache or account. Configure an
  // unusable model key so Home presents its composer; no inference is sent.
  const started = performance.now()
  await session.launch(undefined, {credentials: false})
  const coldWindowMs = performance.now() - started
  await session.connectLocal()
  const coldHomeMs = performance.now() - started
  await session.ready()
  const cold = {label: 'cold', windowMs: coldWindowMs, homeMs: coldHomeMs, initializedMs: performance.now() - started}
  const components = await session.api.resource('components', session.signal) as ComponentSnapshot
  const secrets = await session.api.resource('secrets', session.signal) as SecretsSnapshot
  const vault = secrets.stores.find(item => item.id === 'vault')!, router = components.selections.find(item => item.id === 'openrouter')!
  await session.api.resource('secrets', session.signal, {action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
    name: 'startup-latency', value: 'unused-startup-latency-key', uses: ['model:openrouter'], hint: 'Unused startup witness'})
  await session.api.resource('components', session.signal, {id: router.id, version: router.version,
    selection: {package: router.selection!.package.id, revision: router.selection!.package.revision, enabled: true, configuration: {secret: 'startup-latency'}}})
  await session.close()
  const warm = [await launch('warm-0')]
  await session.close()
  warm.push(await launch('warm-0'))
  const machineId = (await session.api.info(session.signal)).machineId
  await session.close()

  // Seed one 100-message conversation through the ordinary machine owner while
  // this private profile is closed. Its turns are deterministic; no model runs.
  const owner = await compose(join(session.profile, 'machine', 'machine.sqlite'), [], 2)
  let conversation: string
  try {conversation = await seedResetConversation(owner)} finally {await owner.close()}
  const history = []
  for (let index = 0; index < 2; index++) {
    const measured = await launch('warm-100')
    const read = performance.now()
    const page = await session.api.history(conversation, session.signal)
    assert.equal(page.total, 100)
    // Open the seeded conversation in its own window and wait for its newest answer.
    const info = await session.api.info(session.signal)
    assert.equal(info.machineId, machineId)
    const opening = performance.now()
    const [view] = await Promise.all([session.app.waitForEvent('window'), session.page.evaluate(target =>
      (window as unknown as {berry: {open(target: unknown): Promise<unknown>}}).berry.open(target),
      {kind: 'execution', id: conversation, machineId, generation: info.generation})])
    await session.expect(view.getByText('Controlled answer: "Original user message 49"', {exact: true})).toBeVisible()
    history.push({...measured, historyReadMs: opening - read, conversationOpenMs: performance.now() - opening})
    await view.close()
    await session.close()
  }

  await launch('reset-source')
  const before = await session.api.info(session.signal)
  await settings(session.page)
  await session.page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Reset machine', exact: true}).click()
  const resetting = performance.now()
  await session.page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
  const after = await session.wait(() => session.api.info(session.signal).catch(() => undefined),
    value => !!value && value.machineId === before.machineId && value.generation > before.generation)
  const generationMs = performance.now() - resetting
  await session.expect(composer()).toBeEditable()
  await session.expect(composer()).toHaveValue('')
  const composerMs = performance.now() - resetting
  await session.ready()
  const reset = {generationMs, composerMs, initializedMs: performance.now() - resetting, before: before.generation, after: after!.generation}
  const usage = await session.api.resource('usage', session.signal) as {completed: number; outstanding: number; unknown: number}
  assert.deepEqual([usage.completed, usage.outstanding, usage.unknown], [0, 0, 0])
  await session.evidence.json('result', {cold, warm, history, reset, runtime: await runtimeMilestones(session.profile), inference: 0})
}

// Pair each desktop process start with its backend's own milestones.
async function runtimeMilestones(profile: string) {
  const read = async (path: string) => (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line) as
    {timestamp: string; name: string; attributes?: Record<string, unknown>})
  const desktop = await read(join(profile, 'logs', 'desktop.jsonl')), runtime = await read(join(profile, 'machine', 'logs', 'runtime.jsonl'))
  const at = (record: {timestamp: string}) => Date.parse(record.timestamp)
  const starts = desktop.filter(record => record.name === 'process.started').map(at)
  return starts.map((start, index) => {
    const end = starts[index + 1] ?? Infinity
    const within = (records: typeof runtime, name: string, test = (_: (typeof runtime)[number]) => true) =>
      records.find(record => record.name === name && at(record) >= start && at(record) < end && test(record))
    const offset = (record: {timestamp: string} | undefined) => record ? at(record) - start : null
    return {launching: offset(within(desktop, 'backend.status', record => record.attributes?.phase === 'launching')),
      runtimeStarted: offset(within(runtime, 'process.started')), listening: offset(within(runtime, 'http.listening')),
      readable: offset(within(runtime, 'assembly.readable')), ready: offset(within(runtime, 'host.ready')),
      clientStarted: offset(within(desktop, 'client.started'))}
  })
}
