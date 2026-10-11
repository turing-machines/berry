import {modelConnection} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {parse, stringify} from 'yaml'
import {GatewayClient, type GenerationProfile, type ClassificationProfile} from '@berry/cloud-client/gateway'
import {CloudGeneration} from '../../adapters/models/cloud.ts'
import {CloudClassification} from '../../adapters/models/cloud-classification.ts'
import {HostComponents} from '../../composition/components.ts'
import {buildAssembly, openAssembly, startAssembly, assemblyConfiguration} from '../../composition/assembly.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {readModelInventory, type ModelProvider} from '../../machine/models/provider.ts'
import {readRequest} from '../../machine/models/request.ts'
import {descriptor, profile, enrollmentId} from '../../tests/fixtures/cloud-model.ts'
import {classificationProfile, classificationDescriptor} from '../../tests/fixtures/cloud-classification.ts'

const [mode, path, workspace, origin, artifact, configuration] = process.argv.slice(2)
if (!['start', 'resume', 'live'].includes(mode!) || !path || !workspace || !origin || !artifact || !process.send) throw new Error('Missing isolated Assistant witness arguments')
const live = mode === 'live' ? JSON.parse(await readFile(configuration!, 'utf8')) as {enrollmentId: string; models: (GenerationProfile | ClassificationProfile)[]} : null
const streamProfile = live?.models.find(p => p.profile === 'berry-cloud-chat-stream-v1') as GenerationProfile | undefined
  ?? {...profile, profile: 'berry-cloud-responses-stream-v1' as const, outputTokens: 16384, contextTokens: 200000, revision: 'sha256:' + 'd'.repeat(64)}
const requestProfile = live?.models.find(p => p.profile === 'berry-cloud-chat-request-v1') as GenerationProfile | undefined
  ?? {...profile, profile: 'berry-cloud-responses-request-v1' as const}
const decisions = live?.models.find(p => p.profile === 'berry-cloud-classification-v1') as ClassificationProfile | undefined ?? classificationProfile
const requestDescriptor = {...descriptor, id: requestProfile.model, version: requestProfile.revision, context_length: requestProfile.contextTokens,
  max_output_tokens: requestProfile.outputTokens, settings: {...descriptor.settings, properties: {...descriptor.settings.properties,
    max_output_tokens: {type: 'integer' as const, minimum: 1, maximum: requestProfile.outputTokens}}}}
const decisionDescriptor = {...classificationDescriptor, id: decisions.model, version: decisions.revision,
  context_length: decisions.contextTokens, max_input_tokens: decisions.inputTokens}
const streamDescriptor = {...descriptor, id: streamProfile.model, version: streamProfile.revision, connection: 'cloud-stream', interaction: 'stream' as const,
  input_modalities: ['text', 'image'], max_output_tokens: streamProfile.outputTokens, context_length: streamProfile.contextTokens,
  settings: {...descriptor.settings, properties: {...descriptor.settings.properties, max_output_tokens: {type: 'integer' as const, minimum: 1, maximum: 16384}}},
  port: {input: false, output: true, limits: {messages: 16384, bytes: 2097152, pending: 1}}}
const client = new GatewayClient(origin, live?.enrollmentId ?? enrollmentId, async () => live ? process.env.BERRY_CLOUD_ENROLLMENT_KEY! : 'x'.repeat(43))
const resources = [new CloudGeneration(requestDescriptor, requestProfile, client, {identity: live?.enrollmentId ?? 'controlled-cloud-account'}, true),
  new CloudGeneration(streamDescriptor, streamProfile, client, {identity: live?.enrollmentId ?? 'controlled-cloud-account'}, true),
  new CloudClassification(decisionDescriptor, decisions, client, new SystemClock(), {identity: live?.enrollmentId ?? 'controlled-cloud-account'}, true)]
const inventory = readModelInventory({models: resources.map(resource => resource.descriptor), preference: resources.map(resource => resource.descriptor.connection)}, 'cloud')
const provider: ModelProvider = {id: 'cloud', describe: () => inventory, connect: described => resources.find(resource => resource.descriptor.connection === described.connection)}
const declaration = parse(await readFile(new URL('../../assemblies/assistant/machine.yaml', import.meta.url), 'utf8'))
declaration.models = {preference: inventory.preference}
declaration.permissions = [...declaration.permissions.map((id: string) => modelConnection(id)).filter((id: string) => !/^(openrouter-|anthropic-|windows-audio\.|alsa-audio\.)/.test(id)), ...inventory.preference]
declaration.packages = Object.fromEntries(Object.entries(declaration.packages).filter(([name]) => !/^berry\/(openrouter|anthropic|windows-audio|alsa-audio|agent-builder)$/.test(name)))
declaration.limits = {calls: 32, steps: 96, concurrency: 2, timeout: live ? 180000 : 90000}
const assemblyFile = join(workspace!, 'machine.yaml')
await writeFile(assemblyFile, stringify(declaration))
const bytes = await buildAssembly(assemblyFile), installed = await new HostComponents({workspace: workspace!, state: path!, environment: {PATH: process.env.PATH ?? '/usr/bin:/bin'}},
  undefined, assemblyConfiguration(bytes)).open()
const supplied = {managed: true as const, bind: installed.bind.bind(installed), activeProviders: () => [provider],
  permissions: installed.permissions.bind(installed), unavailable: installed.unavailable.bind(installed),
  environment: installed.environment.bind(installed), release: installed.release.bind(installed)}
const {machine, assembly} = await openAssembly(path!, bytes, supplied, {}, async () => {throw new Error('Direct supplier IO is forbidden')}, installed.code, undefined, installed.files)
let closing = false
try {
  assert.ok(assembly.entry, 'The full shipped Assistant must prepare with the three Cloud model operations')
  const id = (await startAssembly(machine, assembly, Date.now()))!
  assert.ok(id)
  if (mode === 'start') await machine.send(id, {id: 'user-classification-witness', content: 'Route this ordinary question, then confirm that the original Cloud decision was retained.'})
  if (live) await machine.send(id, {id: 'user-live-cloud-witness', content: 'Use route_request exactly once to classify this ordinary question, then answer it yourself: what is 17 multiplied by 23? Do not delegate the arithmetic, browse, send mail or execute commands.'})
  void machine.run(id).catch(error => {if (!closing) {process.stderr.write(String(error)); process.exit(1)}})
  const until = Date.now() + (live ? 180000 : 30000)
  for (;;) {
    const calls = machine.executions.flatMap(view => view.calls)
    const classifier = calls.find(call => call.target?.id === classificationDescriptor.connection)
    const outputs = (await machine.read(id)).records.filter(record => record.direction === 'output')
    const completed = outputs.some(record => typeof record.content === 'object' && record.content !== null && 'type' in record.content && record.content.type === 'response.completed')
    if (classifier && (mode === 'start' ? !classifier.outcome : completed && classifier.outcome?.status === 'completed')) {
      let worker: unknown = null
      if (mode !== 'start') {
        const target = machine.targets.find(target => target.definition.name === 'task_work')
        assert.ok(target, 'The shipped task worker must be retained in the Assistant preparation')
        const workerId = await machine.start(target.id, {request: {goal: live ? 'Return the result of 17 multiplied by 23 in the deliverable field. This is a finite arithmetic task; no tools or external actions are needed.' : 'Return the controlled finite worker result.', context: [], previous: {}},
          progress: {report: {}, problems: [], evidence: [], carry: {}, blocked: false}, rounds: 0, history: [], review: null},
        machine.inspect(id).permissions, {calls: 8, steps: 24, concurrency: 1, deadline: Date.now() + (live ? 90000 : 20000)})
        const outcome = await machine.run(workerId)
        worker = {id: workerId, outcome, view: machine.inspect(workerId)}
      }
      const prepared = await readRequest(await machine.value(classifier.args!), {get: ref => machine.value(ref)})
      await writeFile(artifact!, await machine.export())
      process.send({id, machineId: machine.id, classifier, prepared, outputs, calls, worker, unresolved: machine.unresolvedCalls.length,
        installations: machine.installations.map(item => ({root: item.root, available: item.available, package: item.package})), models: inventory.models})
      if (mode === 'start') await new Promise(() => {})
      break
    }
    if (Date.now() > until || machine.inspect(id).outcome) throw new Error('Assistant did not reach the expected classification boundary: ' + JSON.stringify({root: machine.inspect(id), calls}))
    await delay(10)
  }
} finally {closing = true; await writeFile(artifact!, await machine.export()); await installed.release(machine); await machine.close(); await installed.close(); process.disconnect()}
