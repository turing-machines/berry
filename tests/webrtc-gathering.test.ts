import {test} from 'node:test'
import assert from 'node:assert/strict'
import {gatherIce} from '../adapters/webrtc/gathering.ts'

const candidate = 'a=candidate:1 1 udp 1 192.0.2.10 50000 typ relay\r\n'
class Peer extends EventTarget {
  iceGatheringState: RTCIceGatheringState = 'gathering'
  localDescription: {sdp: string} = {sdp: 'v=0\r\n'}
  get peer() {return this as unknown as RTCPeerConnection}
}

test('a pending interface does not erase a gathered candidate at the original bound', async () => {
  const owner = new Peer()
  owner.localDescription.sdp += candidate
  const deadline = new AbortController(), pending = gatherIce(owner.peer, new AbortController().signal, deadline.signal)
  deadline.abort()
  const result = await pending
  assert.deepEqual(result, {sdp: 'v=0\r\n' + candidate, candidates: 1, gathering: 'gathering', bounded: true})
  owner.localDescription.sdp += candidate
  assert.equal(result.candidates, 1)
  assert.equal(result.sdp, 'v=0\r\n' + candidate, 'Later discovery cannot mutate the one published set')
})

test('complete gathering resolves with its original complete observation', async () => {
  const owner = new Peer(), pending = gatherIce(owner.peer, new AbortController().signal, new AbortController().signal)
  owner.localDescription.sdp += candidate
  owner.iceGatheringState = 'complete'
  owner.dispatchEvent(new Event('icegatheringstatechange'))
  assert.deepEqual(await pending, {sdp: 'v=0\r\n' + candidate, candidates: 1, gathering: 'complete', bounded: false})
})

test('an empty candidate set refuses both completed and bounded gathering', async () => {
  const owner = new Peer()
  await assert.rejects(gatherIce(owner.peer, new AbortController().signal, AbortSignal.abort()), /No ICE candidate/)
  owner.iceGatheringState = 'complete'
  await assert.rejects(gatherIce(owner.peer, new AbortController().signal, new AbortController().signal), /No ICE candidate/)
})

test('cancellation fences observed candidates before publication and removes listeners', async () => {
  const owner = new Peer(), controller = new AbortController()
  owner.localDescription.sdp += candidate
  const pending = gatherIce(owner.peer, controller.signal, new AbortController().signal)
  controller.abort(new Error('Original use ended'))
  await assert.rejects(pending, /Original use ended/)
  owner.iceGatheringState = 'complete'
  owner.dispatchEvent(new Event('icegatheringstatechange'))
  await assert.rejects(gatherIce(owner.peer, controller.signal, new AbortController().signal), /Original use ended/)
})
