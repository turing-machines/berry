import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const {page, expect} = session, initial = await session.api.info(session.signal)
  assert.deepEqual(initial.agents, [], 'This fixture has no prepared agents or provider credentials')
  const observation = await session.api.info(session.signal)
  const configured = observation.pending!.flatMap(item => item.agents.map(agent => agent.title)).sort()
  assert.deepEqual(configured, ['Agent Builder', 'Assistant'])
  const selections = await session.api.installations(session.signal), inspections = []
  for (const pending of observation.pending!) {
    const selected = selections.find(item => item.id === pending.id)!
    const inspection = await session.api.inspectBundle(selected.root!, session.signal)
    assert.equal(inspection.root, selected.root)
    assert.deepEqual(Object.keys(inspection.package.agents!).sort(), pending.agents.map(agent => agent.name).sort())
    inspections.push(inspection)
  }
  await session.evidence.json('pending-inspections', inspections)
  await expect(page.getByText('Set up Assistant', {exact: true})).toBeVisible()
  await expect(page.getByRole('button', {name: 'Finish setup', exact: true})).toBeVisible()
  await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toHaveCount(0)
  await expect(page.getByText('Make yourself at home', {exact: true})).toHaveCount(0)
  await session.evidence.save('home.png', await page.screenshot(), 'image/png')
  await allAgents(page)
  for (const title of configured) await expect(page.getByRole('button', {name: 'Review setup for ' + title, exact: true})).toBeVisible()
  await expect(page.getByText('Your agents will appear here', {exact: true})).toHaveCount(0)
  await session.evidence.save('agents.png', await page.screenshot(), 'image/png')
  await page.getByRole('button', {name: 'Review setup for Agent Builder', exact: true}).click()
  await expect(page.getByRole('heading', {name: 'Agent Builder', exact: true})).toBeVisible()
  await expect(page.getByRole('button', {name: 'Open Agent Builder', exact: true})).toHaveCount(0)
  await page.getByRole('button', {name: 'Setup details', exact: true}).click()
  const pending = observation.pending!.find(item => item.agents.some(agent => agent.title === 'Agent Builder'))!
  await expect(page.getByText(pending.reason, {exact: true})).toBeVisible()
  await session.evidence.save('setup.png', await page.screenshot(), 'image/png')
  await page.getByRole('button', {name: 'Remove Agent Builder', exact: true}).click()
  assert.equal((await session.api.info(session.signal)).pending!.length, 2)
  await page.getByRole('button', {name: 'Keep agent', exact: true}).click()
  await page.getByRole('button', {name: 'Remove Agent Builder', exact: true}).click()
  await page.getByRole('button', {name: 'Confirm removal', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Review setup for Agent Builder', exact: true})).toHaveCount(0)
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  await expect(page.getByText('Set up Assistant', {exact: true})).toBeVisible()
  await allAgents(page)
  await expect(page.getByRole('button', {name: 'Review setup for Agent Builder', exact: true})).toHaveCount(0)
  await session.close(); await session.launch(); await session.attachLocal()
  const reopened = await session.api.info(session.signal)
  await expect(session.page.getByText('Set up Assistant', {exact: true})).toBeVisible()
  await allAgents(session.page)
  await expect(session.page.getByRole('button', {name: 'Review setup for Agent Builder', exact: true})).toHaveCount(0)
  const remaining = (await session.api.info(session.signal)).pending!.flatMap(item => item.agents.map(agent => agent.title)).sort()
  await session.evidence.json('result', {configured, remaining, instances: (await session.api.instances(session.signal)).length, sameMachine: initial.machineId === reopened.machineId})
}
