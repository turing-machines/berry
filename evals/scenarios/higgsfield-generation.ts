import {modelDefaults} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {createHash, randomUUID} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {ProcessDriver} from '../drivers/process.ts'
import {writeJson} from '../evidence.ts'
import {buildComposition} from '../../native/build.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import {readFile as readManifest} from '../../machine/files.ts'
import type {Json} from '../../machine/memory/value.ts'

// Real provider acceptance needs a fresh, explicit account login. The operator
// sees the original catalog before supplying a finite task and exact Tool policy.
// This handoff belongs to this bounded evaluation, never the product runtime.
export default scenario({id: 'higgsfield-generation', version: '2', boundary: 'api', modelMode: 'live',
  description: 'Real OAuth, provider catalog, agent media generation, retained bytes and inert reopening in an isolated ordinary machine.',
  timeoutMs: 1800000, evidenceBytes: 536870912,
  async run(context) {
    await delay(20000, undefined, {signal: context.signal})
    const grants = [modelDefaults.generation.request, "machine.catalog.read", 'higgsfield.mcp', "web.download"]
    const authentication = context.input.authentication === 'cli' ? 'cli' : 'browser'
    const authorization = authentication === 'cli' ? 'trial-higgsfield-cli' : 'trial-higgsfield'
    const assembly = join(context.directory, 'assembly.yaml')
    await writeFile(assembly, JSON.stringify({entry: null, models: {preference: [grants[0]]}, permissions: grants,
      capabilities: grants.slice(1), limits: {calls: 96, steps: 384, concurrency: 4, timeout: 900000},
      packages: {"berry/vault": {version: "1"}, "berry/openrouter": {version: "2"}, "berry/web": {version: "3"}, "berry/higgsfield": {version: "2", config: {authorization, authentication, tools: []}}}}))
    let predecessor: {machine: string} | undefined
    if (context.input.resume === true) {
      await writeJson(join(context.directory, 'awaiting-resume.json'), {phase: 'closed-isolated-machine', state: 'machine.sqlite'})
      for (;;) {
        const raw = await readFile(join(context.directory, 'resume.json'), 'utf8').catch(error => {
          if (error.code === 'ENOENT') return undefined
          throw error
        })
        if (raw !== undefined) {predecessor = JSON.parse(raw); break}
        await delay(1000, undefined, {signal: context.signal})
      }
    }
    const driver = await MachineDriver.open(context, assembly), signal = context.signal
    if (predecessor) {
      assert.equal((await driver.api.info(signal)).machineId, predecessor.machine)
      await context.evidence.json('predecessor', predecessor)
    }
    const initial = await driver.api.resource('components', signal) as ComponentSnapshot
    const view = initial.activation.views.find(item => item.owner === 'higgsfield' && item.profile === 'oauth-connections-v1')
    assert.ok(view?.available)
    context.collect('authorization', async signal => {await context.evidence.json('authorization/final', await driver.api.resource(view.resource, signal))})
    const custody = await driver.api.resource('secrets', signal) as SecretsSnapshot
    const stores = custody.stores.filter(store => store.available && store.writable)
    assert.equal(stores.length, 1)
    const store = stores[0]!
    if (predecessor) {
      const observation = await driver.api.resource(view.resource, signal) as {connections: {status: string}[]}
      assert.equal(observation.connections[0]?.status, 'ready', 'Only a ready original evaluation grant can continue without another login')
    } else if (authentication === 'cli') {
      const credential = process.env.HIGGSFIELD_CLI_SECRET
      delete process.env.HIGGSFIELD_CLI_SECRET
      assert.ok(credential, 'The operator must explicitly supply the CLI export outside scenario input and evidence')
      const observation = await driver.api.resource(view.resource, signal) as {connections: {import?: {version: string | null}}[]}
      assert.equal(observation.connections[0]?.import?.version, null)
      await driver.api.resource(view.resource, signal, {action: 'import', connection: 'higgsfield', credential, version: null,
        store: {store: store.id, identity: store.identity, revision: store.revision}})
      const metadata = await driver.api.resource('secrets', signal) as SecretsSnapshot
      assert.ok(metadata.entries.some(entry => entry.id === authorization && entry.available))
    } else {
      const authorization = await driver.api.resource(view.resource, signal, {action: 'connect', connection: 'higgsfield',
        redirectUri: driver.api.url + '/resources/' + view.resource + '/callback',
        store: {store: store.id, identity: store.identity, revision: store.revision}}) as {url: string}
      await writeJson(join(context.directory, 'authorization.json'), {url: authorization.url, machine: driver.api.url, at: new Date().toISOString()})
    }
    for (;;) {
      const observation = await driver.api.resource(view.resource, signal) as {connections: {status: string}[]}
      if (observation.connections[0]?.status === 'ready') break
      assert.ok(!['reconnect', 'failed'].includes(observation.connections[0]?.status ?? ''), 'Original OAuth exchange did not complete; do not repeat it: ' + JSON.stringify(observation))
      await delay(1000, undefined, {signal})
    }
    await context.evidence.json('authorization', await driver.api.resource(view.resource, signal))
    const inspectSource = {path: 'catalog.md', content: '---\nname: catalog\ndescription: Read the selected provider catalog.\nlanguage: javascript\ncatalog: true\ntools: [higgsfield.mcp]\n---\nexport default function (input, tools, context) { return context.catalog().filter(tool => tool.binding === "higgsfield.mcp") }'}
    const catalogRoot = await driver.api.admit(buildComposition([inspectSource], 'catalog', [], ['higgsfield.mcp']), signal)
    const catalogPreparation = await driver.api.prepare(catalogRoot, ['higgsfield.mcp'], signal)
    const catalogId = await driver.invoke(catalogPreparation.root, 'catalog', null, 'catalog-' + randomUUID())
    const catalog = await driver.wait(catalogId)
    await context.evidence.json('catalog', catalog)
    await writeJson(join(context.directory, 'catalog.json'), catalog.outcome)
    assert.equal(catalog.outcome?.status, 'completed', JSON.stringify(catalog.outcome))
    await writeJson(join(context.directory, 'ready.json'), {phase: 'task', catalog: 'catalog.json', task: 'task.json'})
    let task: {id: string; tools: string[]; request: string; mediaType: string}
    for (;;) {
      const raw = await readFile(join(context.directory, 'task.json'), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return undefined
        throw error
      })
      if (raw !== undefined) {task = JSON.parse(raw); break}
      await delay(1000, undefined, {signal})
    }
    assert.ok(Array.isArray(task.tools) && task.tools.length > 0 && task.tools.length <= 32 && task.tools.every(id => typeof id === 'string' && id !== '*'))
    assert.match(task.id, /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/)
    assert.ok(typeof task.request === 'string' && task.request.length > 0 && task.request.length <= 16384)
    assert.ok(['image/png', 'image/jpeg', 'image/webp', 'video/mp4'].includes(task.mediaType))
    await context.evidence.json('task', task)
    const decoders = Object.fromEntries(await Promise.all(['ffmpeg', 'ffprobe'].map(async name => {
      const path = join(context.directory, 'decoder', name)
      const bytes = await readFile(path)
      return [name, {path, sha256: createHash('sha256').update(bytes).digest('hex')}]
    }))) as Record<'ffmpeg' | 'ffprobe', {path: string; sha256: string}>
    await context.evidence.json('decoders', decoders)
    const components = await driver.api.resource('components', signal) as ComponentSnapshot
    const selected = components.selections.find(item => item.id === 'higgsfield')!
    await driver.api.resource('components', signal, {id: selected.id, version: selected.version,
      selection: {package: 'higgsfield', revision: '2', enabled: true, configuration: {authorization, authentication, tools: task.tools}}})
    await driver.reopen()
    const source = {path: 'generate.md', content: "---\nname: generate\ndescription: Fulfil the original finite media request using permitted machine resources.\nmodel:\n  select:\n    operation: generation\n  max_output_tokens: 2048\ntools: [machine.catalog.read]\n---\nUse the original provider catalog and exact input schemas. Complete only the requested media operation and retain its result. An error or uncertain acceptance never authorizes replacement generation.\n\n{{machine_environment}}"}
    const environment = {path: 'machine_environment.md', content: await readFile('bundles/environment/machine_environment.md', 'utf8')}
    const root = await driver.api.admit(buildComposition([source, environment], 'generate', [], ["machine.catalog.read"]), signal)
    const prepared = await driver.api.prepare(root, grants, signal)
    const execution = await driver.invoke(prepared.root, 'generate', task.request, task.id)
    await writeJson(join(context.directory, 'generating.json'), {execution, task: task.id, at: new Date().toISOString()})
    const result = await driver.wait(execution)
    await context.evidence.json('generation', result)
    const files: {reference: string; bytes: number; sha256: string; filename: string; mediaType: string}[] = []
    for (const call of result.calls) if (call.target?.id === "web.download" && call.outcome?.status === 'completed') {
      const output = call.outcome.content as {file?: {$ref: string}}
      if (!output.file) continue
      const manifest = readManifest(await driver.api.value(output.file.$ref, signal))
      const bytes = Buffer.concat(await Array.fromAsync(driver.api.file(output.file.$ref, signal)))
      assert.equal(bytes.length, manifest.bytes)
      assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), manifest.sha256)
      await context.evidence.save('media/' + files.length + '/' + manifest.filename, bytes, manifest.mediaType)
      const path = join(context.directory, 'result-' + files.length + '-' + manifest.filename)
      await writeFile(path, bytes)
      const probe = await ProcessDriver.start(context, 'probe-' + files.length, decoders.ffprobe.path, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path], 65536)
      const probeBytes: Buffer[] = []
      probe.child.stdout.on('data', chunk => probeBytes.push(chunk))
      assert.equal((await probe.wait(signal)).code, 0, 'The retained file must be readable by an independent media decoder')
      const metadata = JSON.parse(Buffer.concat(probeBytes).toString()) as {streams: {codec_type: string; width?: number; height?: number}[]; format: {duration?: string}}
      assert.ok(metadata.streams.some(stream => stream.codec_type === 'video' && (stream.width ?? 0) >= 256 && (stream.height ?? 0) >= 256))
      if (manifest.mediaType === 'video/mp4') assert.ok(Number(metadata.format.duration) >= 1)
      const decode = await ProcessDriver.start(context, 'decode-' + files.length, decoders.ffmpeg.path, ['-v', 'error', '-xerror', '-i', path, '-f', 'null', '-'], 65536)
      assert.equal((await decode.wait(signal)).code, 0, 'Every retained frame must decode without an error')
      await context.evidence.json('media/' + files.length + '/probe', metadata)
      files.push({reference: output.file.$ref, bytes: manifest.bytes, sha256: manifest.sha256, filename: manifest.filename, mediaType: manifest.mediaType})
    }
    assert.equal(result.outcome?.status, 'completed', JSON.stringify(result.outcome))
    assert.ok(files.some(file => file.mediaType === task.mediaType && file.bytes > 1024), 'The actual requested media must be retained, independently of the model answer')
    const calls = await driver.api.calls(execution, signal)
    await driver.reopen()
    assert.equal(await driver.invoke(prepared.root, 'generate', task.request, task.id), execution)
    assert.deepEqual((await driver.api.inspect(execution, signal)).outcome, result.outcome)
    assert.deepEqual(await driver.api.calls(execution, signal), calls)
    for (const file of files) {
      const bytes = Buffer.concat(await Array.fromAsync(driver.api.file(file.reference, signal)))
      assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), file.sha256)
    }
    await context.evidence.json('result', {execution, files, expectedMediaType: task.mediaType, retainedAfterRestart: true, sameCallsAfterRestart: true,
      scope: 'Real provider output and source/API behavior. Packaged desktop, perceived media quality and provider invoice reconciliation are separate checks.'} as Json)
    await delay(20000, undefined, {signal})
  },
  graders: [{id: 'real-retained-media', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{files: {bytes: number; mediaType: string}[]; expectedMediaType: string; retainedAfterRestart: boolean; sameCallsAfterRestart: boolean}>('result')
    return {status: result.files.some(file => file.mediaType === result.expectedMediaType && file.bytes > 1024) && result.retainedAfterRestart && result.sameCallsAfterRestart ? 'pass' : 'fail',
      explanation: 'Real media bytes must survive reopening without another recorded provider operation. Semantic quality and desktop presentation are not established by this API witness.',
      evidence: ['catalog', 'task', 'generation', 'result', 'history.bundle']}
  }}],
})
