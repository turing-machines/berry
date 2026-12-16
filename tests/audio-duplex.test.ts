import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {test} from 'node:test'
import WebSocket from 'ws'
import {audioProtocols} from '../adapters/audio/handshake.ts'
import {audioWire, decodeAudio, encodeAudio} from '../adapters/audio/pcm.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {AudioResource} from '../adapters/realtime-audio/audio.ts'
import {WebSocketDuplex} from '../adapters/websocket/duplex.ts'
import {audioAttachments} from '../host/audio-access.ts'
import {assembleControl} from '../runtime/runtime.ts'
import {audioUpgrade} from '../server/realtime-audio.ts'
import {http} from '../server/http.ts'
import {Listener} from '../server/listener.ts'
import {routePath} from '../server/routes.ts'
import {isObject} from '../utils/object.ts'

test('refusing an occupied audio transport preserves the original connection across runtimes', {timeout: 10000}, async t => {
  await using resources = new AsyncDisposableStack()
  const clock = new SystemClock(), audio = new AudioResource('capture', clock, {seconds: 10, connections: 1})
  const limits = {sessions: 1, calls: 4, receipts: 8, dispatches: 1, cleanupMs: 1000, valueBytes: 8192, io: {messages: 4, bytes: 4096}}
  const start = async (id: string) => {
    // Give each runtime its own incarnation and both sessions the same local identity.
    const identities = [id, 'same-session']
    const runtime = assembleControl({id, clock, identify: () => identities.shift() ?? randomUUID(), limits, bindings: [audio.facility[1]]})
    resources.defer(async () => {await runtime.close()})
    return (await runtime.start('capture', {seconds: 10}, {
      permissions: ['capture'], deadline: Date.now() + 8000})).attachment!
  }
  const owner = await start('first')
  const invitation = await owner.read(t.signal)
  assert.ok(!invitation.done && isObject(invitation.value) && invitation.value.type === 'audio.ready')
  const connection = audio.connection(owner.view.id, owner.view.thread.call.id)
  const second = await start('second')
  assert.equal(second.view.id, owner.view.id)
  const refused = await second.done
  assert.equal(refused.thread.call.id, owner.view.thread.call.id)
  assert.deepEqual(refused.thread.call.outcome, {status: 'failed', value: {error: 'Audio transport is at capacity'}})
  assert.equal(connection.result().closed, false)
  await owner.stop()
  await owner.done
  assert.equal(connection.result().closed, true)
})

test('a delegated audio call exchanges original PCM, enforces a bounded loan and releases the original transport', {timeout: 15000}, async t => {
  const clock = new SystemClock(), audio = new AudioResource('capture', clock, {seconds: 12, connections: 1})
  const permissions = ['routine', 'borrower', 'consume', 'capture']
  const runtime = assembleControl({id: 'audio', identify: randomUUID, clock, limits: {sessions: 2, calls: 32, receipts: 16, dispatches: 8, cleanupMs: 1000,
    valueBytes: 65536, io: {messages: 16, bytes: 65536}}, bindings: [audio.facility[1],
    {id: 'routine', body: null, imports: {capture: 'capture', borrower: 'borrower'}, executor: {async execute(ctx) {
      const capture = await ctx.call('capture', {seconds: 12})
      const invitation = await capture.read(ctx.signal)
      if (invitation.done) throw new Error('Missing invitation')
      await ctx.io.write(invitation.value)
      await ctx.io.read()
      const probe = async (milliseconds: number, declared: number | null) => (await ctx.call('borrower', {
        source: capture.id, milliseconds, ...(declared === null ? {} : {audio: {call: capture.id, milliseconds: declared}})})).wait()
      const absent = await probe(10, null), enlarged = await probe(20, 10), granted = await probe(10, 10)
      return {status: 'completed', value: {absent, enlarged, granted, capture: await capture.wait()}}
    }}},
    {id: 'borrower', body: null, imports: {consume: 'consume'}, executor: {async execute(ctx) {
      return (await ctx.call('consume', ctx.input)).wait()
    }}},
    {id: 'consume', body: null, executor: {async execute(ctx) {
      const {source, milliseconds} = ctx.input as {source: string; milliseconds: number}
      const claim = () => audioAttachments(() => runtime, audio)(ctx, source, milliseconds, ctx.signal)
      let media
      try {media = claim()} catch (error) {return {status: 'failed', value: (error as Error).message}}
      try {
        assert.throws(claim, /already attached/)
        const take = await media.capture()
        if (!take.complete || take.frames.length !== 1) throw new Error('Did not capture the whole frame')
        await media.play(Int16Array.of(-1234, 2345))
        return {status: 'completed', value: [...take.frames[0]!.samples]}
      } finally {await media.close()}
    }}},
  ]})
  t.after(() => runtime.close())
  const credential = randomUUID(), outsider = randomUUID()
  const connect = (token: string) => token === credential || token === outsider ? runtime.connect({
    scope: token === credential ? 'operator' : 'other', entries: ['routine'], permissions, deadline: Date.now() + 14000}) : undefined
  const listener = new Listener(http({connect, requestBytes: 4096}), 'loopback', 0, audioUpgrade(audio, connect, t.signal))
  t.after(() => listener.close())
  const base = await listener.listen(), owner = connect(credential)!
  t.after(() => owner.dispose())
  const admission = await owner.startSession({binding: 'routine', input: null, requestId: 'call'}, undefined, {attach: true})
  const root = admission.attachment!, message = await root.read(t.signal)
  assert.ok(!message.done && isObject(message.value) && message.value.type === 'audio.ready' && message.value.session === admission.sessionId)
  const call = message.value.call
  assert.equal(typeof call, 'string')
  const url = new URL(base.replace('http:', 'ws:') + routePath('audio', admission.sessionId))
  url.searchParams.set('call', String(call))
  const open = async (token: string, origin?: string) => {
    const socket = new WebSocket(url, audioProtocols({token}), {
      handshakeTimeout: 3000, ...(origin && {origin})})
    const wire = new WebSocketDuplex(socket, t.signal, audioWire.queueBytes)
    await once(socket, 'open', {signal: t.signal})
    return {wire, closed: once(socket, 'close', {signal: t.signal})}
  }
  await assert.rejects(open('invalid'), /401/)
  await assert.rejects(open(outsider), /403/)
  await assert.rejects(open(credential, 'https://other.invalid'), /403/)
  url.searchParams.set('call', 'missing')
  await assert.rejects(open(credential), /409/) // Active session, unavailable audio call
  url.searchParams.set('call', String(call))
  const {wire: peer, closed} = await open(credential)
  const readControl = async () => {
    const frame = await peer.receive(t.signal)
    assert.equal(typeof frame, 'string')
    return JSON.parse(frame as string)
  }
  assert.equal((await readControl()).protocol, audioWire.protocol)
  await root.send(null, 'start-capture')
  assert.equal((await readControl()).type, 'listening')
  const input = Int16Array.from({length: audioWire.inputSamples}, (_, i) => i - 239)
  peer.send(encodeAudio(input, 0, 0, 0))
  assert.deepEqual(await readControl(), {type: 'credit', frames: 1})
  const bytes = await peer.receive(t.signal)
  assert.ok(bytes instanceof Uint8Array)
  const output = decodeAudio(bytes, audioWire.outputSamples)
  assert.deepEqual(output.samples.slice(0, 2), Int16Array.of(-1234, 2345))
  assert.ok(output.samples.slice(2).every(sample => sample === 0))
  peer.send(JSON.stringify({type: 'credit', generation: output.generation, frames: 1}))
  const cut = await readControl()
  assert.deepEqual(cut, {type: 'cut', generation: output.generation + 1})
  peer.send(JSON.stringify(cut))
  peer.send(JSON.stringify({type: 'close'}))
  const end = (await root.done).thread.call.outcome
  assert.ok(end?.status === 'completed' && isObject(end.value), JSON.stringify(end))
  const {capture, granted, absent, enlarged} = end.value
  assert.deepEqual(granted, {status: 'completed', value: [...input]})
  assert.deepEqual(absent, {status: 'failed', value: 'Audio source was not lent to this routine'})
  assert.deepEqual(enlarged, absent)
  assert.ok(isObject(capture) && capture.status === 'completed' && isObject(capture.value), JSON.stringify(capture))
  assert.deepEqual([capture.value.input_frames, capture.value.output_frames, capture.value.closed, capture.value.error], [1, 1, true, null])
  assert.equal((await closed)[0], 1000)
  await assert.rejects(open(credential), /404/) // The in-memory session has ended
})
