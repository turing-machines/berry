import {audioProtocol} from './handshake.ts'
import {pcmBytes, pcmSamples} from '../../utils/pcm.ts'

// One wire format for every client and host. PCM bytes are little endian.
// Credits count 10 ms frames, including frames waiting in the device worklet.
const frameMs = 10, inputRate = 48000, outputRate = 24000
export const audioWire = Object.freeze({
  protocol: audioProtocol, queueBytes: 65536, frameMs, inputRate, outputRate,
  inputSamples: inputRate * frameMs / 1000, outputSamples: outputRate * frameMs / 1000, credits: 50,
  playoutFrames: 8, fadeMs: 5,
  headerBytes: 16,
  idleMs: 5000,
  setupMs: 30000,
})

export function encodeAudio(samples: Int16Array, generation: number, sequence: number, position: number,
  bytes: Uint8Array = new Uint8Array(audioWire.headerBytes + samples.byteLength)): Uint8Array {
  if (bytes.byteLength !== audioWire.headerBytes + samples.byteLength) throw new Error('Invalid PCM frame storage')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), pcm = pcmBytes(samples)
  if (pcm.buffer !== bytes.buffer || pcm.byteOffset !== bytes.byteOffset + audioWire.headerBytes)
    bytes.set(pcm, audioWire.headerBytes)
  view.setUint32(0, generation, true)
  view.setUint32(4, sequence, true)
  view.setFloat64(8, position, true)
  return bytes
}

export function decodeAudio(bytes: Uint8Array, count: number) {
  if (bytes.byteLength !== audioWire.headerBytes + count * 2) throw new Error('Invalid PCM frame size')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const generation = view.getUint32(0, true), sequence = view.getUint32(4, true), position = view.getFloat64(8, true)
  if (!Number.isSafeInteger(position) || position < 0) throw new Error('Invalid PCM position')
  return {generation, sequence, position, samples: pcmSamples(bytes.subarray(audioWire.headerBytes))}
}
