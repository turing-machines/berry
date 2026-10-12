import {test} from 'node:test'
import assert from 'node:assert/strict'
import {videoStudioAsyncFixture} from './fixtures/video-studio-async.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Api} from '../clients/shared/api.ts'
import {Client} from '../clients/app/src/client.ts'

for (const fail of [false, true]) test(`Video Studio keeps its actual conversation responsive during production and revision (${fail ? 'failure' : 'success'})`, {timeout: 30000}, async () => {
  const f = await videoStudioAsyncFixture(fail), token = 'video-async-controlled-token-long-enough'
  const limits = {calls: 160, steps: 640, concurrency: 4, timeout: 300000}
  const id = await f.machine.start('studio', undefined, f.entry.permissions, {...limits, deadline: Date.now() + limits.timeout})
  const host = new Host(f.machine, {token, entry: f.entry, executionId: id, limits}, new SystemClock())
  const saved = new Map<string, string>(); let sequence = 0
  const client = new Client(new Api({url: await host.listen(), token}, fetch), {read: async key => saved.get(key) ?? null,
    write: async (key, value) => {saved.set(key, value)}}, () => 'async-' + ++sequence)
  const until = async (condition: () => boolean) => {
    const deadline = Date.now() + 10000
    while (!condition()) {assert.ok(Date.now() < deadline, 'Conversation did not reach boundary'); await new Promise(resolve => setTimeout(resolve, 10))}
  }
  const visible = (text: string) => client.conversation?.snapshot().messages.some(message => message.role === 'assistant' && message.content === text)
  const send = async (text: string) => {await client.conversation!.edit({text, attachments: []}); await client.conversation!.send()}
  try {
    await client.connect(); await until(() => !!client.conversation)
    let beforeStart = f.requests.length
    await send('Сделай клип')
    for (let pass = 0; pass < (fail ? 1 : 2); pass++) {
      if (pass) {beforeStart = f.requests.length; await send('Измени первую сцену')}
      await until(() => f.gates.length === pass + 1 && f.machine.inspect(id).waitingInput)
      assert.equal(f.requests.length, beforeStart + 1, 'Admission alone must not trigger another inference')
      assert.ok(!visible('Работа запущена в фоне.'))
      const worker = f.machine.inspect(id).calls.filter(call => call.childId && ['video_studio', 'revise_shot'].includes(call.target!.definition.name)).at(-1)!
      assert.equal(worker.outcome, null)
      const before = f.requests.length
      await send('Статус?')
      await until(() => f.requests.length >= before + 2 && f.machine.inspect(id).waitingInput)
      // Backend completion can precede the client's subscribed projection.
      // The provider gate remains closed while the actual reply is observed.
      await until(() => visible('Чат отвечает, пока сцена ещё создаётся.') === true)
      assert.ok(visible('Чат отвечает, пока сцена ещё создаётся.'))
      const status = f.requests.at(-1)!.turns.at(-1)!.results[0]!.outcome.content as any
      assert.equal(status.status, 'working')
      assert.equal(status.work.length, 1)
      assert.equal(status.work[0].id, worker.id)
      assert.equal(f.machine.inspect(id).calls.find(call => call.id === worker.id)!.outcome, null)
      assert.equal(client.conversation!.snapshot().sending, false)
      assert.equal(f.media.filter(kind => kind === 'clip').length, pass + 1)
      await send('Продолжай')
      await until(() => f.notifications.length === pass + 1 && f.machine.inspect(id).waitingInput)
      await until(() => visible('Фоновая работа завершилась: ' + (fail ? 'unknown' : 'completed')) === true)
      assert.ok(visible('Фоновая работа завершилась: ' + (fail ? 'unknown' : 'completed')))
      assert.equal((f.notifications[pass] as any).id, worker.id)
    }
    assert.equal(f.media.filter(kind => kind === 'music').length, 1)
    assert.equal(f.reviews, fail ? 0 : 2)
  } finally {client.close(); await host.close(); await f.close()}
})
