import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'

export default async function run(session: DesktopSession, input: {physical: boolean; speech?: {data: string; sha256: string}}) {
  await session.close()
  await session.launch(undefined, input.physical ? {} : {audio: 'synthetic'})
  await session.connectLocal()
  const {page, expect} = session
  await page.evaluate(({physical, speech}) => {
    const evidence = {captures: 0, streams: [] as MediaStream[], peers: [] as RTCPeerConnection[], audio: null as AudioContext | null,
      source: null as AudioBufferSourceNode | null}
    ;(window as any).voiceEvidence = evidence
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async constraints => {
      evidence.captures++
      let stream: MediaStream
      if (physical) stream = await capture(constraints)
      else {
        const audio = evidence.audio = new AudioContext({sampleRate: 48000})
        const source = evidence.source = audio.createBufferSource(), raw = atob(speech!.data)
        const buffer = audio.createBuffer(1, raw.length / 2, 48000), samples = buffer.getChannelData(0)
        for (let i = 0; i < samples.length; i++) {const n = raw.charCodeAt(i * 2) | raw.charCodeAt(i * 2 + 1) << 8; samples[i] = (n > 32767 ? n - 65536 : n) / 32768}
        source.buffer = buffer
        const destination = audio.createMediaStreamDestination()
        source.connect(destination); stream = destination.stream
        await audio.resume()
      }
      evidence.streams.push(stream)
      return stream
    }
    const Peer = RTCPeerConnection
    window.RTCPeerConnection = class extends Peer {constructor(config?: RTCConfiguration) {super(config); evidence.peers.push(this)}}
  }, input)
  const observe = () => page.evaluate(async () => {
    const value = (window as any).voiceEvidence as {captures: number; streams: MediaStream[]; peers: RTCPeerConnection[]}
    const peer = value.peers.at(-1)
    let received = 0
    if (peer) (await peer.getStats()).forEach(report => {if (report.type === 'inbound-rtp') received += report.bytesReceived ?? 0})
    return {captures: value.captures, tracks: value.streams.flatMap(stream => stream.getTracks().map(track => track.readyState)),
      labels: value.streams.flatMap(stream => stream.getAudioTracks().map(track => track.label)), peer: peer?.connectionState, received}
  })
  await allAgents(page)
  await page.getByRole('button', {name: 'Start Voice Call', exact: true}).click()
  await expect(page.getByRole('button', {name: 'Connect audio', exact: true})).toBeVisible()
  assert.equal((await observe()).captures, 0)
  await session.evidence.json('invitation', {capture: input.physical ? 'physical' : 'synthetic',
    instruction: input.physical ? 'The participant must click Connect audio, speak and click End audio. No automatic microphone acquisition is performed.' : 'The evaluator explicitly connects retained synthetic speech.',
    ...(input.speech ? {sha256: input.speech.sha256} : {})})
  if (!input.physical) await page.getByRole('button', {name: 'Connect audio', exact: true}).click()
  await expect(page.getByText('Audio connected.', {exact: true})).toBeVisible({timeout: 120000})
  const instances = await session.api.instances(session.signal)
  const instance = instances.find(value => value.name === 'call')
  assert.ok(instance, 'The published call instance must be visible through ordinary Agents')
  const root = instance.executionId
  const executions = async () => {
    const original = await session.api.inspect(root, session.signal)
    const children = original.calls.flatMap(call => call.childId ? [call.childId] : [])
    return [original, ...await Promise.all(children.map(id => session.api.inspect(id, session.signal)))]
  }
  await session.wait(executions, values => values.some(value => value.calls.some(call => call.target?.id === 'gemini-live-conversation')))
  if (!input.physical) {
    await session.wait(async () => (await session.api.read(root, 0, session.signal)).records,
      records => records.some(record => record.direction === 'output' && (record.content as any)?.type === 'session.ready'))
    await page.evaluate(() => (window as any).voiceEvidence.source.start())
  }
  const records = await session.wait(async () => (await session.api.read(root, 0, session.signal)).records,
    records => records.some(record => record.direction === 'output' && (record.content as any)?.type === 'session.event'
      && (record.content as any).event?.type === 'response' && (record.content as any).event.complete))
  await expect.poll(async () => (await observe()).received).toBeGreaterThan(0)
  const connected = await observe()
  await session.evidence.save('call.png', await page.screenshot(), 'image/png')
  if (!input.physical) await page.getByRole('button', {name: 'End audio', exact: true}).click()
  await expect.poll(async () => (await observe()).tracks.every(state => state === 'ended'), {timeout: 120000}).toBe(true)
  const final = await session.wait(executions, values => values.every(value => value.outcome !== null))
  const usage = await session.api.resource('usage', session.signal)
  await session.evidence.json('result', {capture: input.physical ? 'physical' : 'synthetic', connected, ended: await observe(),
    records, executions: final, usage})
  if (!input.physical) await page.evaluate(async () => {await (window as any).voiceEvidence.audio?.close()})
}
