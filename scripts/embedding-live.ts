import {randomUUID} from 'node:crypto'
import {setTimeout as delay, setImmediate as nextTurn} from 'node:timers/promises'
import {assembleControl} from '../runtime/runtime.ts'
import type {EmbeddingResult} from '../runtime/models/embedding.ts'
import {APIEmbedding} from '../adapters/models/embedding.ts'
import {guardWorkload} from './workload.ts'

await guardWorkload()
const [model, responseModel, provider, space, width, ...texts] = process.argv.slice(2)
if (!model || !responseModel || !provider || !space || !width || texts.length !== 2) {
  throw new Error('Expected: embedding-live.ts <model> <response-model> <provider> <space> <dimensions> <text> <text>')
}
const key = process.env.OPENROUTER_API_KEY
if (!key) throw new Error('OPENROUTER_API_KEY is required')
const adapter = new APIEmbedding({model, responseModel, provider,
  embedding: {space, dimensions: Number(width), normalization: 'l2', maxInputs: 2, maxInputBytes: 1024}},
  {identity: 'isolated-live-access', key: async () => key})
// This is an isolated source witness. It borrows only the explicitly supplied
// provider access, creates no execution database and installs no host service.
const runtime = assembleControl({id: 'embedding-live', identify: randomUUID, bindings: [adapter.binding('embed')],
  clock: {now: Date.now, wait: (ms, signal) => ms === 0 ? nextTurn(undefined, {signal}) : delay(ms, undefined, {signal})},
  limits: {receipts: 1, sessions: 1, calls: 1, dispatches: 1, valueBytes: 1048576, cleanupMs: 5000, io: {messages: 1, bytes: 1024}}})
try {
  const session = (await runtime.start('embed', {space, texts}, {permissions: ['embed'], deadline: Date.now() + 45000})).attachment!
  const result = await session.done, outcome = result.thread.call.outcome!
  if (outcome.status !== 'completed') throw new Error(JSON.stringify({outcome, error: result.thread.call.error}))
  const embedded = outcome.value as EmbeddingResult
  console.log(JSON.stringify({model, space: embedded.space, vectors: embedded.vectors.length,
    dimensions: embedded.vectors.map(vector => vector.length), usage: embedded.usage,
    calls: result.callBudget.used, release: result.thread.call.release, active: runtime.active}))
} finally {await runtime.close()}
