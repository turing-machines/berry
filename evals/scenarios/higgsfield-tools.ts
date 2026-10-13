import assert from 'node:assert/strict'
import {createHash, randomUUID} from 'node:crypto'
import {readFile, writeFile, mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {ProcessDriver} from '../drivers/process.ts'
import {writeJson} from '../evidence.ts'
import {buildComposition} from '../../native/build.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import type {Json} from '../../machine/memory/value.ts'
import {readFile as readManifest} from '../../machine/files.ts'
import {isObject} from '../../utils/object.ts'

// Finite operator-selected provider probes. The files are an evaluation handoff,
// not a product queue. Every operation uses ordinary preparation and Control.
type Probe = {id: string; tool: 'higgsfield.mcp' | 'web.download' | 'computer.exec'; input: Json; expect?: 'refused'}
export default scenario({id: 'higgsfield-tools', version: '5', boundary: 'api', modelMode: 'none',
  description: 'Selected real Higgsfield tools through an isolated machine, with original results, retained media and inert restart.',
  timeoutMs: 3600000, evidenceBytes: 536870912,
  async run(context) {
    const signal = context.signal
    await delay(20000, undefined, {signal})
    // Optional wire evidence for selected probes in this isolated worker only.
    // Never record request headers, credentials, OAuth traffic or request bodies.
    const observed = context.input.observeHTTP ?? []
    assert.ok(Array.isArray(observed) && observed.length <= 8 && observed.every(name => typeof name === 'string'))
    if (observed.length) {
      const send = globalThis.fetch
      let sequence = 0
      const pending: Promise<void>[] = []
      context.collect('http-observations', async () => {await Promise.all(pending)})
      context.defer('restore-fetch-observer', async () => {globalThis.fetch = send})
      globalThis.fetch = async (url, init) => {
        let tool: string | undefined
        if (init?.method === 'POST' && typeof init.body === 'string') {
          try {
            const message = JSON.parse(init.body)
            if (message.method === 'tools/call' && observed.includes(message.params?.name)) tool = message.params.name
          } catch { /* Other protocols and non-JSON bodies are not observed. */ }
        }
        if (!tool) return send(url, init)
        const name = 'http/' + sequence++, started = Date.now()
        let response: Response
        try {response = await send(url, init)}
        catch (error) {
          await context.evidence.json(name, {tool, started, error: error instanceof Error ? error.name : 'unknown'})
          throw error
        }
        const reader = response.clone().body?.getReader()
        const observation = (async () => {
          const chunks: Uint8Array[] = []
          let bytes = 0, complete = false, failure: string | undefined
          try {
            if (reader) for (;;) {
              const next = await reader.read()
              if (next.done) {complete = true; break}
              bytes += next.value.byteLength
              if (bytes > 65536) break
              chunks.push(next.value)
            }
          } catch (error) {failure = error instanceof Error ? error.name : 'unknown'}
          finally {
            if (reader && !complete) void reader.cancel().catch(() => {})
            reader?.releaseLock()
          }
          await context.evidence.json(name, {tool, started, status: response.status, complete,
            ...(failure ? {failure} : {}), body: Buffer.concat(chunks).toString('utf8')})
        })()
        pending.push(observation)
        void observation.catch(() => {}) // The collector retains any observation failure.
        return response
      }
    }
    const assembly = join(context.directory, 'assembly.yaml'), authorization = 'trial-higgsfield-tools'
    const tools: Probe['tool'][] = ['higgsfield.mcp', "web.download", ...(context.input.localUpload === true ? ["computer.exec" as const] : [])]
    await writeFile(assembly, JSON.stringify({entry: null, permissions: tools,
      capabilities: tools, limits: {calls: 12, steps: 32, concurrency: 1, timeout: 300000},
      packages: {'berry/vault': {version: '1'}, 'berry/web': {version: '3'}, ...(context.input.localUpload === true ? {'berry/local-computer': {version: '3'}} : {}),
        'berry/higgsfield': {version: '2', config: {authorization, authentication: 'cli', tools: []}}}}))
    const driver = await MachineDriver.open(context, assembly)
    const components = await driver.api.resource('components', signal) as ComponentSnapshot
    const view = components.activation.views.find(item => item.owner === 'higgsfield' && item.profile === 'oauth-connections-v1')
    assert.ok(view?.available)
    const custody = await driver.api.resource('secrets', signal) as SecretsSnapshot
    const stores = custody.stores.filter(store => store.available && store.writable)
    assert.equal(stores.length, 1)
    const store = stores[0]!, credential = process.env.HIGGSFIELD_CLI_SECRET
    delete process.env.HIGGSFIELD_CLI_SECRET
    assert.ok(credential, 'Supply the CLI export only through the private runner environment')
    await driver.api.resource(view.resource, signal, {action: 'import', connection: 'higgsfield', credential, version: null,
      store: {store: store.id, identity: store.identity, revision: store.revision}})
    const observation = await driver.api.resource(view.resource, signal) as {connections: {status: string}[]}
    assert.equal(observation.connections[0]?.status, 'ready')
    const prepare = async (tool: Probe['tool']) => {
      const source = {path: 'probe.md', content: `---\nname: probe\ndescription: Execute one explicitly selected provider probe.\nlanguage: javascript\ncatalog: true\ntools: [${tool}]\n---\nexport default async function (input, tools, context) { ${tool === 'higgsfield.mcp' ? `const catalog = context.catalog().filter(tool => tool.binding === "higgsfield.mcp"); if (input.arguments === undefined) return catalog; const selected = catalog.find(tool => tool.operation === input.operation); if (!selected) throw new Error('Operation unavailable'); return tools[selected.name](input.arguments)` : `return tools[${JSON.stringify(tool)}](input)`} }`}
      const root = await driver.api.admit(buildComposition([source], 'probe', [], [tool]), signal)
      return (await driver.api.prepare(root, [tool], signal)).root
    }
    let mcp = await prepare('higgsfield.mcp')
    const initialId = await driver.invoke(mcp, 'probe', {}, 'initial-' + randomUUID())
    const catalog = await driver.wait(initialId)
    await writeJson(join(context.directory, 'catalog.json'), catalog)
    assert.equal(catalog.outcome?.status, 'completed')
    const receive = async (file: string) => {
      for (;;) {
        const raw = await readFile(join(context.directory, file), 'utf8').catch(error => {
          if (error.code === 'ENOENT') return undefined
          throw error
        })
        if (raw !== undefined) {assert.ok(Buffer.byteLength(raw) <= 65536); return JSON.parse(raw)}
        await delay(500, undefined, {signal})
      }
    }
    await writeJson(join(context.directory, 'ready.json'), {phase: 'policy', file: 'policy.json'})
    const policy = await receive('policy.json') as {tools: string[]}
    assert.ok(Array.isArray(policy.tools) && policy.tools.length > 0 && policy.tools.length <= 32
      && policy.tools.every(id => typeof id === 'string' && id.length > 0 && id !== '*'))
    await context.evidence.json('policy', policy)
    const selected = components.selections.find(item => item.id === 'higgsfield')!
    await driver.api.resource('components', signal, {id: selected.id, version: selected.version,
      selection: {package: 'higgsfield', revision: '2', enabled: true,
        configuration: {authorization, authentication: 'cli', tools: policy.tools}}})
    await driver.reopen()
    mcp = await prepare('higgsfield.mcp')
    const download = await prepare("web.download")
    const exec = context.input.localUpload === true ? await prepare("computer.exec") : undefined
    await mkdir(join(context.directory, 'probes'))
    const probes: {probe: Probe; root: string; execution: string; outcome: Json; calls: Json; passed: boolean}[] = []
    const files: {reference: string; sha256: string; filename: string; bytes: number; mediaType: string; decoded: boolean}[] = []
    for (let index = 0; index <= 120; index++) {
      assert.ok(index < 120, 'The finite probe allowance is exhausted')
      const name = 'probes/' + String(index).padStart(3, '0')
      await writeJson(join(context.directory, 'ready.json'), {phase: 'probe', file: name + '.request.json'})
      const probe = await receive(name + '.request.json') as Probe | {finish: true}
      if ('finish' in probe && probe.finish === true) break
      assert.ok('id' in probe)
      assert.match(probe.id, /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/)
      assert.ok(!probes.some(item => item.probe.id === probe.id), 'Each original probe intent is unique')
      assert.ok(tools.includes(probe.tool))
      const root = probe.tool === 'higgsfield.mcp' ? mcp : probe.tool === "web.download" ? download : exec!
      const execution = await driver.invoke(root, 'probe', probe.input, probe.id)
      const result = await driver.wait(execution)
      const calls = await driver.api.calls(execution, signal)
      const failedCall = result.calls.some(call => call.outcome !== null && call.outcome?.status !== 'completed')
      const content = result.outcome?.status === 'completed' ? result.outcome.content : null
      let providerError = false
      if (probe.tool === 'higgsfield.mcp' && content && typeof content === 'object' && !Array.isArray(content)) {
        const parts = (content as {parts?: {text?: string}[]}).parts
        if (parts?.[0]?.text) {
          const wire = JSON.parse(parts[0].text)
          providerError = wire.result?.isError === true
        }
      }
      const processSuccess = probe.tool !== "computer.exec" || isObject(content) && content.exitCode === 0
      const success = result.outcome?.status === 'completed' && !failedCall && !providerError && processSuccess
      const passed = probe.expect === 'refused' ? !success : success
      await context.evidence.json(name + '/result', result)
      await writeJson(join(context.directory, name + '.result.json'), {probe, result, passed})
      probes.push({probe, root, execution, outcome: result.outcome as Json, calls: calls as Json, passed})
      if (probe.tool !== "web.download" || !success) continue
      const reference = (content as {file?: {$ref: string}})?.file?.$ref
      assert.ok(reference, 'A successful download must retain an ordinary Content file')
      const manifest = readManifest(await driver.api.value(reference, signal))
      const bytes = Buffer.concat(await Array.fromAsync(driver.api.file(reference, signal)))
      assert.equal(bytes.length, manifest.bytes)
      assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), manifest.sha256)
      assert.ok(manifest.bytes > 1024)
      const path = join(context.directory, 'media-' + index + '-' + manifest.filename)
      await writeFile(path, bytes)
      await context.evidence.save(name + '/media/' + manifest.filename, bytes, manifest.mediaType)
      const metadata: Buffer[] = []
      const decoder = join(context.directory, 'decoder')
      const ffprobe = await ProcessDriver.start(context, 'probe-' + index, join(decoder, 'ffprobe'), ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path], 65536)
      ffprobe.child.stdout.on('data', chunk => metadata.push(chunk))
      assert.equal((await ffprobe.wait(signal)).code, 0)
      const parsed = JSON.parse(Buffer.concat(metadata).toString())
      assert.ok(parsed.streams.length > 0)
      await context.evidence.json(name + '/metadata', parsed)
      const ffmpeg = await ProcessDriver.start(context, 'decode-' + index, join(decoder, 'ffmpeg'), ['-v', 'error', '-xerror', '-threads', '1', '-i', path, '-f', 'null', '-'], 65536)
      assert.equal((await ffmpeg.wait(signal)).code, 0, 'All retained media must independently decode')
      files.push({reference, sha256: manifest.sha256, filename: manifest.filename, bytes: manifest.bytes, mediaType: manifest.mediaType, decoded: true})
    }
    assert.ok(probes.length >= 5, 'Exercise distinct original probes, not just login')
    await driver.reopen()
    for (const item of probes) {
      assert.equal(await driver.invoke(item.root, 'probe', item.probe.input, item.probe.id), item.execution)
      assert.deepEqual((await driver.api.inspect(item.execution, signal)).outcome, item.outcome)
      assert.deepEqual(await driver.api.calls(item.execution, signal), item.calls)
    }
    for (const file of files) {
      const bytes = Buffer.concat(await Array.fromAsync(driver.api.file(file.reference, signal)))
      assert.equal('sha256:' + createHash('sha256').update(bytes).digest('hex'), file.sha256)
    }
    await context.evidence.json('result', {probes: probes.map(({probe, execution, passed}) => ({id: probe.id, tool: probe.tool,
      operation: probe.tool === 'higgsfield.mcp' ? (probe.input as {operation?: string}).operation ?? 'catalog' : probe.tool,
      expectedRefusal: probe.expect === 'refused', execution, passed})), files, restartPreserved: true,
      scope: 'Selected real provider operations and decoded bytes. A passing transport result is not a semantic quality grade, full catalog qualification or a billing invoice.'})
    await delay(20000, undefined, {signal})
  },
  graders: [{id: 'selected-tools', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{probes: {passed: boolean}[]; restartPreserved: boolean}>('result')
    return {status: result.probes.every(probe => probe.passed) && result.restartPreserved ? 'pass' : 'fail',
      explanation: 'Every explicitly selected probe must match its expected result and reopening must retain the original calls. Provider semantic outputs require separate review.', evidence: ['result', 'history.bundle']}
  }}],
})
