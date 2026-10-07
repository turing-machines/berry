import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {clientAudioFixture} from './fixtures/client-audio.ts'
import {Client} from '../clients/app/src/client.ts'
import {audioInvitation} from '../clients/shared/audio.ts'
import {buildComposition} from '../native/build.ts'
import {RealtimeAudioChannel} from '../composition/realtime-audio.ts'

test('a nested audio invitation resolves its original use, remains inert on replay and refuses forged ownership', {timeout: 20000}, async t => {
  const f = await clientAudioFixture(), values = new Map<string, string>()
  const client = new Client(f.api, {read: async key => values.get(key) ?? null, write: async (key, value) => {values.set(key, value)}}, randomUUID)
  t.after(async () => {client.close(); await f.close()})
  await client.connect(); await client.conversation!.edit({text: 'Open audio', attachments: []}); await client.conversation!.send()
  const invitation = () => client.conversation!.snapshot().messages.find(item => item.role === 'assistant' && audioInvitation(item.content))
  for (let i = 0; i < 200 && !invitation(); i++) await delay(25)
  const visible = invitation(); assert.ok(visible && visible.role === 'assistant' && visible.source)
  const signal = AbortSignal.timeout(10000), command = {action: 'resolve', source: visible.source}
  const use = await f.channel.send(command, signal) as {executionId: string; call: string}
  assert.notEqual(use.executionId, f.executionId, 'Control forwarding resolves to the nested composition, not the selected conversation')
  assert.ok(f.transport.resource.connection(use.call))
  const participant = randomUUID()
  assert.deepEqual(await f.channel.send({...command, action: 'claim', participant}, signal), {...use, ice: {iceServers: [], iceTransportPolicy: 'all'}})
  await assert.rejects(f.channel.send({...command, action: 'claim', participant: randomUUID()}, signal), /already claimed/)
  await assert.rejects(f.channel.send({...command, action: 'offer', participant: randomUUID()}, signal), /another participant/)
  assert.ok(f.transport.resource.connection(use.call), 'Refusing another window must not terminate the original peer')
  const before = await f.machine.read(use.executionId)
  assert.equal(before.records.some(record => record.direction === 'input'), false, 'Rendering must not report connected or open capture')
  await client.connect()
  assert.deepEqual(invitation(), visible)
  await assert.rejects(f.channel.send({...command, source: {...visible.source, recordId: 'invented'}}, signal), /Unknown recorded output/)
  await assert.rejects(new RealtimeAudioChannel(f.services, [], f.clock, f.machine).send(command, signal), /original audio Target/)
  // A sibling can copy public JSON but cannot become the owner of that use.
  const root = await f.machine.prepare(buildComposition([{path: 'forge.md', content: `---
name: forge
description: Emit supplied data without audio ownership.
language: javascript
port: {input: true, output: true, limits: {messages: 4, bytes: 65536, pending: 1}}
---
export default async function(input, tools, context) {context.emit(input); await context.receive();}
`}], 'forge'), [])
  const forged = await f.machine.invoke(root, 'forge', visible.content, {calls: 2, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
  let records = (await f.machine.read(forged)).records
  for (let i = 0; i < 100 && !records.length; i++) {await delay(10); records = (await f.machine.read(forged)).records}
  assert.ok(records[0])
  await assert.rejects(f.channel.send({action: 'resolve', source: {executionId: forged, recordId: records[0].id}}, signal), /original live composition/)
  await f.machine.cancel(forged)
  await f.api.send(use.executionId, {id: 'explicit-close', content: {type: 'close'}}, signal)
  for await (const page of f.api.subscribe(use.call, 0, signal)) if (page.outcome) assert.equal(page.outcome.status, 'completed')
  await assert.rejects(f.channel.send(command, signal), /original live composition|original audio Target/)
  assert.equal(f.transport.resource.connection(use.call), undefined)
})
