import {request, type Agent} from 'node:http'
import {constants} from 'node:buffer'
import type {Operation, Reply, StoreEndpoint} from './protocol.ts'

export type {StoreEndpoint} from './protocol.ts'

// The transport carries JSON strings already admitted by the journal contract.
// Four UTF-8 bytes per code point is the wire bound of Node's string capacity.
export async function readStoreJSON(stream: AsyncIterable<Uint8Array>): Promise<unknown> {
  const decoder = new TextDecoder('utf-8', {fatal: true}), parts: string[] = []
  let bytes = 0, characters = 0
  for await (const part of stream) {
    bytes += part.byteLength
    if (bytes > constants.MAX_STRING_LENGTH * 4) throw new Error('Journal frame exceeds runtime string capacity')
    const text = decoder.decode(part, {stream: true})
    characters += text.length
    if (characters > constants.MAX_STRING_LENGTH) throw new Error('Journal frame exceeds runtime string capacity')
    parts.push(text)
  }
  parts.push(decoder.decode())
  return JSON.parse(parts.join(''))
}

const frameType = 'application/vnd.berry.store-frame', frameLimit = 1 << 30

// A message carrying bytes, such as a snapshot, travels as a frame: its JSON
// with each byte array replaced by {"$binary": position}, then the raw arrays.
// Base64 inside JSON tripled the cost of moving a snapshot between processes.
export function encodeStoreMessage(value: unknown): Readonly<{type: string; body: Buffer}> {
  const binaries: Uint8Array[] = []
  const text = JSON.stringify(value, function (this: Record<string, unknown>, key, item) {
    const raw = this[key]
    return raw instanceof Uint8Array ? {$binary: binaries.push(raw) - 1} : item
  })
  if (!binaries.length) return {type: 'application/json', body: Buffer.from(text)}
  const json = Buffer.from(text), header = Buffer.alloc(8 + 4 * binaries.length)
  header.writeUInt32LE(json.byteLength, 0); header.writeUInt32LE(binaries.length, 4)
  for (const [index, binary] of binaries.entries()) header.writeUInt32LE(binary.byteLength, 8 + 4 * index)
  return {type: frameType, body: Buffer.concat([header, json, ...binaries])}
}

export async function readStoreMessage(stream: AsyncIterable<Uint8Array>, type: string | undefined): Promise<unknown> {
  if (type === 'application/json') return readStoreJSON(stream)
  if (type !== frameType) throw new Error('Invalid journal representation')
  const parts: Uint8Array[] = []
  let bytes = 0
  for await (const part of stream) {
    if ((bytes += part.byteLength) > frameLimit) throw new Error('Journal frame exceeds its limit')
    parts.push(part)
  }
  const frame = Buffer.concat(parts, bytes)
  if (frame.byteLength < 8) throw new Error('Invalid journal frame')
  const length = frame.readUInt32LE(0), count = frame.readUInt32LE(4), binaries: Uint8Array[] = []
  let offset = 8 + 4 * count + length
  if (offset > frame.byteLength) throw new Error('Invalid journal frame')
  for (let index = 0; index < count; index++) {
    const size = frame.readUInt32LE(8 + 4 * index)
    if (offset + size > frame.byteLength) throw new Error('Invalid journal frame')
    binaries.push(new Uint8Array(frame.buffer, frame.byteOffset + offset, size))
    offset += size
  }
  if (offset !== frame.byteLength) throw new Error('Invalid journal frame')
  const json = frame.toString('utf8', 8 + 4 * count, 8 + 4 * count + length)
  return JSON.parse(json, (_key, item) => {
    if (item && typeof item === 'object' && Object.keys(item).length === 1 && Number.isSafeInteger(item.$binary)) {
      const binary = binaries[item.$binary]
      if (!binary) throw new Error('Invalid journal frame')
      return binary
    }
    return item
  })
}

export function requestStore(endpoint: StoreEndpoint, value: Operation, agent: Agent, signal: AbortSignal): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const {type, body} = encodeStoreMessage(value)
    const outgoing = request(endpoint.url, {method: 'POST', agent, signal,
      headers: {'authorization': 'Bearer ' + endpoint.token, 'content-type': type,
        'content-length': body.byteLength}}, incoming => {
      void (async () => {
        if (incoming.statusCode !== 200) {incoming.resume(); throw new Error('Journal endpoint refused the request (' + incoming.statusCode + ')')}
        const reply = await readStoreMessage(incoming, incoming.headers['content-type']) as Reply
        if (!reply || typeof reply !== 'object' || !Number.isSafeInteger(reply.id) || !Number.isSafeInteger(reply.store))
          throw new Error('Invalid journal acknowledgement')
        resolve(reply.values ? {...reply, values: reply.values.map(value => value === null ? undefined : value)} : reply)
      })().catch(reject)
    })
    outgoing.on('error', reject)
    outgoing.end(body)
  })
}
