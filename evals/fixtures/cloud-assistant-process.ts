import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {parse, stringify} from 'yaml'
import {GatewayClient} from '@berry/cloud-client/gateway'
import {CloudGeneration} from '../../adapters/models/cloud.ts'
import {CloudClassification} from '../../adapters/models/cloud-classification.ts'
import {HostComponents} from '../../composition/components.ts'
import {buildAssembly, openAssembly, startAssembly, assemblyConfiguration} from '../../composition/assembly.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {readModelInventory, type ModelProvider} from '../../machine/models/provider.ts'
import {readRequest} from '../../machine/models/request.ts'
import {descriptor, profile, enrollmentId} from '../../tests/fixtures/cloud-model.ts'
import {classificationProfile, classificationDescriptor} from '../../tests/fixtures/cloud-classification.ts'

const [mode, path, workspace, origin, artifact] = process.argv.slice(2)
if (!['start', 'resume'].includes(mode!) || !path || !workspace || !origin || !artifact || !process.send) throw new Error('Missing isolated Assistant witness arguments')
const streamProfile = {...profile, profile: 'berry-cloud-responses-stream-v1' as const, outputTokens: 16384, contextTokens: 200000, revision: 'sha256:' + 'd'.repeat(64)}
const streamDescriptor = {...descriptor, version: streamProfile.revision, connection: 'cloud-stream', interaction: 'stream' as const,
  input_modalities: ['text', 'image'], max_output_tokens: 16384, context_length: 200000,
  settings: {...descriptor.settings, properties: {...descriptor.settings.properties, max_output_tokens: {type: 'integer' as const, minimum: 1, maximum: 16384}}},
  port: {input: false, output: true, limits: {messages: 16384, bytes: 2097152, pending: 1}}}
const client = new GatewayClient(origin, enrollmentId, async () => 'x'.repeat(43))
const resources = [new CloudGeneration(descriptor, {...profile, profile: 'berry-cloud-responses-request-v1'}, client, {identity: 'controlled-cloud-account'}, true),
  new CloudGeneration(streamDescriptor, streamProfile, client, {identity: 'controlled-cloud-account'}, true),
  new CloudClassification(classificationDescriptor, classificationProfile, client, new SystemClock(), {identity: 'controlled-cloud-account'}, true)]
const inventory = readModelInventory({models: resources.map(resource => resource.descriptor), preference: resources.map(resource => resource.descriptor.connection)}, 'cloud')
const provider: ModelProvider = {id: 'cloud', describe: () => inventory, connect: described => resources.find(resource => resource.descriptor.connection === described.connection)}
const declaration = parse(await readFile(new URL('../../assemblies/assistant.yaml', import.meta.url), 'utf8'))
declaration.models = {preference: inventory.preference}
declaration.permissions = [...declaration.permissions.filter((id: string) => !/^(openrouter-|anthropic-|windows-audio\.|alsa-audio\.)/.test(id)), ...inventory.preference]
declaration.packages = declaration.packages.filter((item: {package: string}) => !/^berry\/(openrouter|anthropic|windows-audio|alsa-audio|agent-builder)@/.test(item.package))
declaration.limits = {calls: 32, steps: 96, concurrency: 2, timeout: 90000}
const assemblyFile = join(workspace!, 'assistant.yaml')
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
  void machine.run(id).catch(error => {if (!closing) {process.stderr.write(String(error)); process.exit(1)}})
  const until = Date.now() + 30000
  for (;;) {
    const calls = machine.executions.flatMap(view => view.calls)
    const classifier = calls.find(call => call.target?.id === classificationDescriptor.connection)
    const outputs = (await machine.read(id)).records.filter(record => record.direction === 'output')
    const completed = outputs.some(record => typeof record.content === 'object' && record.content !== null && 'type' in record.content && record.content.type === 'response.completed')
    if (classifier && (mode === 'start' ? !classifier.outcome : completed && classifier.outcome?.status === 'completed')) {
      let worker: unknown = null
      if (mode === 'resume') {
        const target = machine.targets.find(target => target.definition.name === 'task_work')
        assert.ok(target, 'The shipped task worker must be retained in the Assistant preparation')
        const workerId = await machine.start(target.id, {request: {goal: 'Return the controlled finite worker result.', context: [], previous: {}},
          progress: {report: {}, problems: [], evidence: [], carry: {}, blocked: false}, rounds: 0, history: [], review: null},
        machine.inspect(id).permissions, {calls: 8, steps: 24, concurrency: 1, deadline: Date.now() + 20000})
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
} finally {closing = true; await installed.release(machine); await machine.close(); await installed.close(); process.disconnect()}
