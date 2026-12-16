// Exercise the installed host over its public endpoint. Substitute only the
// vendor's network response so both provider turns use the real model adapter.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {Session as Inspector} from 'node:inspector/promises'
import {availableParallelism, loadavg, tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {launch} from '../tests/fixtures/cli-runtime.ts'
import {guardWorkload} from './workload.ts'

await guardWorkload()
const [size, width, destination, repetitions = '3', mode = 'ram'] = process.argv.slice(2)
const count = Number(size), processes = width === 'auto' ? width : Number(width), waves = Number(repetitions)
assert.ok(Number.isSafeInteger(count) && count > 0 && (processes === 'auto' || Number.isSafeInteger(processes) && processes > 0) && destination && Number.isSafeInteger(waves) && waves > 0)
assert.ok(mode === 'ram' || mode === 'recover')
const output = resolve(destination)
await mkdir(output, {recursive: true})
const root = await mkdtemp(join(tmpdir(), 'berry-endpoint-load-'))
const turns = new Map(), completed = new Map(), cleanups = []
const signal = AbortSignal.timeout(300000)
const inspector = new Inspector()
inspector.connect()
await inspector.post('Profiler.enable')
await inspector.post('Profiler.setSamplingInterval', {interval: 2000})
await inspector.post('Profiler.start')
const vendor = createServer(async (req, res) => {
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const {model, messages, tools} = JSON.parse(Buffer.concat(chunks).toString())
    const pid = req.headers['x-measured-process']
    turns.set(pid, (turns.get(pid) ?? 0) + 1)
    const input = Number(messages.find(item => item.role === 'user').content)
    assert.ok(Number.isSafeInteger(input))
    const results = messages.filter(item => item.role === 'tool')
    let delta, finish
    if (results.length) {
      assert.equal(results.length, 2)
      const values = Object.fromEntries(results.map(item => [item.tool_call_id, JSON.parse(item.content)]))
      assert.deepEqual(values.scale, {status: 'completed', value: input * 2})
      assert.deepEqual(values.increment, {status: 'completed', value: input + 1})
      completed.set(pid, (completed.get(pid) ?? 0) + 1)
      delta = {content: JSON.stringify({result: values.scale.value + values.increment.value})}
      finish = 'stop'
    } else {
      assert.deepEqual(tools.map(tool => tool.function.name).sort(), ['increment', 'scale'])
      delta = {tool_calls: ['scale', 'increment'].map((name, index) => ({index, id: name, type: 'function', function: {name, arguments: JSON.stringify({input})}}))}
      finish = 'tool_calls'
    }
    await delay(8 + input % 9, undefined, {signal})
    res.writeHead(200, {'content-type': 'text/event-stream'})
    res.end('data: ' + JSON.stringify({id: 'reply', model, choices: [{index: 0, delta, finish_reason: finish}],
      usage: {prompt_tokens: 64, completion_tokens: 16, total_tokens: 80}}) + '\n\ndata: [DONE]\n\n')
  } catch (error) {console.error(error); res.writeHead(500).end()}
})
try {
  vendor.listen(0, '127.0.0.1')
  await once(vendor, 'listening')
  const transport = join(root, 'vendor.mjs'), config = join(root, 'host.json')
  await writeFile(transport, `const send = globalThis.fetch
globalThis.fetch = (url, options) => {
  if (String(url) === 'https://openrouter.ai/api/v1/chat/completions') return send('http://127.0.0.1:${vendor.address().port}', {...options, headers: {'x-measured-process': String(process.pid)}})
  if (!['127.0.0.1','localhost'].includes(new URL(url).hostname)) throw new Error('Unexpected network destination')
  return send(url, options)
}`)
  await writeFile(config, JSON.stringify({runtime: {processes}}))
  const schema = 'inputSchema: {type: integer}\noutputSchema: {type: integer}\n---\n'
  await writeFile(join(root, 'agent.md'), '---\ntools: [./scale.ts#scale, ./increment.py#increment]\nfrom: io_read\n' + schema + 'Use both tools and add their results.')
  await writeFile(join(root, 'scale.ts'), 'export function scale(input: number): number {return input * 2}')
  await writeFile(join(root, 'increment.py'), 'def increment(input: int) -> int:\n    return input + 1')
  const manifest = join(root, 'berry.json')
  await writeFile(manifest, JSON.stringify({name: 'hybrid', exports: {agent: 'agent.md'}, entrypoint: 'agent'}))
  const start = performance.now()
  const host = await launch({signal, after: callback => cleanups.push(callback)}, root, manifest, undefined, {
    BERRY_AUTO_UPDATE: '0', BERRY_HOST_CONFIG: config, BERRY_LOG: 'error', BERRY_MODEL_PROVIDER: 'openrouter', BERRY_MODEL: 'minimax/minimax-m3', OPENROUTER_API_KEY: 'benchmark',
    NODE_OPTIONS: '--import=' + pathToFileURL(transport).href + ' --cpu-prof --cpu-prof-interval=2000 --cpu-prof-dir=' + output,
  })
  try {
    const ready = performance.now()
    const results = []
    for (let wave = 0; wave < waves; wave++) {
      completed.clear()
      turns.clear()
      const begin = performance.now()
      const sessions = await Promise.all(Array.from({length: count}, async (_, i) => {
        const command = {binding: host.entries.agent, requestId: wave + ':' + i, input: null, persist: mode === 'recover'}
        const events = host.client.startSession(command, signal, {stream: true})
        const {value} = await events.next()
        assert.equal(value.type, 'admitted')
        return {id: value.value.sessionId, receipt: value.value, command, events}
      }))
      const recorded = performance.now()
      if (mode === 'recover') {
        const connection = () => readFile(join(root, 'runtime/connection.json'), 'utf8').then(JSON.parse)
        const previous = await connection()
        process.kill(previous.pid, 'SIGKILL')
        let replacement
        do {
          await delay(50, undefined, {signal})
          replacement = await connection()
        } while (replacement.pid === previous.pid)
        assert.equal(replacement.url, previous.url)
        assert.equal(replacement.token, previous.token)
        await Promise.all(sessions.map(async session => {
          try {await session.events.return()}
          catch (error) {
            if (error.problem?.domain !== 'transport' || error.problem.code !== 'unavailable') throw error
          }
          assert.deepEqual(await host.client.startSession(session.command, signal), session.receipt)
          session.events = host.client.streamSessionEvents(session.id, {}, signal)
        }))
      }
      const admitted = performance.now()
      const latency = await Promise.all(sessions.map(async ({id, events}, i) => {
        await host.client.writeSessionInput(id, {requestId: 'input', value: i}, signal)
        let final
        for await (const event of events) if (event.type === 'outcome') final = event.value
        assert.deepEqual(final, {status: 'completed', value: 3 * i + 1})
        return performance.now() - admitted
      }))
      const finished = performance.now()
      latency.sort((a, b) => a - b)
      assert.equal([...completed.values()].reduce((a, b) => a + b, 0), count)
      assert.equal([...turns.values()].reduce((a, b) => a + b, 0), 2 * count)
      if (processes !== 'auto' && count >= processes * 8) assert.equal(completed.size, processes)
      const result = {count, processes, mode, wave, node: process.version, availableCPUs: availableParallelism(), loadAverage: loadavg()[0], startupMs: ready - start, admissionMs: recorded - begin, recoveryMs: admitted - recorded, inputToOutcomeMs: finished - admitted,
        sessionsPerSecond: count * 1000 / (finished - admitted), fullSessionsPerSecond: count * 1000 / (finished - begin),
        p50Ms: latency[Math.ceil(count * 0.5) - 1], p99Ms: latency[Math.ceil(count * 0.99) - 1], completed: Object.fromEntries(completed)}
      results.push(result)
      console.log(JSON.stringify(result))
    }
    await writeFile(join(output, 'result.json'), JSON.stringify(results, null, 2))
  } catch (error) {
    await writeFile(join(output, 'failure.log'), String(error.stack) + '\n' + host.diagnostics())
    throw error
  }
  finally {await host.stop()}
} finally {
  for (const cleanup of cleanups.reverse()) await cleanup()
  const {profile} = await inspector.post('Profiler.stop')
  inspector.disconnect()
  await writeFile(join(output, 'client-and-provider.cpuprofile'), JSON.stringify(profile))
  vendor.closeAllConnections()
  vendor.close()
  await rm(root, {recursive: true, force: true})
}
