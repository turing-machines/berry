import {test} from 'node:test'
import assert from 'node:assert/strict'
import {getEventListeners} from 'node:events'
import {Port} from './port.ts'
import {portMessage} from './message.ts'
import {Content} from '../memory/content.ts'

function body(value: unknown) {return new Content(value, 1024)}

function take(port: Port) {
  const change = port.dequeue()
  assert.ok(change)
  if (change.content !== null) change.apply()
  return portMessage(change.content)
}

test('port acceptance captures values and refuses count or byte overflow without losing input', () => {
  const port = new Port({messages: 2, bytes: 20}, 1024)
  assert.equal(Reflect.set(port.state.values, '0', new Content('outside', 20)), false)
  assert.equal(port.view.messages, 0)
  const input = {text: 'é'}
  const captured = body(input)
  port.enqueue(captured).apply()
  assert.equal(port.state.values[0], captured)
  input.text = 'changed'
  assert.equal(port.view.bytes, 13, 'The bound includes UTF-8 bytes and JSON framing')
  assert.throws(() => port.enqueue(body('123456')), /capacity/)
  port.enqueue(body(null)).apply()
  assert.throws(() => port.enqueue(body(0)), /capacity/)
  assert.throws(() => port.enqueue(body('x'.repeat(100))), /limit/)
  assert.equal(port.view.messages, 2)
  port.end()
  assert.throws(() => port.enqueue(body('late')), /closed/)
  assert.deepEqual(take(port), {done: false, value: {text: 'é'}})
  assert.deepEqual(take(port), {done: false, value: null})
  assert.deepEqual(take(port), {done: true})
  assert.equal(port.view.bytes, 0)
})

test('a single reader waits for accepted input or EOF and releases its cancellation listener', async () => {
  const port = new Port({messages: 1, bytes: 32}, 32)
  const controller = new AbortController()
  const pending = port.wait(controller.signal)
  assert.equal(port.view.waiting, true)
  await assert.rejects(port.wait(controller.signal), /waiting receiver/)
  const refused = assert.rejects(pending, /Detach/)
  controller.abort(new Error('Detach'))
  await refused
  assert.equal(port.view.waiting, false)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  port.enqueue(body('retained')).apply()
  assert.throws(() => port.wait(controller.signal), /Detach/)
  const signal = new AbortController().signal
  assert.deepEqual(take(port), {done: false, value: 'retained'})
  const delivered = port.wait(signal)
  const change = port.enqueue(body('once'))
  assert.equal(port.view.waiting, true)
  assert.equal(port.dequeue(), null)
  change.apply()
  await delivered
  assert.deepEqual(take(port), {done: false, value: 'once'})
  assert.equal(getEventListeners(signal, 'abort').length, 0)
  const ending = port.wait(signal)
  port.end()
  await ending
  assert.deepEqual(take(port), {done: true})
  assert.equal(getEventListeners(signal, 'abort').length, 0)
})

test('restoring a closed port enforces its aggregate limits and drains duplicate messages before EOF', () => {
  const state = {ended: true, values: [{text: 'é'}, {text: 'é'}, null].map(value => new Content(value, 32))}
  assert.throws(() => new Port({messages: 2, bytes: 30}, 32, state), /capacity/)
  assert.throws(() => new Port({messages: 3, bytes: 29}, 32, state), /capacity/)
  const entries = state.values.map(item => ({...item}))
  let reads = 0
  const restored = new Port({messages: 3, bytes: 30}, 32, {
    ended: true, get values() {return ++reads === 1 ? entries : []},
  })
  assert.equal(restored.view.bytes, 30)
  const checkpoint = restored.state
  entries[0]!.value = 'edited'
  entries[1]!.bytes = 0
  entries.length = 0
  assert.throws(() => restored.enqueue(body('late')), /closed/)
  for (const value of [{text: 'é'}, {text: 'é'}, null]) assert.deepEqual(take(restored), {done: false, value})
  assert.deepEqual(take(restored), {done: true})
  assert.equal(restored.view.bytes, 0)
  assert.deepEqual(checkpoint.values.map(entry => entry.value), [{text: 'é'}, {text: 'é'}, null])
})

test('capture cannot reopen admission when supplied data reenters port closure', async () => {
  const port = new Port({messages: 1, bytes: 32}, 32)
  const value = new Proxy({number: 1}, {getPrototypeOf(target) {
    port.end()
    return Reflect.getPrototypeOf(target)
  }})
  assert.throws(() => port.enqueue(body(value)), /closed/)
  assert.equal(port.view.messages, 0)
})

test('writable waits for enough bytes, loses no drain wake-up and releases listeners on cancellation or closure', async () => {
  const port = new Port({messages: 3, bytes: 12}, 32)
  const signal = new AbortController().signal
  port.enqueue(body('a')).apply()
  port.enqueue(body('éé')).apply()
  const pending = port.writable(body('ééé'), signal)
  await assert.rejects(port.writable(body('ééé'), signal), /waiting sender/)
  await assert.rejects(port.writable(body('x'.repeat(13)), signal), /limit/)
  take(port)
  assert.equal(getEventListeners(signal, 'abort').length, 1, 'One small dequeue does not free enough bytes')
  take(port)
  await pending
  assert.equal(getEventListeners(signal, 'abort').length, 0)
  port.enqueue(body('ééé')).apply()
  const stopped = new AbortController()
  const rejected = assert.rejects(port.writable(body('ééé'), stopped.signal), /Stop/)
  stopped.abort(new Error('Stop'))
  await rejected
  assert.equal(getEventListeners(stopped.signal, 'abort').length, 0)
  take(port)
  await port.writable(body('ééé'), signal) // Drain before registration must also make progress.
  port.enqueue(body('ééé')).apply()
  const closed = assert.rejects(port.writable(body('ééé'), signal), /closed/)
  port.end()
  await closed
  assert.equal(getEventListeners(signal, 'abort').length, 0)
  assert.deepEqual(take(port), {done: false, value: 'ééé'})
})
