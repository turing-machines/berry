import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {readHarnesses} from '../../server/harnesses.ts'

export default async function run(session: DesktopSession, input: {location: string; titles: string[]}) {
  assert.ok(typeof input.location === 'string' && input.location.startsWith('WSL · '))
  assert.deepEqual([...input.titles].sort(), ['Claude Code', 'Codex'])
  await session.connectLocal()
  const initial = await session.api.info(session.signal)
  await allAgents(session.page)
  await session.expect(session.page.getByTestId('discovered-agents')).toBeVisible()
  const discovery = await session.wait(async () => readHarnesses(await session.api.resource('harnesses', session.signal)),
    value => !value.scanning && input.titles.every(title => value.candidates.some(item => item.title === title && item.location === input.location)))
  await session.evidence.json('discovery', discovery)
  await session.evidence.save('agents.png', await session.page.screenshot(), 'image/png')
  for (const [index, title] of input.titles.entries()) {
    await session.page.getByRole('button', {name: `Add ${title} from ${input.location}`, exact: true}).click()
    await session.page.getByRole('button', {name: `Add ${title}`, exact: true}).click()
    await session.expect(session.page.getByText(`${title} added`, {exact: true})).toBeVisible()
    if (index < input.titles.length - 1) await session.page.getByRole('button', {name: 'Done', exact: true}).click()
  }
  await session.page.getByRole('button', {name: 'Apply and open', exact: true}).click()
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable({timeout: 60000})
  await session.expect(session.page.getByRole('heading', {name: input.titles.at(-1)!, exact: true}).first()).toBeVisible()
  await session.attachLocal()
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
  await session.evidence.json('result', {accountRetained: account.phase === 'connected',
    agents: entries.map(entry => ({title: entry.agent.title, marker: entry.marker, replies: entry.replies, sameInstance: true, draft: entry.draft}))})
  await session.evidence.save('after.png', await session.page.screenshot(), 'image/png')
}
