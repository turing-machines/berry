import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import {readFileSync} from 'node:fs'
import {scenario} from '../scenario.ts'
import {digest} from '../evidence.ts'
import {models} from '../../composition/models.ts'
import {immutable, type Json} from '../../machine/memory/value.ts'
import {readGeneration} from '../../machine/models/generation.ts'

// Provider reception only: proposed Tools are retained, never dispatched.
// The complete prepared input is explicit evidence, not reconstructed history.
export default scenario({
  id: 'model-reception', version: '1', boundary: 'contract', modelMode: 'live',
  description: 'Observe one explicitly supplied prepared generation request without executing its proposed Tools.',
  timeoutMs: 600000, evidenceBytes: 67108864,
  async run(context) {
    const {connection, requestFile, requestHash, streamTimeout} = context.input
    if (typeof connection !== 'string' || typeof requestFile !== 'string' || typeof requestHash !== 'string')
      throw new Error('Provide a configured connection, exact private prepared-request file and SHA-256 digest')
    const bytes = readFileSync(requestFile)
    if (bytes.byteLength > 16777216 || digest(bytes) !== requestHash) throw new Error('Prepared request bytes do not match the declared bounded input')
    const original = JSON.parse(bytes.toString())
    const prepared = immutable({...original, ...(streamTimeout ? {stream_timeout: streamTimeout} : {})}), events: Json[] = [], chunks: Json[] = []
    const started = Date.now()
    let result: Json | undefined
    context.collect('reception', async () => {
      await context.evidence.json('reception', {connection, elapsedMs: Date.now() - started, events, chunks, result: result ?? null})
    })
    // Like retained History, exact provider input is private binary evidence:
    // ordinary prose such as "bearer token" must not rewrite its bytes.
    await context.evidence.save('request', bytes, 'application/octet-stream')
    const send: typeof fetch = async (url, init) => {
      const response = await fetch(url, init)
      if (!response.body) return response
      const body = response.body.pipeThrough(new TransformStream({transform(chunk, controller) {
        chunks.push({at: Date.now() - started, bytes: chunk.byteLength})
        controller.enqueue(chunk)
      }}))
      return new Response(body, {status: response.status, statusText: response.statusText, headers: response.headers})
    }
    const catalog = models([new OpenRouterComponent(), new AnthropicComponent()],
      {openrouter: process.env.OPENROUTER_API_KEY ?? ''}, send, [connection])
    const selected = catalog.resolve({select: {operation: 'generation', interaction: 'stream'}},
      {operation: 'generation', tools: true, structured_output: false}, new Set([connection]))
    result = await selected.generation.execute(prepared, {id: 'reception', signal: context.signal, port: {
      async emit(message) {events.push({at: Date.now() - started, message}); return events.length},
      async emitBatch(messages) {return Promise.all(messages.map(message => this.emit(message)))},
      async receive() {throw new Error('This diagnostic does not receive input')},
    }}) as unknown as Json
  },
  graders: [{id: 'complete-response', version: '1', required: true, async assess(evidence) {
    const {result} = await evidence.json<{result: {isError: boolean; content: Json} | null}>('reception')
    let complete = false
    if (result && !result.isError) {
      const value = readGeneration(result.content)
      complete = value.status === 'completed' || value.status === 'tool_calls'
    }
    return {status: complete ? 'pass' : 'fail', evidence: ['request', 'reception'],
      explanation: 'One complete provider response is required. Proposed Tools are never executed; this is not application acceptance or proof of an optimal trajectory.'}
  }}],
})
