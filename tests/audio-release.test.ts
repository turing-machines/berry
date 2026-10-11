import {test} from 'node:test'
import assert from 'node:assert/strict'
import {AudioAttachment, type AudioIO} from '../machine/audio-attachment.ts'
import {SystemClock} from '../adapters/clock/system.ts'

test('audio attachment joins release reentered from its cancellation signal', async () => {
  let cuts = 0, releases = 0, reentrant: Promise<void> | undefined
  const done = Promise.withResolvers<void>()
  const io: AudioIO = {done: done.promise, generation: 0, receive: async () => undefined,
    writable: async () => {}, drain: async () => {}, write: () => ({status: 'accepted', generation: 0}),
    cut: async () => ({generation: ++cuts})}
  const attachment = new AudioAttachment({invocation: 'model', sender: 'send', source: 'transport', milliseconds: 20},
    io, new SystemClock(), new AbortController().signal, () => {releases++})
  attachment.signal.addEventListener('abort', () => {reentrant = attachment.close()}, {once: true})
  const original = attachment.close()
  await original
  await reentrant
  done.resolve()
  assert.equal(cuts, 1, 'One admitted attachment owns one output cut')
  assert.equal(releases, 1, 'A repeated release cannot relinquish a later attachment')
  assert.equal(original, reentrant)
})
