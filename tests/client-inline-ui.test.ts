import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {inlineUIFixture} from './fixtures/inline-ui.ts'
import {Client} from '../clients/app/src/client.ts'
import {Api} from '../clients/shared/api.ts'
import {Host} from '../composition/host.ts'
import {readPresentation} from '../machine/ui/content.ts'
import {uiResponseFixture,inlineChunks} from './fixtures/ui-response.ts'

test('a nested native UI publication remains visible and its replay cannot open it again', async t => {
  const fixture = await inlineUIFixture(), token = randomUUID() + randomUUID()
  const host = new Host(fixture.machine, {token, entry: fixture.entry, executionId: fixture.executionId, limits: fixture.limits}, fixture.clock, [fixture.ui.resource])
  const api = new Api({url: await host.listen(), token}, fetch, 'poll')
  const values = new Map<string, string>()
  const storage = {read: async (key: string) => values.get(key) ?? null, write: async (key: string, value: string) => {values.set(key, value)}}
  const client = new Client(api, storage, randomUUID)
  t.after(async () => {client.close(); await host.close(); await fixture.close()})
  await client.connect()
  await delay(50)
  await client.conversation!.edit({text: 'Show a note form', attachments: []})
  await client.conversation!.send()
  const publication = () => client.conversation!.snapshot().messages.find(message => message.role === 'assistant' && readPresentation(message.content))
  for (let i = 0; i < 200 && !publication(); i++) await delay(25)
  const visible = publication()
  assert.ok(visible, 'The connected code child emitted an admitted presentation into this conversation')
  assert.equal(client.conversation!.claimPresentation(visible.id, 0), true)
  assert.equal(client.conversation!.claimPresentation(visible.id, 0), false)
  assert.equal((await fixture.ui.surfaces.list()).length, 1)
  await client.connect()
  assert.deepEqual(publication()?.content, visible.content)
  assert.equal(client.conversation!.claimPresentation(visible.id, 0), false, 'History retains the reference without renewing automatic opening')
})

test('stream fragments and their completed replay keep one feed identity and source position', async t => {
  const prefix='Here is your note.\n'
  const fixture=await uiResponseFixture({chunks:[prefix,inlineChunks[0]!.slice(prefix.length),inlineChunks[1]!],paused:true,answerOnly:true,conversation:true})
  const id=await fixture.start(),running=fixture.machine.run(id),token=randomUUID()+randomUUID()
  const host=new Host(fixture.machine,{token,entry:fixture.entry,executionId:id,limits:fixture.limits},fixture.clock,[fixture.ui.resource])
  const client=new Client(new Api({url:await host.listen(),token},fetch,'poll'),{read:async()=>null,write:async()=>{}},randomUUID)
  t.after(async()=>{client.close();fixture.advance();fixture.advance();fixture.resume();await fixture.machine.cancel(id);await running;await host.close();await fixture.close()})
  await fixture.ready;await client.connect()
  const conversation=client.conversation!
  async function until(read:()=>boolean){for(let i=0;i<200&&!read();i++)await delay(25);assert.ok(read())}
  await until(()=>conversation.snapshot().preview===prefix)
  const entry=conversation.snapshot().previewEntry!
  assert.ok(entry.id)
  fixture.advance()
  await until(()=>!!conversation.snapshot().previewSource)
  assert.deepEqual(conversation.snapshot().previewEntry,entry)
  fixture.advance();fixture.resume()
  await until(()=>conversation.snapshot().messages.some(message=>message.id===entry.id))
  const message=conversation.snapshot().messages.find(message=>message.id===entry.id)!
  assert.equal(message.at,entry.at);assert.equal(message.position,entry.position)
  assert.equal(conversation.snapshot().preview,'')
  assert.equal(conversation.claimPresentation(message.id,0),true)
  const observations: boolean[]=[]
  const unsubscribe=conversation.subscribe(()=>observations.push(conversation.snapshot().messages.some(item=>item.id===message.id)))
  await client.connect()
  unsubscribe()
  assert.ok(observations.length>0)
  assert.ok(observations.every(Boolean),'Reconnection cannot publish an empty replacement before history catches up')
  assert.deepEqual(client.conversation!.snapshot().messages.find(message=>message.id===entry.id),message)
})
