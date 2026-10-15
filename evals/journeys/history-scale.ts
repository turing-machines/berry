import assert from 'node:assert/strict'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import type {DesktopSession} from '../windows/session.ts'
import {settings} from '../../tests/fixtures/client-navigation.ts'
import {compose} from '../../composition/compose.ts'
import {seedHistory} from '../fixtures/reset-workload.ts'
import {runtimeMilestones} from './startup-latency.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'

// Ten thousand History records: one long tool-using conversation and many
// shorter ones, seeded by the ordinary machine owner while the profile is
// closed. Each launch, the long conversation's opening and Reset are timed
// from the real client; runtime phases come from the application's own logs.
export default async function run(session: DesktopSession) {
  const composer = () => session.page.getByRole('textbox', {name: 'Message', exact: true})
  await session.connectLocal()
  await session.ready()
  // An unusable model key lets Home present its composer; no inference is sent.
  const components = await session.api.resource('components', session.signal) as ComponentSnapshot
  const secrets = await session.api.resource('secrets', session.signal) as SecretsSnapshot
  const vault = secrets.stores.find(item => item.id === 'vault')!, router = components.selections.find(item => item.id === 'openrouter')!
  await session.api.resource('secrets', session.signal, {action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
    name: 'history-scale', value: 'unused-history-scale-key', uses: ['model:openrouter'], hint: 'Unused History scale witness'})
  await session.api.resource('components', session.signal, {id: router.id, version: router.version,
    selection: {package: router.selection!.package.id, revision: router.selection!.package.revision, enabled: true, configuration: {secret: 'history-scale'}}})
  const machineId = (await session.api.info(session.signal)).machineId
  await session.close()

  const owner = await compose(join(session.profile, 'machine', 'machine.sqlite'), [], 2)
  const seedStarted = performance.now(), before = owner.revision
  let revision = before
  const seeded = await seedHistory(owner, 10000).then(value => {
    for (const id of value.conversations) assert.equal(owner.inspect(id).outcome?.status, 'completed')
    revision = owner.revision
    return value
  }).finally(() => owner.close())
  const seed = {records: revision - before, conversations: seeded.conversations.length, revision, seedMs: performance.now() - seedStarted}

  const launches = []
  for (let index = 0; index < 2; index++) {
    const started = performance.now()
    await session.launch(undefined, {credentials: false})
    const windowMs = performance.now() - started
    await session.attachLocal()
    const homeMs = performance.now() - started
    await session.expect(composer()).toBeEditable()
    const composerMs = performance.now() - started
    const info = await session.ready()
    const initializedMs = performance.now() - started
    assert.equal(info.machineId, machineId)
    // Opening restores the seeded work exactly; nothing is dispatched again.
    const read = performance.now(), page = await session.api.history(seeded.long, session.signal)
    const historyReadMs = performance.now() - read
    assert.equal(page.total, 1000)
    const opening = performance.now()
    const [view] = await Promise.all([session.app.waitForEvent('window'), session.page.evaluate(target =>
      (window as unknown as {berry: {open(target: unknown): Promise<unknown>}}).berry.open(target),
      {kind: 'execution', id: seeded.long, machineId, generation: info.generation})])
    // The grader owns the latency ceiling; this wait only bounds a stuck view.
    await session.expect(view.getByText(/Controlled answer 500 to/).first()).toBeVisible({timeout: 60000})
    const conversationOpenMs = performance.now() - opening, switching = performance.now()
    const [other] = await Promise.all([session.app.waitForEvent('window'), session.page.evaluate(target =>
      (window as unknown as {berry: {open(target: unknown): Promise<unknown>}}).berry.open(target),
      {kind: 'execution', id: seeded.conversations[1], machineId, generation: info.generation})])
    await session.expect(other.getByText(/Controlled answer 50 to/).first()).toBeVisible({timeout: 60000})
    launches.push({windowMs, homeMs, composerMs, initializedMs, historyReadMs, conversationOpenMs, switchOpenMs: performance.now() - switching})
    await other.close(); await view.close()
    if (index === 0) await session.close()
  }

  const previous = await session.api.info(session.signal)
  await settings(session.page)
  await session.page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
  await session.page.getByRole('button', {name: 'Reset machine', exact: true}).click()
  const resetting = performance.now()
  await session.page.getByRole('button', {name: 'Erase and restart', exact: true}).click()
  const after = await session.wait(() => session.api.info(session.signal).catch(() => undefined),
    value => !!value && value.machineId === previous.machineId && value.generation > previous.generation)
  const generationMs = performance.now() - resetting
  await session.expect(composer()).toBeEditable()
  await session.expect(composer()).toHaveValue('')
  const composerMs = performance.now() - resetting
  await session.ready()
  const reset = {generationMs, composerMs, initializedMs: performance.now() - resetting, before: previous.generation, after: after!.generation}
  await assert.rejects(session.api.history(seeded.long, session.signal), 'Reset erases the seeded conversations')
  const usage = await session.api.resource('usage', session.signal) as {completed: number; outstanding: number; unknown: number}
  assert.deepEqual([usage.completed, usage.outstanding, usage.unknown], [0, 0, 0])
  await session.evidence.json('result', {seed, launches, reset, runtime: await runtimeMilestones(session.profile), inference: 0})
}
