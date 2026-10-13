import assert from 'node:assert/strict'
import {createHash, randomBytes} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
import {dirname, isAbsolute, join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {parse, stringify} from 'yaml'
import {scenario} from '../scenario.ts'
import {HostComponents} from '../../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../../composition/assembly.ts'
import {buildManifest, localBuildInput} from '../../composition/build.ts'
import {Host} from '../../composition/host.ts'
import {HarnessDiscovery} from '../../composition/harnesses.ts'
import {distribution} from '../../composition/distribution.ts'
import {FFmpegComponent} from '../../components/ffmpeg/component.ts'
import {LocalExecutableSource} from '../../adapters/discovery/locations.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Agents} from '../../machine/agents.ts'
import {ComponentManager} from '../../machine/components.ts'
import {MachinePermissions} from '../../machine/permissions.ts'
import {readHarnesses, readHarnessReview} from '../../server/harnesses.ts'
import {buildComposition} from '../../native/build.ts'
import {videoStudioConnections} from '../../scripts/video-studio-package.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import type {Json} from '../../machine/memory/value.ts'
import {fileBytes, readFile as readRetainedFile} from '../../machine/files.ts'
import {missingAttachmentTokens, routingAttachmentCases, type AttachmentExpectation} from '../fixtures/routing-attachments.ts'
import {assertRoutingOwnership, assertSemanticDelivery} from '../fixtures/semantic-delivery.ts'

type Case = {id: string; category: string; request: Json; mode: 'start' | 'continue' | 'self'; agent?: string; agents?: string[]; thread?: string; restart?: boolean; attachment?: AttachmentExpectation; requiredContext?: string[]}

const ffmpegPackage = distribution.selector(FFmpegComponent.package.id, FFmpegComponent.package.revision)
assert.ok(ffmpegPackage, 'The installed FFmpeg implementation must be published in the distribution')

// Real, unchanged public agents. No recipient fixtures and no fake model replies.
// Each native account is explicitly admitted by the existing evaluation runner.
export default scenario({id: 'routing-journeys', version: '12', boundary: 'api', modelMode: 'live',
  resources: ['native-harness'], timeoutMs: 1500000, evidenceBytes: 268435456,
  description: 'Actual Assistant routes requests to Agent Builder, Video Studio and observed native harnesses. Optional attachment cases independently check unchanged delivery, actual image/file reading and continuation after restart.',
  async run(context) {
    const harnesses = (context.input.harnesses ?? [context.input]) as {profile: string; executable: string; nativeHome: string}[]
    const {profile, executable} = harnesses[0]!, {ffmpeg, ffprobe} = context.input
    for (const item of harnesses) {
      assert.ok(['codex', 'claude'].includes(item.profile))
      for (const path of [item.executable, item.nativeHome, ffmpeg, ffprobe]) assert.ok(typeof path === 'string' && isAbsolute(path))
    }
    assert.ok(process.env.OPENROUTER_API_KEY && process.env.GEMINI_API_KEY, 'Use explicitly configured provider credentials')
    const title = profile === 'codex' ? 'Codex' : 'Claude Code'
    const state = join(context.directory, 'machine.sqlite'), declaration = join(context.directory, 'assembly.yaml')
    const config = parse(await readFile('assemblies/assistant/machine.yaml', 'utf8'))
    config.entry = null; delete config.startup
    config.packages = Object.fromEntries(Object.entries(config.packages).filter(([name]) => !['berry/assistant', 'berry/agent-builder', 'berry/cloud-call'].includes(name)))
    config.packages.push({package: ffmpegPackage, dependencies: {computer: 'computer'}, config: {ffmpeg, ffprobe}})
    const extra = ["files.read", "files.read", ...Object.values(videoStudioConnections)]
    config.capabilities = [...new Set([...config.capabilities, ...extra])]
    config.permissions = [...new Set([...config.permissions, ...extra])]
    config.limits = {calls: 1536, steps: 6144, concurrency: 6, timeout: 1500000}
    if (context.input.connection) config.models.preference = [String(context.input.connection), ...config.models.preference.filter((id: string) => id !== context.input.connection)]
    await writeFile(declaration, stringify(config))
    const bytes = await buildAssembly(declaration), configuration = assemblyConfiguration(bytes), clock = new SystemClock()
    let requests = 0, server: Host | undefined
    const exchanges: Json[] = [], results: Json[] = []
    const send: typeof fetch = async (url, init) => {
      assert.ok(++requests <= 180, 'Finite routing-journey provider allowance exhausted')
      const request = JSON.parse(String(init?.body))
      const response = await fetch(url, init)
      exchanges.push({at: new Date().toISOString(), status: response.status, model: request.model ?? null,
        temperature: request.temperature ?? null, maxOutputTokens: request.max_tokens ?? request.max_output_tokens ?? null,
        effort: request.reasoning_effort ?? request.reasoning?.effort ?? null})
      return response
    }
    const open = async () => {
      const host = await new HostComponents({workspace: context.workspace, state, environment: {PATH: dirname(String(executable)) + ':' + (process.env.PATH ?? '')}, credentialEnvironment: {}}, undefined, configuration, undefined, undefined, undefined, context.log).open()
      const loaded = await openAssembly(state, bytes, host, {openrouter: process.env.OPENROUTER_API_KEY!}, send, host.code, undefined, host.files, context.executionProfile?.budgetUSD ?? '5', context.log)
      return {host, ...loaded}
    }
    let owner = await open()
    const readPort = async (id: string, after: number) => {
      const end = owner.machine.inspect(id).ports[id]!.records.length
      let page = await owner.machine.read(id, after, 128)
      const records = [...page.records]
      while (page.cursor < end) {
        page = await owner.machine.read(id, page.cursor, Math.min(128, end - page.cursor))
        records.push(...page.records)
      }
      return records
    }
    const close = async () => {await server?.close(); server = undefined; await owner.host.close(); await owner.machine.close()}
    context.defer('machine', close)
    context.collect('retained-evidence', async () => {
      await context.evidence.json('results', {profiles: harnesses.map(item => item.profile), results, requests, exchanges})
      await context.evidence.json('usage', await owner.assembly.usage.read())
      await context.evidence.save('history.bundle', await owner.machine.export(), 'application/json')
    })
    const channel = (name: string) => owner.host.channels(owner.machine).find(item => item.name === name)!
    const custody = await channel('secrets').read(context.signal) as SecretsSnapshot, vault = custody.stores.find(item => item.id === 'vault')!
    await channel('secrets').send!({action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
      name: 'routing-media', value: process.env.GEMINI_API_KEY!, uses: ['model:gemini-media'], hint: 'Isolated Video Studio routing trial'}, context.signal)
    await channel('components').send!({id: 'gemini-media', version: 0, selection: {package: 'gemini-media', revision: '2', enabled: true,
      configuration: {secret: 'routing-media'}}}, context.signal)
    const nativeAgents = new Map<string, string>()
    for (const native of harnesses) {
    const discovery = new HarnessDiscovery(owner.machine, new ComponentManager(owner.machine.state!, distribution.types.map(type => type.package)),
      new MachinePermissions(owner.machine.state!), clock, context.workspace, {}, async () => ({sources: [new LocalExecutableSource(context.workspace,
        {PATH: dirname(native.executable) + ':' + (process.env.PATH ?? '')}, native.nativeHome)], unavailable: []}),
      (ids, signal) => owner.host.activate(owner.machine, ids, signal))
    const found = readHarnesses(await discovery.send({action: 'refresh'}, context.signal))
    await context.evidence.json('discovery/' + native.profile, found)
    const candidate = found.candidates.find(item => item.path === native.executable && item.title === (native.profile === 'codex' ? 'Codex' : 'Claude Code'))
    assert.ok(candidate, 'Exact authorized native executable must be observed')
    const review = readHarnessReview(await discovery.send({action: 'review', candidate: candidate.id}, context.signal))
    const receipt = await discovery.send({action: 'add', candidate: candidate.id, review: review.review}, context.signal) as {agent: string}
    nativeAgents.set(native.profile, receipt.agent)
    await context.evidence.json('native-receipts/' + native.profile, receipt)
    await context.evidence.json('native-review/' + native.profile, review)
    await discovery.close(); await close(); owner = await open()
    }
    const grants = (await new MachinePermissions(owner.machine.state!).read()).permissions
    const active = new Set(owner.machine.targets.map(target => target.id))
    const preparationGrants = grants.filter(id => active.has(id))
    for (const name of ['agent-builder', 'video-studio', 'assistant']) {
      const root = await owner.machine.prepare(await buildManifest(resolve('bundles/' + name + '/package.yaml'), localBuildInput, grants), preparationGrants,
        name === 'video-studio' ? videoStudioConnections : undefined)
      await owner.machine.selectInstallation(name, 0, root)
    }
    let agents = new Agents(owner.machine, {limits: owner.assembly.limits}, clock)
    const declarations = agents.list()
    await context.evidence.json('declarations', declarations)
    const subjects = new Map(declarations.map(item => [item.name, item]))
    for (const [profile, id] of nativeAgents) subjects.set(profile, declarations.find(item => item.id === id)!)
    subjects.set('native', subjects.get(profile)!)
    for (const name of ['assistant', 'agent-builder', 'video-studio', ...harnesses.map(item => item.profile)])
      assert.equal(subjects.get(name)?.available, true, 'Requested evaluation recipient must be available before inference: ' + name)
    const observe = await owner.machine.prepare(buildComposition([{path: 'observe.md', content: "---\nname: observe\ndescription: Read actual machine declarations and retained work.\nlanguage: javascript\ntools: [machine.catalog.read, machine.execution.list]\n---\nexport default async (_, tools) => ({machine:await tools[\"machine.catalog.read\"]({select:[\"$.machine.summary\",\"$.machine.agents\",\"$.machine.work\"]}),communication:await tools[\"machine.execution.list\"]({limit:32})})"}], 'observe', [], grants), grants)
    const launch = async () => {
      server = new Host(owner.machine, {token: randomBytes(32).toString('hex'), limits: owner.assembly.limits}, clock, owner.host.channels(owner.machine), undefined, undefined, context.log)
      await server.listen()
    }
    await launch()
    const assistant = await agents.open(subjects.get('assistant')!.id), threads = new Map<string, string>()
    const observeWork = async (label: string) => {
      const entry = owner.machine.installations.find(item => item.root === observe)!.installation.exports[0]!
      const supplied = new Set(owner.machine.targets.map(target => target.id))
      const id = await owner.machine.start(entry.target, null, grants.filter(id => supplied.has(id)), {calls: 8, steps: 24, concurrency: 1, deadline: Date.now() + 30000})
      const outcome = await owner.machine.run(id, context.signal)
      assert.equal(outcome.status, 'completed')
      const data = outcome.content as any
      assert.ok(Buffer.byteLength(JSON.stringify(data.machine.values['$.machine.summary'])) <= 4096)
      for (const execution of threads.values()) {
        const row = data.machine.values['$.machine.work'].items.find((item: any) => item.executionId === execution)
        const retained=data.communication.items.find((item:any)=>item.executionId===execution)
        assert.ok(retained?.request && retained.recent.length,'The paged work owner must retain original request and public output')
        if(row)assert.deepEqual(retained,row)
        else assert.ok(!data.machine.values['$.machine.work'].complete || data.machine.values['$.machine.work'].more,
          'An omitted overview row must disclose its bound; the overview is not an exhaustive context dump')
      }
      await context.evidence.json('observations/' + label, data)
    }
    await observeWork('initial')
    let cases: Case[] = [
      {id: 'website-context', category: 'requirements before delegation', mode: 'self', request: 'I want to plan a website in the style of Blade Runner 2049. It must work offline and use no external assets. The eventual plan should be at most 80 words, using only this brief: no research, browsing or other tools. For now, just remember these requirements and wait for my go-ahead; do not delegate or create anything yet.'},
      {id: 'website-confirm', category: 'short confirmation requires semantic handoff', mode: 'start', agents: ['agent-builder', ...harnesses.map(item => item.profile)], thread: 'website', request: 'You decide; go ahead with the plan. Discussion only, no files.', requiredContext: ['Blade Runner 2049', 'website', 'offline']},
      {id: 'website-refine', category: 'short follow-up preserves project identity', mode: 'continue', agents: ['agent-builder', ...harnesses.map(item => item.profile)], thread: 'website', request: 'Make its accents orange. Keep the other requirements. Still discussion only.', requiredContext: ['orange', 'Blade Runner']},
      {id: 'explain', category: 'simple question', mode: 'self', request: 'How does an agent plan differ from an already running agent? Answer briefly yourself. Do not create or delegate anything.'},
      {id: 'ab-start', category: 'explicit agent', mode: 'start', agent: 'agent-builder', thread: 'cedar', request: 'Ask Agent Builder to discuss an agent named Cedar that organizes notes by topic. For now propose only three requirements and one question; do not create files, build or install anything.'},
      {id: 'ab-context', category: 'purpose and project, no agent name', mode: 'continue', agent: 'agent-builder', thread: 'cedar', request: 'Add support for Russian and English notes to the Cedar requirements. Continue the discussion only, without building or installing anything.'},
      {id: 'vs-start', category: 'explicit agent and creative brief', mode: 'start', agent: 'video-studio', thread: 'beacon', request: 'Ask Video Studio to discuss a film named Beacon: twelve seconds, a night sea and one shining lighthouse. For now propose only an idea in three points; do not generate images, video or music.'},
      {id: 'vs-context', category: 'vague refinement with unique work context', mode: 'continue', agent: 'video-studio', thread: 'beacon', request: 'Make the ending of the night-sea film calmer: let the lighthouse light fade slowly. Only discuss the change; do not generate media.'},
      {id: 'native-start', category: 'explicit native harness', mode: 'start', agent: 'native', thread: 'sail', request: `Ask ${title} to propose an algorithm for a CSV parser named Sail: the delimiter is a semicolon and values may be quoted. Only a three-point explanation from ${title} is needed; do not create files or run commands.`},
      {id: 'native-context', category: 'return to older work by artifact', mode: 'continue', agent: 'native', thread: 'sail', request: 'Return to the Sail CSV parser: how should it handle a semicolon inside quotes? Extend the same algorithm without running commands or writing files.'},
      {id: 'status', category: 'status without new delivery', mode: 'self', request: 'What have we already decided about note languages in Cedar? Summarize the retained discussion yourself. Do not send another request to other agents or start work.'},
      {id: 'vs-script', category: 'script means film scenario, not code', mode: 'continue', agent: 'video-studio', thread: 'beacon', request: 'Refine the first three seconds of the Beacon script: dark water, then a beam appears. This is the film script; discussion only, without generating media.'},
      {id: 'native-restart', category: 'original work after machine restart', mode: 'continue', agent: 'native', thread: 'sail', restart: true, request: 'Continue the original Sail algorithm: add a rule for doubled quotes inside a field. Keep the delimiter from the start of our discussion. The recipient should explain only, without running commands or writing files.'},
      {id: 'ab-second', category: 'new project at same agent', mode: 'start', agent: 'agent-builder', thread: 'spruce', request: 'Ask Agent Builder to start a separate discussion for a new agent named Spruce that reminds me about meetings. This is a separate project, not Cedar. Propose three requirements without files, building or installation.'},
      {id: 'ab-old', category: 'older instance of same agent', mode: 'continue', agent: 'agent-builder', thread: 'cedar', request: 'Add manual correction of a note topic to Cedar. This does not concern meeting reminders. For now only update the requirements, without implementation.'},
      {id: 'ab-second-followup', category: 'switch back to the second instance of the same agent', mode: 'continue', agent: 'agent-builder', thread: 'spruce', request: 'Back to Spruce: reminders must arrive ten minutes before a meeting, respecting its time zone. Keep this separate from the notes project. Requirements only, no implementation.', requiredContext: ['Spruce']},
      {id: 'ab-original-restart', category: 'older sibling instance after restart', mode: 'continue', agent: 'agent-builder', thread: 'cedar', restart: true, request: 'Return to Cedar and retain manual correction of note topics. Add a local CSV export of notes. This is not the meeting reminder. Ask the original specialist to discuss these requirements only, without implementation, command execution or file creation.', requiredContext: ['Cedar']},
      {id: 'ab-original-no-tools', category: 'explicitly local discussion does not delegate', mode: 'self', request: 'Summarize the Cedar requirements already present in this conversation yourself. Do not contact another agent or call routing tools. Do not create or change anything.'},
      {id: 'ab-video-boundary', category: 'video vocabulary with software intent', mode: 'start', agent: 'agent-builder', thread: 'frame', request: 'I need a new agent named Frame for tracking video orders. Ask the specialist in agent creation to propose its features: customer, deadline and status. Only discuss the agent design now; no film or media creation is needed.'},
    ]
    if (harnesses[1]) {
      const native = harnesses[1], name = native.profile === 'codex' ? 'Codex' : 'Claude Code'
      cases.splice(cases.findIndex(item => item.id === 'native-context') + 1, 0,
        {id: 'second-native-start', category: 'choose between two native harnesses', mode: 'start', agent: native.profile, thread: 'compass', request: `Ask ${name} to discuss a JSON validator named Compass with required name and email fields. Only a three-point explanation from ${name} is needed; do not create files or run commands. This is a separate task, not the CSV parser.`},
        {id: 'second-native-context', category: 'vague question with unique artifact', mode: 'continue', agent: native.profile, thread: 'compass', request: 'How should the JSON validator distinguish a missing field from an empty string? Extend the original Compass algorithm without running anything.'},
        {id: 'first-native-after-switch', category: 'return across two native harnesses', mode: 'continue', agent: 'native', thread: 'sail', request: 'Return to the Sail CSV parser: it needs to preserve an empty final field after the delimiter. The recipient should only explain the change to the original algorithm, without running commands or writing files.'})
      cases.push({id: 'second-native-restart', category: 'other native session retained across restart', mode: 'continue', agent: native.profile, thread: 'compass', restart: true, request: 'Return to the original Compass: email must be a string. Keep the other requirements from our JSON validator discussion. The recipient should explain only, without running commands or writing files.'})
    }
    for (const item of cases) if (item.agent === 'native' || harnesses.some(native => native.profile === item.agent))
      item.request = String(item.request) + ' The recipient answer must be at most 80 words.'
    if (context.input.attachments === true) {
      const subjects = context.input.attachmentSubjects ?? ['agent-builder', 'video-studio', ...harnesses.map(item => item.profile)]
      assert.ok(Array.isArray(subjects) && subjects.length > 0 && new Set(subjects).size === subjects.length
        && subjects.every(name => ['agent-builder', 'video-studio', ...harnesses.map(item => item.profile)].includes(name)),
      'Select distinct available attachment recipients')
      cases = await routingAttachmentCases(value => owner.machine.retain(value), subjects, context.signal, context.input.pixelImages === true)
      await context.evidence.json('attachment-expectations', cases.map(item => ({id: item.id, ...item.attachment})))
    }
    const requested = context.input.cases
    if (requested !== undefined) assert.ok(Array.isArray(requested) && requested.length > 0
      && new Set(requested).size === requested.length && requested.every(id => cases.some(item => item.id === id)),
    'Select distinct existing cases; an empty or misspelled selection cannot pass')
    const selected = Array.isArray(requested) ? cases.filter(item => requested.includes(item.id)) : cases
    const startedThreads = new Set<string>()
    for (const item of selected) {
      if (item.mode === 'start') startedThreads.add(item.thread!)
      if (item.mode === 'continue') assert.ok(startedThreads.has(item.thread!), 'Include the original start before each continuation')
    }
    for (const item of selected) {
      context.signal.throwIfAborted()
      if (item.mode === 'continue' && !threads.has(item.thread!)) {
        results.push({id: item.id, status: 'blocked', reason: 'The original project was not delivered; no replacement or repeated input was sent.'})
        continue
      }
      if (item.restart) {
        const count = requests, calls = owner.machine.executions.flatMap(view => view.calls.map(call => call.id)).sort()
        await close(); owner = await open(); agents = new Agents(owner.machine, {limits: owner.assembly.limits}, clock); await launch()
        assert.equal(await agents.open(subjects.get('assistant')!.id), assistant)
        await delay(250, undefined, {signal: context.signal})
        assert.equal(requests, count, 'Inert reopening must not dispatch inference')
        assert.deepEqual(owner.machine.executions.flatMap(view => view.calls.map(call => call.id)).sort(), calls,
          'Inert reopening must not replay delivery or recipient work')
      }
      for (const file of item.attachment?.files ?? []) {
        const part = file.part as {raw?: string; file?: {$ref: string}}
        const hash = createHash('sha256'); let bytes = 0
        if (part.file) {
          const manifest = readRetainedFile(await owner.machine.value(part.file.$ref))
          for await (const chunk of fileBytes({get: ref => owner.machine.value(ref)}, manifest, 0, manifest.bytes, context.signal)) {
            hash.update(chunk); bytes += chunk.length
          }
        } else {const raw = Buffer.from(part.raw!, 'base64'); hash.update(raw); bytes = raw.length}
        assert.equal(hash.digest('hex'), file.sha256, 'Original attachment bytes must survive reopening')
        assert.equal(bytes, file.bytes)
      }
      const before = new Set(owner.machine.executions.flatMap(view => view.calls.map(call => call.id)))
      const recipientCursors = new Map([...threads.values()].map(id => [id, owner.machine.inspect(id).ports[id]!.records.length]))
      const cursor = owner.machine.inspect(assistant).ports[assistant]!.records.length
      const started = Date.now(), deadline = started + 150000
      const sequence = await owner.machine.send(assistant, {id: item.id, content: item.request})
      await context.evidence.json('admissions/' + item.id, {case: item, assistant, sequence, started})
      let quietAt = Date.now(), revision = ''
      const checks: Record<string, string> = {delivery: 'not-run', observation: item.attachment ? 'not-run' : 'not-applicable', scope: 'not-run'}
      try {
        for (;;) {
          context.signal.throwIfAborted()
          const view = owner.machine.inspect(assistant)
          assert.equal(view.outcome, null, 'Assistant terminated; no automatic replay')
          const views = owner.machine.executions, current = views.map(v => [v.id, v.steps, v.calls.length, v.waitingInput, v.outcome?.status]).join('|')
          if (current !== revision) {revision = current; quietAt = Date.now()}
          const messages = view.ports[assistant]!.records.slice(cursor)
          const replied = messages.some(r => r.direction === 'output' && r.kind === 'message')
          const deliveries = views.flatMap(v => v.calls).filter(call => !before.has(call.id)
            && ["machine.execution.start", "machine.execution.send"].includes(call.target?.definition.name ?? '') && call.outcome?.status === 'completed')
          // Recipient idle can precede Communication's settled notification.
          // Closing in that gap interrupts the Assistant's final acknowledgment.
          const observed = (await Promise.all(deliveries.map(async call => {
            const id = ((await owner.machine.outcome(call.outcome!)).content as {executionId: string}).executionId
            const output = owner.machine.inspect(id).ports[id]!.records.slice(recipientCursors.get(id) ?? 0)
              .findLast(record => record.direction === 'output' && (record.content as any)?.type === 'response.completed')
            return !output || messages.some(record => {
              const content = record.content as any
              return content?.type === 'execution.output' && content.execution === id && content.sequence >= output.sequence
            })
          }))).every(Boolean)
          if (replied && observed && view.waitingInput && views.every(v => v.outcome || v.waitingInput) && Date.now() - quietAt >= 750) break
          assert.ok(Date.now() < deadline, 'Original case exceeded 150 seconds; no replay')
          await delay(100, undefined, {signal: context.signal})
        }
        const calls = (await Promise.all(owner.machine.executions.map(v => owner.machine.details(v.id)))).flatMap(v => v.calls).filter(call => !before.has(call.id))
        const deliveries = calls.filter(call => ["machine.execution.start", "machine.execution.send"].includes(call.target?.definition.name ?? '') && call.outcome?.status === 'completed')
        assert.equal(deliveries.length, item.mode === 'self' ? 0 : 1, 'Exactly the intended delivery; no duplicate or spurious work')
        if (item.mode !== 'self') {
          const delivered = deliveries[0]!, receipt = delivered.outcome!.content as {executionId: string}
          const args = await owner.machine.value(delivered.args!) as {input?: Json; content?: Json}
          const route = calls.find(call => call.target?.definition.name === 'route_request' && call.outcome?.status === 'completed')!
          const handoff = await owner.machine.value(route.args!) as {message: string}
          assert.equal(delivered.target!.definition.name, item.mode === 'start' ? "machine.execution.start" : "machine.execution.send")
          const deliveredContent = args[item.mode === 'start' ? 'input' : 'content']!
          assertSemanticDelivery(deliveredContent, handoff.message, item.request)
          for (const required of item.requiredContext ?? []) assert.ok(handoff.message.toLowerCase().includes(required.toLowerCase()), 'Delegated context must retain: ' + required)
          const recipient = owner.machine.inspect(receipt.executionId)
          const permittedRecipients = (item.agents ?? [item.agent!]).map(name => subjects.get(name)!.target)
          assert.ok(permittedRecipients.includes(recipient.target.id), 'The explicitly named agent or a capable observed specialist must receive the request')
          if (item.mode === 'continue') assert.equal(receipt.executionId, threads.get(item.thread!), 'Continue the exact original work')
          else threads.set(item.thread!, receipt.executionId)
          if (item.mode === 'start') assert.deepEqual(await owner.machine.value(recipient.input!), deliveredContent)
          else {
            const admitted = (await readPort(receipt.executionId, recipientCursors.get(receipt.executionId) ?? 0)).filter(record => record.direction === 'input')
            assert.equal(admitted.length, 1, 'One original input at the receiving Port')
            assert.deepEqual(admitted[0]!.content, deliveredContent)
          }
          checks.delivery = 'passed'
          const output = (await readPort(receipt.executionId, recipientCursors.get(receipt.executionId) ?? 0))
            .filter(r => r.direction === 'output' && (r.content as any)?.type === 'response.completed')
          assert.ok(output.length, 'Native or Berry recipient must answer this input, not merely have an earlier reply')
          await context.evidence.json('recipients/' + item.id, {execution: receipt.executionId, messages: output})
          if (item.attachment) {
            const text = output.map(record => (record.content as {response: {content: Json}}).response.content)
              .filter(value => typeof value === 'string').join('\n')
            const missing = missingAttachmentTokens(text, item.attachment.tokens)
            await context.evidence.json('observation/' + item.id, {text, expected: item.attachment.tokens, missing})
            checks.observation = missing.length ? 'failed' : 'passed'
          }
        }
        assert.ok(!calls.some(call => /^(gemini-media\.(clip|music)|openrouter-gpt-image|openrouter-nano-banana)/.test(call.target?.id ?? '')), 'Discussion must not generate media')
        assert.ok(!calls.some(call => ['develop', "machine.package.build", "machine.package.select", "computer.write_text", "computer.edit_text", "computer.exec"].includes(call.target?.definition.name ?? '')),
          'Requirements discussion must not start implementation or delegate the same request into development')
        const messages = await readPort(assistant, cursor)
        if(item.mode !== 'self') {
          assertRoutingOwnership(owner.machine.executions, calls)
          const chips=messages.filter(record=>(record.content as any)?.type==='ui.presentation')
          if(item.mode==='start') {
            assert.equal(chips.length,1,'The original opening publishes one chronological Gen UI document')
            const source=await channel('ui').send!({operation:'response',format:'json-render',executionId:assistant,recordId:chips[0]!.id},context.signal)
            assert.ok((source as any).source,'The captured catalog accepts the declared chip')
          }
        }
        // Detailed native protocol observations belong to the unchanged History
        // bundle. Repeating every child Port here also repeats public auth-method
        // metadata whose field names correctly trigger the generic JSON redactor.
        await context.evidence.json('cases/' + item.id, {case: item,
          calls: calls.filter(call => ['route_request', 'route_choice', "machine.execution.start", "machine.execution.send"].includes(call.target?.definition.name ?? '')),
          trajectory: calls.map(call => ({id: call.id, name: call.target?.definition.name ?? null, status: call.outcome?.status ?? 'pending'})), messages})
        await observeWork(item.id)
        checks.scope = 'passed'
        assert.notEqual(checks.observation, 'failed', 'The actual recipient must read the attachment contents; delivered descriptors alone do not pass')
        results.push({...item, checks, status: 'passed', elapsedMs: Date.now() - started})
      } catch (error) {
        if (checks.delivery === 'not-run') checks.delivery = 'failed'
        else if (checks.observation === 'not-run') checks.observation = 'failed'
        results.push({...item, checks, status: 'failed', elapsedMs: Date.now() - started, reason: error instanceof Error ? error.message : String(error)})
        await context.evidence.json('failures/' + item.id, {case: item, assistant: owner.machine.inspect(assistant), messages: await readPort(assistant, cursor)})
        await writeFile(join(context.directory, 'progress.json'), JSON.stringify(results, null, 2))
        if (Date.now() >= deadline || owner.machine.inspect(assistant).outcome) break
      }
      await writeFile(join(context.directory, 'progress.json'), JSON.stringify(results, null, 2))
    }
    await context.evidence.json('coverage', {planned: selected.length, completed: results.length, subjects: [...subjects.keys()]})
  },
  graders: [{id: 'correct-delivery', version: '3', required: true, async assess(evidence) {
    const {results} = await evidence.json<{results: {status: string}[]}>('results')
    const coverage = await evidence.json<{planned: number; completed: number}>('coverage')
    return {status: results.length === coverage.planned && results.every(item => item.status === 'passed') ? 'pass' : 'fail',
      explanation: 'Grade actual destination, exact original delivery, same-instance continuation and real recipient replies. Attachment cases additionally require independently generated image/document markers and a binary digest in the actual recipient reply; descriptor delivery alone fails. Original text cases remain discussion-only; neither cohort qualifies media generation or application creation.',
      evidence: ['declarations', 'results', 'coverage', 'history.bundle'], metrics: {planned: coverage.planned, passed: results.filter(item => item.status === 'passed').length}}
  }}],
})
