import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readEvents, eventText, type EventFrame} from '../adapters/http/events.ts'

test('SSE forwarding preserves complete events across UTF-8 and frame boundaries', async () => {
  const source = ': ready\r\nid: 7\r\nevent: update\r\ndata: Γειά σου\r\ndata: again\r\n\r\n'
  const bytes = new TextEncoder().encode(source)
  async function* chunks() {for (const byte of bytes) yield new Uint8Array([byte])}
  const frames = await Array.fromAsync(readEvents(chunks(), 1024))
  assert.deepEqual(frames, [{comment: 'ready'}, {event: {id: '7', event: 'update', data: 'Γειά σου\nagain'}}])
  async function* encoded() {for (const frame of frames) yield new TextEncoder().encode(eventText(frame))}
  assert.deepEqual(await Array.fromAsync(readEvents(encoded(), 1024)), frames)
})

test('an interrupted SSE frame is not forwarded or joined to the next activation', async () => {
  const frames: EventFrame[] = []
  async function* broken() {yield Buffer.from('id: 1\ndata: accepted\n\nid: 2\ndata: par'); throw new Error('transport lost')}
  await assert.rejects(async () => {for await (const frame of readEvents(broken(), 1024)) frames.push(frame)}, /transport lost/)
  assert.deepEqual(frames, [{event: {id: '1', event: undefined, data: 'accepted'}}])
  async function* resumed() {yield Buffer.from('id: 2\ndata: complete\n\n')}
  assert.deepEqual(await Array.fromAsync(readEvents(resumed(), 1024)), [{event: {id: '2', event: undefined, data: 'complete'}}])
})

test('SSE forwarding bounds incomplete input and rejects malformed UTF-8', async () => {
  async function* oversized() {yield Buffer.from('data: ' + 'x'.repeat(2048))}
  await assert.rejects(Array.fromAsync(readEvents(oversized(), 1024)), /buffer|limit|size/i)
  async function* invalid() {yield new Uint8Array([100, 97, 116, 97, 58, 0xff, 10, 10])}
  await assert.rejects(Array.fromAsync(readEvents(invalid(), 1024)), /encoded data|encoding|UTF-8/i)
})
