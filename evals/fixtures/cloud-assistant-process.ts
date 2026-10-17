import {modelDefaults} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {readFile, writeFile, mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {parse, stringify} from 'yaml'
import {GatewayClient, type GenerationProfile, type ClassificationProfile, type ModelProfile} from '@berry/cloud-client/gateway'
import {HostComponents} from '../../composition/components.ts'
import {buildAssembly, openAssembly, startAssembly, assemblyConfiguration} from '../../composition/assembly.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {readRequest} from '../../machine/models/request.ts'
import {address} from '../../machine/memory/value.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {profile, enrollmentId} from '../../tests/fixtures/cloud-model.ts'
import {classificationProfile} from '../../tests/fixtures/cloud-classification.ts'

const [mode, path, workspace, origin, artifact, configuration] = process.argv.slice(2)
if (!['start', 'resume', 'live'].includes(mode!) || !path || !workspace || !origin || !artifact || !process.send) throw new Error('Missing isolated Assistant witness arguments')
const live = mode === 'live' ? JSON.parse(await readFile(configuration!, 'utf8')) as {enrollmentId: string; models: (GenerationProfile | ClassificationProfile)[]} : null
// Cloud opens the Assistant's authored models; the shipped OpenRouter component
// reaches them through the account, exactly as on a signed-in machine.
const controlled: ModelProfile[] = [
  {...profile, profile: 'berry-cloud-chat-stream-v1', model: 'x-ai/grok-4.7', outputTokens: 16384, contextTokens: 200000, revision: 'sha256:' + 'd'.repeat(64)},
  {...profile, profile: 'berry-cloud-chat-request-v1', model: 'x-ai/grok-4.7', outputTokens: 16384, contextTokens: 200000}, classificationProfile]
const credential = async () => live ? process.env.BERRY_CLOUD_ENROLLMENT_KEY! : 'x'.repeat(43), enrollment = live?.enrollmentId ?? enrollmentId
const provider = new OpenRouterComponent({clock: new SystemClock(), environment: {}, accountModels: () => ({
  source: origin + '/api/services/models/v1/models', observedAt: new Date().toISOString(), profiles: live?.models ?? controlled,
  gateway: send => new GatewayClient(origin, enrollment, credential, send),
  access: profile => ({identity: address({account: enrollment, profile: profile.revision})}),
  live: {origin, enrollmentId: enrollment, credential}})})
await provider.start()
const inventory = provider.describe(), funded = inventory.models.filter(model => model.funding === 'account-quota')
const declaration = parse(await readFile(new URL('../../assemblies/assistant/machine.yaml', import.meta.url), 'utf8'))
declaration.permissions = declaration.permissions.filter((id: string) => !/^(anthropic-|windows-audio\.|alsa-audio\.)/.test(id))
declaration.packages = Object.fromEntries(Object.entries(declaration.packages).filter(([name]) => !/^berry\/(openrouter|anthropic|gemini-live|windows-audio|alsa-audio|agent-builder)$/.test(name)))
declaration.limits = {calls: 32, steps: 96, concurrency: 2, timeout: live ? 180000 : 90000}
// Routing classifies only real available recipients. A controlled public agent
// supplies a candidate without importing another agent's provider requirements.
const recipient = join(workspace, 'recipient')
await mkdir(recipient, {recursive: true})
await writeFile(join(recipient, 'package.yaml'), stringify({kind: 'agent', name: 'fixture/recipient', version: '1',
  title: 'Controlled recipient', description: 'Perform a controlled routing task.', entry: 'recipient'}))
await writeFile(join(recipient, 'recipient.md'), '---\nname: recipient\ndescription: Controlled routing candidate; no external effects.\nlanguage: javascript\n---\nexport default input => input\n')
declaration.packages['fixture/recipient'] = {version: '1', source: join(recipient, 'package.yaml')}

const assemblyFile = join(workspace!, 'machine.yaml')
await writeFile(assemblyFile, stringify(declaration))
const bytes = await buildAssembly(assemblyFile), installed = await new HostComponents({workspace: workspace!, state: path!, environment: {PATH: process.env.PATH ?? '/usr/bin:/bin'}},
  undefined, assemblyConfiguration(bytes)).open()
const supplied = {managed: true as const, bind: installed.bind.bind(installed), activeProviders: () => [provider],
  permissions: installed.permissions.bind(installed), unavailable: installed.unavailable.bind(installed),
  environment: installed.environment.bind(installed), release: installed.release.bind(installed)}
// Only the controlled Cloud receives model traffic; direct supplier IO is forbidden.
const send: typeof fetch = async (input, init) => {
  if (new URL(input instanceof Request ? input.url : String(input)).origin !== origin) throw new Error('Direct supplier IO is forbidden')
  return fetch(input, init)
}
const {machine, assembly} = await openAssembly(path!, bytes, supplied, {}, send, installed.code, undefined, installed.files)
let closing = false
try {
  assert.ok(assembly.entry, 'The full shipped Assistant must prepare with its three model roles reached through Cloud')
  const id = (await startAssembly(machine, assembly, Date.now()))!
  assert.ok(id)
  if (mode === 'start') await machine.send(id, {id: 'user-classification-witness', content: 'Route this ordinary question, then confirm that the original Cloud decision was retained.'})
  if (live) await machine.send(id, {id: 'user-live-cloud-witness', content: 'Use route_request exactly once to classify this ordinary question, then answer it yourself: what is 17 multiplied by 23? Do not delegate the arithmetic, browse, send mail or execute commands.'})
  void machine.run(id).catch(error => {if (!closing) {process.stderr.write(String(error)); process.exit(1)}})
  const until = Date.now() + (live ? 180000 : 30000)
  for (;;) {
    const calls = machine.executions.flatMap(view => view.calls)
    const classifier = calls.find(call => call.target?.id === modelDefaults.classification)
    const outputs = (await machine.read(id)).records.filter(record => record.direction === 'output')
    const completed = outputs.some(record => typeof record.content === 'object' && record.content !== null && 'type' in record.content && record.content.type === 'response.completed')
    if (classifier && (mode === 'start' ? !classifier.outcome : completed && classifier.outcome?.status === 'completed')) {
      const prepared = await readRequest(await machine.value(classifier.args!), {get: ref => machine.value(ref)})
      await writeFile(artifact!, await machine.export())
      // Outcomes are retained by reference; the report carries each Tool result's content.
      const reported = await Promise.all(calls.map(async call => {
        if (!call.outcome?.value || typeof call.outcome.value !== 'object' || !('$ref' in call.outcome.value)) return call
        const value = await machine.value(call.outcome.value.$ref as string)
        return {...call, outcome: {...call.outcome, content: value && typeof value === 'object' && 'content' in value ? value.content : value}}
      }))
      process.send({id, machineId: machine.id, classifier, prepared, outputs, calls: reported, unresolved: machine.unresolvedCalls.length,
        installations: machine.installations.map(item => ({root: item.root, available: item.available, package: item.package})), models: funded})
      if (mode === 'start') await new Promise(() => {})
      break
    }
    if (Date.now() > until || machine.inspect(id).outcome) throw new Error('Assistant did not reach the expected classification boundary: ' + JSON.stringify({root: machine.inspect(id), calls}))
    await delay(10)
  }
} finally {closing = true; await writeFile(artifact!, await machine.export()); await installed.release(machine); await machine.close(); await installed.close(); process.disconnect()}
