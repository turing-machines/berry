import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const initial = await session.api.info(session.signal)
  const names = initial.agents.map(agent => agent.name).sort()
  assert.deepEqual(names, ['agent_builder', 'assistant'])
  assert.ok(initial.agents.every(agent => agent.available && agent.selection))
  await session.evidence.json('initial', initial)
  await allAgents(session.page)
  await session.page.getByRole('button', {name: 'Open Agent Builder', exact: true}).click()
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  const opened = await session.wait(() => session.api.instances(session.signal), items => items.length === 2)
  const selection = initial.agents.find(agent => agent.name === 'agent_builder')!.selection!
  await session.api.selectInstallation(selection.id, selection.version, null, session.signal)
  assert.deepEqual((await session.api.info(session.signal)).agents.map(agent => agent.name), ['assistant'])
  await session.close()
  await session.launch()
  await session.attachLocal()
  const reopened = await session.api.info(session.signal)
  const instances = await session.api.instances(session.signal)
  assert.deepEqual(instances.map(item => item.id).sort(), opened.map(item => item.id).sort())
  let inferenceCalls = 0
  for (const instance of instances) inferenceCalls += (await session.api.inspect(instance.executionId, session.signal)).calls.length
  await session.evidence.json('reopened', reopened)
  await session.evidence.json('result', {initial: names, reopened: reopened.agents.map(agent => agent.name).sort(),
    sameMachine: initial.machineId === reopened.machineId, retainedInstances: instances.length, inferenceCalls})
}
