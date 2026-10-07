import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {inlineUIFixture} from './fixtures/inline-ui.ts'
import {Client} from '../clients/app/src/client.ts'
import {Api} from '../clients/shared/api.ts'
import {Host} from '../composition/host.ts'
import {readPresentation} from '../machine/ui/content.ts'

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
