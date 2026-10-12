import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {Communication} from '../../composition/communication.ts'
import {models} from '../../composition/models.ts'
import {RealtimeAudioChannel} from '../../composition/realtime-audio.ts'
import {WebRTCAudioComponent} from '../../components/webrtc/component.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import {Services} from '../../machine/services.ts'
import {realtimeAudioBinding} from '../../machine/realtime-audio.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {Agents} from '../../machine/agents.ts'
import {Host} from '../../composition/host.ts'
import {Api} from '../../clients/shared/api.ts'
import {modelCalls} from './model-calls.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import type {Json} from '../../machine/memory/value.ts'

export function audioSources(seconds = 60) {
  assert.ok(Number.isSafeInteger(seconds) && seconds >= 1 && seconds <= 1860)
  return [{path: 'main.md', content: `---
name: audio
description: Controlled conversation with one explicitly connected microphone use.
conversation: true
model: {select: {operation: generation}}
port: {input: true, output: true, limits: {messages: 128, bytes: 1048576, pending: 8}}
tools: [session: {output: true}]
---
Open session when asked. After it ends, describe that result.`}, {path: 'session.md', content: `---
name: session
description: Controlled media use with connected and close commands.
language: javascript
tools:
  - rtc.open_audio: {async: true}
  - machine.call.read
  - machine.call.send
port: {input: true, output: true, limits: {messages: 32, bytes: 65536, pending: 4}}
---
export default async function(_, tools, context) {
  const opened = tools['rtc.open_audio']({seconds: ${seconds}});
  void opened.catch(() => {});
  const receipt = await context.receipt(opened);
  try {
    const page = await tools["machine.call.read"]({call: receipt.callId, wait: 5000, limit: 1});
    context.emit(page.records[0].content);
    const first = await Promise.race([context.receive(), opened.then(() => {throw new Error('Audio ended before client connection');})]);
    if (first.content.type === 'connected') {
      context.emit({type: 'client.connected'});
      const next = await context.receive();
      if (next.content.type !== 'close') throw new Error('Expected close');
    } else if (first.content.type !== 'close') throw new Error('Expected connected or close');
    return {status: 'closed'};
  } finally {
    const final = await tools["machine.call.read"]({call: receipt.callId, limit: 1});
    if (!final.outcome) await tools["machine.call.send"]({call: receipt.callId, content: {type: 'close'}});
    await opened;
  }
}`}]
}

export async function clientAudioFixture(extra: (machine: Awaited<ReturnType<typeof compose>>) => Promise<readonly HostChannel[]> = async () => [], clientOrigin?: string, audio?: {configuration: Json; secrets: SecretResolver; seconds?: number}) {
  const clock = new SystemClock(), runtime = new JavaScript(), store = new MemoryStore()
  const transport = new WebRTCAudioComponent({clock, environment: {}, ...(audio ? {secrets: audio.secrets} : {})}, {id: 'rtc', version: 1,
    selection: {package: WebRTCAudioComponent.package, enabled: true, dependencies: {}, configuration: audio?.configuration ?? {iceServers: [], relay: false, maxSeconds: 60, maxConnections: 2}}})
  transport.start()
  let requests = 0
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'controlled'}, async (_url, init) => {
    requests++
    const interpreted = modelCalls(JSON.parse(String(init!.body)).messages)
    const last = interpreted.messages.filter((m: any) => !(m.role === 'user' && String(m.content).startsWith('Execution budget'))).at(-1)
    const message = interpreted.pending.size ? {role: 'assistant', content: 'The audio invitation is ready.'}
      : last.role === 'tool' ? {role: 'assistant', content: 'Audio has ended.'}
      : {role: 'assistant', content: 'Connect audio when you are ready.', tool_calls: [{id: 'audio-use-' + requests,
        type: 'function', function: {name: 'session', arguments: '{"input":"{}"}'}}]}
    return Response.json({choices: [{message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop'}], usage: {prompt_tokens: 30, completion_tokens: 15}})
  }, ['openrouter-haiku'])
  const grants = ['openrouter-haiku', 'rtc.open_audio', "machine.call.read", "machine.call.send"]
  const machine = await compose(store, machine => [...catalog.bindings, realtimeAudioBinding(transport.resource),
    ...new Communication(machine, clock, grants).bindings], 4, {clock, load: compositionLoader(catalog, grants, runtime)})
  const root = await machine.prepare(packageBundle(buildComposition(audioSources(audio?.seconds), 'audio', [], grants), {name: 'test/audio', version: '1'},
    {audio: {title: 'Audio fixture', description: 'Controlled audio invitation', entry: 'audio'}}), grants)
  await machine.selectInstallation('audio', 0, root)
  const entry = machine.installations.find(item => item.root === root)!.installation.exports[0]!
  const limits = {calls: 80, steps: 256, concurrency: 4, timeout: ((audio?.seconds ?? 60) + 120) * 1000}
  const agents = new Agents(machine, {entry, limits}, clock), executionId = await agents.open(agents.entry!)
  const services = new Services(machine.state!, [transport.resource])
  const channel = new RealtimeAudioChannel(services, [transport.resource], clock, machine)
  const token = randomUUID() + randomUUID()
  const host = new Host(machine, {token, entry, executionId, limits, ...(clientOrigin ? {clientOrigin} : {})}, clock, [channel, ...await extra(machine)])
  const connection = {url: await host.listen(), token}, api = new Api(connection, fetch, 'poll')
  return {machine, store, transport, channel, clock, services, executionId, root, grants, api, connection, get requests() {return requests},
    close: async () => {await host.close(); await services.close(); await transport.close(); await runtime.close()}}
}
