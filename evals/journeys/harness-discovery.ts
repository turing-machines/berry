import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {readHarnesses} from '../../server/harnesses.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'

export default async function run(session: DesktopSession, input: {location: string; titles: string[]}) {
  assert.ok(typeof input.location === 'string' && input.location.startsWith('WSL · '))
  assert.deepEqual([...input.titles].sort(), ['Claude Code', 'Codex'])
  await session.connectLocal()
  // The old artifact prepares ordinary Home/Builder without any model request.
  // Their original Tools have no constructor captures from the new candidate.
  const secrets = await session.api.resource('secrets', session.signal) as unknown as SecretsSnapshot
  const store = secrets.stores.find(item => item.available && item.writable)!
  const created = await session.api.resource('secrets', session.signal, {action: 'create', store: store.id, identity: store.identity,
    revision: store.revision, name: 'NO_INFERENCE_FIXTURE', value: 'fixture-not-a-provider-key', uses: ['model:openrouter'], hint: 'No provider requests'}) as unknown as SecretsSnapshot
  const credential = created.entries.find(item => item.name === 'NO_INFERENCE_FIXTURE')!
  const components = await session.api.resource('components', session.signal) as unknown as ComponentSnapshot
  const originalProvider = components.selections.find(item => item.id === 'openrouter')!
  const request = {id: originalProvider.id, version: originalProvider.version, selection: {package: originalProvider.selection!.package.id,
    revision: originalProvider.selection!.package.revision, enabled: true, dependencies: originalProvider.selection!.dependencies, configuration: {secret: credential.id}}}
  const review = await session.api.resource('components', session.signal, {...request, dryRun: true}) as {review: string}
  await session.api.resource('components', session.signal, {...request, review: review.review})
  await session.close(); await session.launch(); await session.attachLocal()
  const initial = await session.api.info(session.signal)
  assert.equal(initial.agents.length, 2)
  assert.ok(initial.agents.every(agent => agent.available))
  for (const agent of initial.agents) await session.api.openAgent(agent.id, session.signal)
  const originals = await session.wait(() => session.api.instances(session.signal), values => values.length === 2 && values.every(value => value.status === 'idle'))
  const originalPreparations = await session.api.preparations(session.signal)
  await session.evidence.json('originals', {agents: initial.agents, instances: originals, preparations: originalPreparations},
    {publicSchemas: originalPreparations.flatMap(item => item.installation.bindings.map(target => target.definition))})
  const verifyOriginals = async () => {
    const info = await session.api.info(session.signal), preparations = await session.api.preparations(session.signal), instances = await session.api.instances(session.signal)
    for (const agent of initial.agents) {
      const observed = info.agents.find(item => item.id === agent.id)
      assert.ok(observed?.available, observed?.reason)
      assert.deepEqual(observed.selection, agent.selection)
    }
    for (const original of originalPreparations) assert.deepEqual(preparations.find(item => item.root === original.root)?.installation, original.installation)
    for (const original of originals) {
      assert.ok(instances.some(item => item.id === original.id && item.executionId === original.executionId))
      assert.equal((await session.api.inspect(original.executionId, session.signal)).calls.filter(call => call.dispatched).length, 0)
    }
  }
  await allAgents(session.page)
  await session.expect(session.page.getByTestId('discovered-agents')).toBeVisible()
  const discovery = await session.wait(async () => readHarnesses(await session.api.resource('harnesses', session.signal)),
    value => !value.scanning && input.titles.every(title => value.candidates.some(item => item.title === title && item.location === input.location)))
  await session.evidence.json('discovery', discovery)
  await session.evidence.save('agents.png', await session.page.screenshot(), 'image/png')
  const activated = new Map<string, string>()
  let reproduced = false
  for (const title of input.titles) {
    await allAgents(session.page)
    await session.page.getByRole('button', {name: `Add ${title} from ${input.location}`, exact: true}).click()
    const predecessor = activated.size === 0
    await session.page.getByRole('button', {name: `${predecessor ? 'Add' : 'Add and open'} ${title}`, exact: true}).click()
    if (predecessor) await session.page.getByRole('button', {name: 'Apply and open', exact: true}).click()
    await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable({timeout: 60000})
    await session.expect(session.page.getByRole('heading', {name: title, exact: true}).first()).toBeVisible()
    await session.attachLocal()
    if (predecessor) {
      const broken = await session.api.info(session.signal)
      reproduced = initial.agents.every(agent => broken.agents.find(item => item.id === agent.id)?.available === false)
      await session.evidence.json('reproduced', {agents: broken.agents, reproduced})
      assert.ok(reproduced, 'The pinned predecessor must expose the original compatibility fault')
      await session.close(); session.selectCandidate(); await session.launch(); await session.attachLocal()
    }
    await verifyOriginals()
    const observed = await session.api.info(session.signal)
    for (const [name, id] of activated) assert.ok(observed.agents.find(item => item.id === id)?.available, name + ' must remain available after adding another agent')
    const agent = observed.agents.find(item => item.title === title)
    assert.ok(agent?.available && agent.instanceId, 'The confirmed Add opens the new agent without setup or account navigation')
    activated.set(title, agent.id)
  }
  const installed = await session.api.info(session.signal)
  assert.equal(installed.machineId, initial.machineId)
  await session.evidence.json('installed', installed)
  const entries = input.titles.map(title => {
    const agent = installed.agents.find(item => item.title === title)
    assert.ok(agent?.available, `${title} must be available after applying its reviewed selection`)
    return {agent, marker: 'berry-' + randomBytes(8).toString('hex'), replies: [] as string[], instance: '', draft: false}
  })
  const open = async (title: string) => {
    await allAgents(session.page)
    await session.page.getByRole('button', {name: 'Open ' + title, exact: true}).click()
    await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  }
  const send = async (entry: typeof entries[number], text: string, index: number) => {
    await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill(text)
    await session.page.getByRole('button', {name: 'Send', exact: true}).click()
    const deadline = Date.now() + 150000
    const history = await session.wait(async () => {
      assert.ok(Date.now() < deadline, 'The original turn exceeded its allowance; no prompt is repeated')
      return session.api.history(entry.instance, session.signal)
    }, value => {
      const outputs = value.records.filter(record => record.direction === 'output' && (record.content as {type?: string})?.type === 'response.completed')
      return outputs.length === index + 1
    })
    const reply = history.records.filter(record => record.direction === 'output' && (record.content as {type?: string})?.type === 'response.completed').at(-1)!
    entry.replies.push(JSON.stringify(reply.content))
    await session.evidence.json(entry.agent.title!.toLowerCase().replaceAll(' ', '-') + '-turn-' + index, {reply: reply.content, marker: entry.marker})
    assert.ok(entry.replies[index]!.includes(entry.marker), 'The original native reply failed; no prompt is repeated')
    await session.expect(session.page.getByText(entry.marker, {exact: true}).last()).toBeVisible()
  }
  for (const entry of entries) {
    await open(entry.agent.title!)
    const instances = await session.wait(() => session.api.instances(session.signal), values => values.some(value => value.agentId === entry.agent.id))
    entry.instance = instances.find(value => value.agentId === entry.agent.id)!.id
    await send(entry, `This is a connection check. Do not use tools or inspect files. Remember ${entry.marker} and reply with that marker only.`, 0)
    await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill('Retained ' + entry.agent.title + ' draft')
  }
  await session.close(); await session.launch(); await session.attachLocal()
  for (const entry of entries) {
    await open(entry.agent.title!)
    await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained ' + entry.agent.title + ' draft')
    entry.draft = true
    const instances = (await session.api.instances(session.signal)).filter(value => value.agentId === entry.agent.id)
    assert.equal(instances.length, 1); assert.equal(instances[0]!.id, entry.instance)
    await send(entry, 'Do not use tools or inspect files. What exact marker did I ask you to remember? Reply with that marker only.', 1)
  }
  const account = await session.api.resource('account', session.signal) as {phase: string}
  await verifyOriginals()
  await session.evidence.json('result', {accountRetained: account.phase === 'connected', originalsRetained: true, reproduced,
    agents: entries.map(entry => ({title: entry.agent.title, marker: entry.marker, replies: entry.replies, sameInstance: true, draft: entry.draft}))})
  await session.evidence.save('after.png', await session.page.screenshot(), 'image/png')
}
