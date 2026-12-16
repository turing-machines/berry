import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import WebSocket from 'ws'

// Use the running daemon's queue API; never edit its database or start a second host.
const input = JSON.parse(readFileSync(0, 'utf8'))
const daemon = JSON.parse(execFileSync('codex', ['app-server', 'daemon', 'version'], {timeout: 10000, encoding: 'utf8'}))
if (daemon.status !== 'running' || !daemon.socketPath) throw new Error('The Codex daemon is unavailable')
const socket = new WebSocket('ws+unix://' + daemon.socketPath + ':/')
const deadline = setTimeout(() => {socket.terminate(); process.exitCode = 1}, 20000)
const pending = new Map()
let sequence = 0
socket.on('message', raw => {
  const reply = JSON.parse(raw)
  const request = pending.get(reply.id)
  if (!request) return
  pending.delete(reply.id)
  if (reply.error) request.reject(new Error(reply.error.message))
  else request.resolve(reply.result)
})
socket.on('close', () => {
  for (const request of pending.values()) request.reject(new Error('Codex disconnected'))
})
const call = (method, params) => new Promise((resolve, reject) => {
  const id = ++sequence
  pending.set(id, {resolve, reject})
  socket.send(JSON.stringify({id, method, params}))
})
try {
  await new Promise((resolve, reject) => {socket.once('open', resolve); socket.once('error', reject)})
  await call('initialize', {clientInfo: {name: 'berry-ci-watch', version: '1'}, capabilities: {experimentalApi: true}})
  const {thread} = await call('thread/read', {threadId: input.thread, includeTurns: false})
  let removed = 0
  if (input.messages?.length) {
    const owned = new Set(input.messages)
    const queued = []
    let cursor = null
    do {
      const page = await call('thread/queue/list', {threadId: input.thread, cursor, limit: 100})
      queued.push(...page.data)
      cursor = page.nextCursor
    } while (cursor !== null)
    for (const item of queued) {
      if (item.input.length !== 1 || item.input[0].type !== 'text' || !owned.has(item.input[0].text)) continue
      await call('thread/queue/delete', {threadId: input.thread, queuedSubmissionId: item.id})
      removed++
    }
  }
  console.log(JSON.stringify({idle: thread.status.type === 'idle' || thread.status.type === 'notLoaded', removed}))
} finally {
  clearTimeout(deadline)
  socket.close()
}
