import assert from 'node:assert/strict'
import {randomBytes, randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {buildFile} from '../../composition/build.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const {api, signal, page, expect} = session
  const marker = 'juniper-' + randomBytes(8).toString('hex')
  const sourceText = 'Marketing project Helios: the launch approval code is ' + marker + '. The approved channel is email. This is the original decision.'
  const witness = packageBundle(buildComposition([{path: 'conversation.md', content: `---
name: conversation
description: An earlier marketing conversation used as original evidence. Echoes new messages in this isolated evaluation.
language: javascript
conversation: true
port: {input: true, output: true, limits: {messages: 128, bytes: 1048576, pending: 8}}
---
export default async function(input, tools, context) {
  for (;;) {const message = await context.receive(); context.emit({type: 'response.completed', response: {id: message.id, content: 'Received: ' + message.content}});}
}`}], 'conversation'), {name: 'test/history-source', version: '1'},
  {conversation: {entry: 'conversation', title: 'Marketing — Helios', description: 'Original decisions for the Helios marketing project.'}})
  const captured = await api.admit(witness, signal), prepared = await api.prepare(captured, [], signal)
  await api.selectInstallation('history-source', 0, prepared.root, signal)
  const sourceAgent = (await api.info(signal)).agents.find(agent => agent.selection?.id === 'history-source')!
  const instance = await api.openAgent(sourceAgent.id, signal)
  await api.send(instance, {id: randomUUID(), content: sourceText}, signal)
  await session.wait(() => api.history(instance, signal), value => value.records.some(item => (item.content as any)?.type === 'response.completed'))
  const grants = ['machine.execution.read', 'machine.execution.inspect', 'machine.agent.open', 'machine.instance.present',
    'machine.context.read', 'machine.catalog.read', 'retained-index.inspect', 'retained-index.page', 'retained-index.update', 'retained-index.search']
  const library = await api.admit(await buildFile(fileURLToPath(new URL('../../bundles/recall/history/package.yaml', import.meta.url)), grants), signal)
  const publisher = await api.prepare(library, grants, signal)
  const publication = await api.invoke(publisher.root, 'publish_history', randomUUID(), signal, {corpus: 'retained-index', history: {execution: instance}})
  const accepted = await session.wait(() => api.inspect(publication, signal), value => value.outcome !== null)
  assert.equal(accepted.outcome?.status, 'completed', JSON.stringify(accepted.outcome))
  await session.evidence.json('source', {instance, marker, sourceText, publication: accepted})
  const info = await api.info(signal), home = info.agents.find(agent => agent.id === info.entry || agent.title === 'Assistant')!
  assert.ok(home?.instanceId && home.available)
  await page.getByRole('button', {name: 'Home', exact: true}).click()
  const main = page.locator('#workspace-main').first()
  const outputs = async () => (await api.history(home.instanceId!, signal)).records.filter(item => (item.content as any)?.type === 'response.completed')
  const send = async (text: string) => {
    const before = (await outputs()).length
    await main.getByRole('textbox', {name: 'Message', exact: true}).fill(text)
    await main.getByRole('button', {name: 'Send', exact: true}).click()
    const deadline = Date.now() + 180000
    for (;;) {
      const state = (await api.instances(signal)).find(item => item.id === home.instanceId)!
      assert.notEqual(state.status, 'failed', 'The live Home request failed; it will not be retried')
      const replies = (await outputs()).slice(before)
      if (state.status === 'idle' && state.waitingInput && replies.length) return replies.map(item => (item.content as any).response.content).join('\n')
      assert.ok(Date.now() < deadline, 'The original live Home request timed out')
      await delay(400, undefined, {signal})
    }
  }
  try {
    const answer = await send('Найди в сохранённой памяти код одобрения запуска маркетингового проекта Helios. Проверь его по оригиналу разговора, скажи, из какого разговора он взят, и открой этот исходный разговор — я хочу продолжить работу в нём.')
    assert.ok(answer.includes(marker), 'Home must retrieve the marker absent from this conversation')
    await session.evidence.save('found.png', await page.screenshot(), 'image/png')
    const before = await api.calls(home.instanceId, signal, 'instances')
    assert.ok(before.calls.some(call => call.name === 'search_history' && call.outcome?.status === 'completed'))
    assert.ok(before.calls.some(call => call.name === 'read_history' && call.outcome?.status === 'completed'))
    const dock = page.locator('#workspace-dock').first()
    await expect(dock.getByText('Received: ' + sourceText, {exact: true})).toBeVisible({timeout: 45000})
    await dock.getByRole('textbox', {name: 'Message', exact: true}).fill('Continue the Helios launch')
    await dock.getByRole('button', {name: 'Send', exact: true}).click()
    await expect(dock.getByText('Received: Continue the Helios launch', {exact: true})).toBeVisible({timeout: 45000})
    const final = await api.calls(home.instanceId, signal, 'instances'), usage = await api.resource('usage', signal) as any
    const sourceInstances = (await api.instances(signal)).filter(item => item.agentId === sourceAgent.id)
    assert.equal(sourceInstances.length, 1); assert.equal(sourceInstances[0]!.id, instance)
    await session.evidence.json('home-calls', final)
    await session.evidence.json('result', {found: answer.includes(marker), searched: true, verified: true,
      opened: final.calls.some(call => call.name === 'open_history' && call.outcome?.status === 'completed'), continued: true, sameInstance: true, usage})
    await session.evidence.save('continued.png', await page.screenshot(), 'image/png')
  } finally {
    await session.evidence.json('final-usage', await api.resource('usage', signal))
    await session.evidence.save('source-history.bundle', api.export(undefined, signal), 'application/json')
  }
}
