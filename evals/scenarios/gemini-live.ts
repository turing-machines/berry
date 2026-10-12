import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {Control} from '../../machine/control/control.ts'
import {Bindings} from '../../machine/control/bindings.ts'
import {Installations} from '../../machine/installations.ts'
import {Machine} from '../../machine/machine.ts'
import {Usage} from '../../machine/usage.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {GeminiLiveComponent} from '../../components/gemini-live/component.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {compositionLoader} from '../../composition/native.ts'
import {Communication} from '../../composition/communication.ts'
import {buildComposition} from '../../native/build.ts'
import {importBundle} from '../../machine/memory/bundle.ts'
import type {Json} from '../../machine/memory/value.ts'

export default scenario({id: 'gemini-live', version: '2', boundary: 'contract', modelMode: 'live', timeoutMs: 90000,
  description: 'One isolated native prompt calls a declared tool through Gemini Live, retains real PCM/transcript/provider evidence and joins the session.', evidenceBytes: 33554432,
  async run(context) {
    const key = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY
    if (!key) throw new Error('This explicit live evaluation requires GEMINI_API_KEY or GOOGLE_API_KEY')
    const clock = new SystemClock(), history = await History.open(new FileStore(join(context.directory, 'machine.sqlite')), randomUUID, {log: context.log})
    const state = new State(history), bindings = new Bindings([]), installations = await Installations.open(history, bindings, state)
    const control = await Control.open(history, bindings, clock, 3, context.log)
    const machine = new Machine(control, installations, state)
    context.defer('isolated machine', () => machine.close())
    const usage = new Usage(state, history.revision, '0.05', context.log)
    const component = new GeminiLiveComponent({clock, environment: {}, access: new ComponentAccess(machine, clock, 'gemini-live')})
    context.defer('Gemini credential owner', async () => component.close())
    await component.start()
    const descriptor = component.describe().models[0]!, resource = component.connect(descriptor, key, fetch, clock)!
    const catalog = new ModelCatalog([resource], [], usage), grants = [descriptor.connection, 'lookup', "machine.call.read", "machine.call.send"]
    const toolCalls: Json[] = []
    bindings.prepare([...catalog.bindings, ...new Communication(machine, clock, grants).bindings,
      {id: 'lookup', version: '1', tool: {definition: {name: 'lookup', description: 'Read the exact current evaluation color. Call once; no input fields are needed.',
        input: {type: 'object', properties: {}, additionalProperties: false}}, async execute(args, call) {
        toolCalls.push({call: call.id, args: args as Json})
        return {isError: false, content: {color: 'violet'}}
      }}}])()
    await installations.bind(compositionLoader(catalog, grants))
    context.collect('history and usage', async () => {
      await context.evidence.save('history.bundle', history.exportStream(undefined, {bytes: context.evidence.remainingBytes, values: 100000}), 'application/json')
      await context.evidence.json('usage', await usage.read())
      await context.evidence.json('executions', machine.executions)
      await context.evidence.json('tool-calls', toolCalls)
    })
    await context.evidence.json('model', {descriptor, sdk: '@google/genai@2.27.0', node: process.version, platform: process.platform})
    const bundle = buildComposition([{path: 'voice.md', content: `---
name: voice
description: Read and speak one observed color.
model:
  provider: gemini-live
  id: gemini-3.8-live
  max_output_tokens: 512
  voice: Aoede
tools: [lookup]
---
Call lookup exactly once to read the current color. Wait for its result.
Then speak exactly one short English sentence naming that color. Do not guess the color.
`}], 'voice', [], grants)
    await context.evidence.save('composition.bundle', bundle, 'application/json')
    const root = await machine.prepare(bundle, grants)
    const id = await machine.invoke(root, 'voice', 'Read the current color and say it.',
      {calls: 64, steps: 128, concurrency: 3, deadline: Math.min(context.deadline - 5000, Date.now() + 70000)})
    const abort = () => {void machine.cancel(id)}
    context.signal.addEventListener('abort', abort, {once: true})
    const outcome = await machine.run(id)
    context.signal.removeEventListener('abort', abort)
    await context.evidence.json('result', {id, outcome, toolCalls})
    // Original referenced artifacts remain in full History. A separate closure
    // makes independent byte-level grading possible without re-running inference.
    const records = machine.executions.flatMap(execution => execution.calls)
    for (const call of records.filter(call => call.target?.id === descriptor.connection)) {
      const port = await control.read(call.id)
      await context.evidence.json('session', port)
    }
  },
  graders: [{id: 'native-tool-and-speech', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('result')
    const history = importBundle(await evidence.bytes('history.bundle'))
    const values = [...history.memory.closure(history.root)].map(ref => history.memory.get(ref))
    const audio = values.filter((value: any) => value?.audio?.format?.encoding === 'pcm_s16le') as any[]
    let samples = 0, nonzero = 0
    for (const item of audio) {
      const bytes = Buffer.from(history.memory.get(item.audio.data.$ref) as string, 'base64')
      if (bytes.length !== item.audio.samples * 2 || item.audio.format.sample_rate !== 24000) return {status: 'fail', explanation: 'Retained PCM format or sample count is inconsistent.', evidence: ['history.bundle']}
      samples += bytes.length / 2
      for (let offset = 0; offset < bytes.length; offset += 2) if (bytes.readInt16LE(offset)) nonzero++
    }
    const ok = result.outcome?.status === 'completed' && /violet/i.test(result.outcome.content)
      && result.toolCalls.length === 1 && samples > 2400 && nonzero > 240
    return {status: ok ? 'pass' : 'fail', explanation: 'The native prompt must use one actually admitted tool result and retain nonempty 24 kHz speech plus the matching provider transcript. This does not grade acoustic intelligibility or microphone/WebRTC delivery.',
      evidence: ['result', 'history.bundle', 'tool-calls'], metrics: {samples, nonzeroSamples: nonzero}}
  }}, {id: 'usage-evidence-and-close', version: '2', required: true, async assess(evidence) {
    const usage = await evidence.json<any>('usage'), executions = await evidence.json<any[]>('executions')
    const sessions = executions.flatMap(execution => execution.calls).filter(call => call.target?.id === 'gemini-live-audio')
    const history = importBundle(await evidence.bytes('history.bundle'))
    const observations = [...history.memory.closure(history.root)].flatMap(ref => {
      const value = history.memory.get(ref) as any
      return value?.events?.$ref ? JSON.parse(history.memory.get(value.events.$ref) as string).flatMap((event: any) => event.usageMetadata ? [event.usageMetadata] : []) : []
    })
    // Independently establish the provider's missing modality evidence. An
    // arbitrary adapter normalization failure cannot qualify as a safe success.
    const incomplete = observations.length === 1 && (observations[0].promptTokensDetails?.reduce((sum: number, row: any) => sum + row.tokenCount, 0) !== observations[0].promptTokenCount
      || observations[0].responseTokensDetails?.reduce((sum: number, row: any) => sum + row.tokenCount, 0) !== observations[0].responseTokenCount)
    const accounted = usage.unknown === 0 && !incomplete || usage.unknown === 1 && incomplete && usage.stopped === true && usage.unpriced === 1
    const ok = sessions.length === 1 && sessions[0].outcome?.status === 'completed'
      && sessions[0].outcome.content?.observation?.worker_joined === true && usage.completed === 1 && accounted && usage.pending === 0
    return {status: ok ? 'pass' : 'fail', explanation: incomplete
      ? 'The retained provider totals exceed their modality breakdown. The one turn must remain unpriced and stop further dispatch under the threshold; the worker must be joined. This does not qualify price estimation for this provider response.'
      : 'One admitted provider turn must settle once with complete modality evidence and its one worker must be joined.', evidence: ['usage', 'executions', 'history.bundle']}
  }}],
})
