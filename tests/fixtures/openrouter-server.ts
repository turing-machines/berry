import assert from 'node:assert/strict'
import {createServer, type ServerResponse} from 'node:http'
import {once} from 'node:events'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

export function completion(response: ServerResponse, model: string, delta: object, finish: string | null) {
  const frame = {id: 'controlled', model, choices: [{index: 0, delta, finish_reason: finish}]}
  response.writeHead(200, {'content-type': 'text/event-stream'})
  response.end('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n')
}

type ChatMessage = {role: string; content: string; tool_call_id?: string}

// A native tool message has one metadata line. Framed text sections (content,
// stdout/stderr, entries, matches) follow the first newline without double-escaping.
export function toolReceipt(text: string) {
  const end = text.indexOf('\n')
  if (end < 0) {
    const receipt = JSON.parse(text)
    if (receipt.status === 'completed' && receipt.value && typeof receipt.value === 'object' && 'exitCode' in receipt.value) {
      receipt.value.stdout ??= ''
      receipt.value.stderr ??= ''
    }
    return receipt
  }
  const receipt = JSON.parse(text.slice(0, end))
  assert.equal(receipt.status, 'completed')
  const tagEnd = text.indexOf('\n', end + 1)
  assert.ok(tagEnd > end)
  const tag = text.slice(end + 1, tagEnd)
  const body = text.slice(tagEnd + 1)
  if (tag === 'content') {
    receipt.value.content = body
  } else if (tag === 'stdout') {
    if (typeof receipt.value.stdoutChars === 'number') {
      const len = receipt.value.stdoutChars
      delete receipt.value.stdoutChars
      receipt.value.stdout = body.slice(0, len)
      assert.ok(body.startsWith('\nstderr\n', len))
      receipt.value.stderr = body.slice(len + '\nstderr\n'.length)
    } else {
      receipt.value.stdout = body
      receipt.value.stderr = ''
    }
  } else if (tag === 'stderr') {
    receipt.value.stdout = ''
    receipt.value.stderr = body
  } else if (tag === 'entries') {
    receipt.value.entries = body.split('\n').map(line => {
      if (line.endsWith('/')) return {name: line.slice(0, -1), type: 'directory'}
      if (line.endsWith('@')) return {name: line.slice(0, -1), type: 'symlink'}
      if (line.endsWith('?')) return {name: line.slice(0, -1), type: 'special'}
      return {name: line, type: 'file'}
    })
  } else if (tag === 'matches') {
    receipt.value.matches = body.split('\n').map(line => {
      const hit = /^([^:]+):(\d+):(.*)$/.exec(line)
      return hit ? {path: hit[1], line: Number(hit[2]), text: hit[3]} : {path: line}
    })
  } else {
    assert.fail('Unexpected tool receipt section: ' + tag)
  }
  return receipt
}

// The provider sees a receipt when a tool starts and a later notification
// carrying the outcome. Correlate the two before the scripted model replies.
export function deliveredMessages(messages: ChatMessage[]): ChatMessage[] {
  const accepted = new Map<string, string>()
  return messages.flatMap(message => {
    if (message.role === 'tool') {
      const receipt = toolReceipt(message.content)
      if (receipt.status === 'accepted' && message.tool_call_id) {
        accepted.set(receipt.callId, message.tool_call_id)
        return {...message, tool_call_id: 'accepted-' + message.tool_call_id}
      }
    }
    if (message.role === 'user' && typeof message.content === 'string' && message.content.startsWith('{"toolResults":')) {
      return JSON.parse(message.content).toolResults.map(({id, outcome}: {id: string; outcome: unknown}) => {
        if (!accepted.has(id)) throw new Error('Completion without its admission receipt')
        return {role: 'tool', tool_call_id: accepted.get(id)!, content: JSON.stringify(outcome)}
      })
    }
    return message
  })
}

// The controlled provider only sees OpenRouter messages. Remembering a line
// requires a successful read result in the next generation's actual context.
export function chatCompletion(messages: ChatMessage[], answer?: string) {
  const results = messages.filter(message => message.role === 'tool')
  if (results.at(-1)?.tool_call_id?.startsWith('accepted-')) return {delta: {content: ''}, finish: 'stop'}
  const reads = results.filter(result => result.tool_call_id?.startsWith('read-')).map(result => toolReceipt(result.content).value)
  const message = reads.at(-1)
  if (message?.done) return {delta: {content: 'Finished.'}, finish: 'stop'}
  const last = results.at(-1)?.tool_call_id
  const role = last?.startsWith('read-') ? 'assistant' : undefined
  if (role === 'assistant' && message.value === 'interrupted') return {delta: {content: ''}, finish: null}
  const id = (role ?? 'read') + '-' + results.length
  const content = answer ?? reads.map(read => read.value).join(' / ')
  const args = role ? {value: content} : {}
  return {delta: {content: role ? '' : 'I will read the next message.', tool_calls: [{index: 0, id, type: 'function', function: {
    name: role ? 'io_write' : 'io_read', arguments: JSON.stringify(args),
  }}]}, finish: 'tool_calls'}
}

// Replace only the supplier transport in the CLI subprocess. All local
// runtime requests retain their original destinations.
export async function openRouterServer(directory: string, reply: (path: string, body: any, response: ServerResponse) => Promise<void> | void, key = 'fixture-key') {
  const failures: string[] = []
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer ' + key)
      if (req.method === 'GET' && req.url === '/api/v1/key') {
        res.writeHead(200).end()
        return
      }
      const chunks = await Array.fromAsync(req)
      await reply(req.url!, JSON.parse(Buffer.concat(chunks).toString()), res)
    } catch (error) {failures.push(String(error)); res.writeHead(400).end()}
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const preload = join(directory, 'openrouter-test.mjs')
  await writeFile(preload, `const send = globalThis.fetch
globalThis.fetch = (url, init) => {
  const target = new URL(url instanceof Request ? url.url : url)
  if (target.origin !== 'https://openrouter.ai') return send(url, init)
  const local = 'http://127.0.0.1:${address.port}' + target.pathname + target.search
  return send(url instanceof Request ? new Request(local, url) : local, init)
}`)
  return {failures, preload: '--import=' + pathToFileURL(preload).href, close: async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }}
}
