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

export function requestStore(endpoint: StoreEndpoint, value: Operation, agent: Agent, signal: AbortSignal): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(value)
    const outgoing = request(endpoint.url, {method: 'POST', agent, signal,
      headers: {'authorization': 'Bearer ' + endpoint.token, 'content-type': 'application/json',
        'content-length': Buffer.byteLength(body)}}, incoming => {
      void (async () => {
        if (incoming.statusCode !== 200) {incoming.resume(); throw new Error('Journal endpoint refused the request (' + incoming.statusCode + ')')}
        const reply = await readStoreJSON(incoming) as Reply
        if (!reply || typeof reply !== 'object' || !Number.isSafeInteger(reply.id) || !Number.isSafeInteger(reply.store))
          throw new Error('Invalid journal acknowledgement')
        resolve(reply.values ? {...reply, values: reply.values.map(value => value === null ? undefined : value)} : reply)
      })().catch(reject)
    })
    outgoing.on('error', reject)
    outgoing.end(body)
  })
}
