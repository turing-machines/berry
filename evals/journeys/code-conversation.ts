import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const content = packageBundle(buildComposition([{path: 'companion.md', content: `---
name: companion
description: Keep a deterministic conversation through ordinary ports.
language: javascript
conversation: true
port:
  input: true
  output: true
  limits: {messages: 64, bytes: 65536, pending: 8}
---
export default async (_, tools, context) => {
  let count = 0;
  for (;;) {
    const message = await context.receive();
    context.emit({type: 'response.completed', response: {id: message.id, content: 'Reply ' + (++count) + ': ' + message.content}});
  }
}`}], 'companion'), {name: 'test/code-companion', version: '1'},
  {companion: {title: 'Code companion', description: 'A conversation without a model.', entry: 'companion'}})
  const root = await session.api.admit(content, session.signal)
  const prepared = await session.api.prepare(root, [], session.signal)
  await session.api.selectInstallation('code-companion', 0, prepared.root, session.signal)
  const initial = await session.api.info(session.signal)
  const agent = initial.agents.find(item => item.selection?.id === 'code-companion')!
  assert.equal(agent.conversation, true)
  const open = async () => {
    await allAgents(session.page)
    await session.page.getByRole('button', {name: 'Open Code companion', exact: true}).click()
    await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  }
  const send = async (text: string, reply: string) => {
    await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill(text)
    await session.page.getByRole('button', {name: 'Send', exact: true}).click()
    await session.expect(session.page.getByText(reply, {exact: true})).toBeVisible()
  }
  await open()
  await send('First', 'Reply 1: First')
  const instance = (await session.api.instances(session.signal)).find(item => item.name === 'companion')!
  assert.ok(instance)
  await session.page.getByRole('textbox', {name: 'Message', exact: true}).fill('Retained code draft')
  await session.evidence.save('before.png', await session.page.screenshot(), 'image/png')
  await session.close(); await session.launch(); await session.connectLocal()
  await open()
  await session.expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toHaveValue('Retained code draft')
  await session.expect(session.page.getByText('Reply 1: First', {exact: true})).toBeVisible()
  await send('Second', 'Reply 2: Second')
  const instances = (await session.api.instances(session.signal)).filter(item => item.name === 'companion')
  assert.equal(instances.length, 1); assert.equal(instances[0]!.id, instance.id)
  const history = await session.api.history(instance.id, session.signal)
  await session.evidence.json('conversation', history)
  await session.evidence.json('result', {instance: instance.id, after: instances[0]!.id, instances: instances.length,
    prepared: prepared.root, agent: agent.id, draft: 'Retained code draft'})
  await session.evidence.save('after.png', await session.page.screenshot(), 'image/png')
}
