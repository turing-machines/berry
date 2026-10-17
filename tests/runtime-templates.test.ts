import {offeredTools} from './fixtures/model-calls.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test, type TestContext} from 'node:test'
import {modelState} from './helpers.ts'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {InstructionTemplate} from '../native/template.ts'
import {buildComposition} from '../native/build.ts'
import {compositionLoader} from '../composition/native.ts'
import {compose} from '../composition/compose.ts'
import {contextTool} from '../composition/context.ts'
import {machineTool} from '../composition/machine-description.ts'
import {userProfileTool, type UserProfile} from '../composition/user-profile.ts'
import {instanceTools} from '../composition/instance.ts'
import {models} from '../composition/models.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import type {Source} from '../native/compile.ts'
import type {Json} from '../machine/memory/value.ts'
import {nativeClassification} from './fixtures/classification.ts'

const budget = () => ({calls: 128, steps: 256, concurrency: 4, deadline: Date.now() + 30000})
const model = (name: string, body: string, fields = ''): Source => ({path: name + '.md', content:
  `---\nname: ${name}\ndescription: Runtime template witness.\nmodel:\n  select:\n    operation: generation\n    interaction: request\n${fields}---\n${body}`})
const code = (name: string, tools: string[], body: string, fields = ''): Source => ({path: name + '.md', content:
  `---\nname: ${name}\ndescription: Recorded coordinator.\nlanguage: javascript\ntools: ${JSON.stringify(tools)}\n${fields}---\n${body}`})
const answer = (content = 'done') => Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content}}]})
const invoke = (body: any, name: string, args: Json) => Response.json({choices: [{finish_reason: 'tool_calls', message: {role: 'assistant', content: '',
  reasoning_details: [{type: 'reasoning.encrypted', data: 'opaque-original-prefix', format: 'provider-specific'}],
  tool_calls: [{id: 'wire-call', type: 'function', function: {name: offeredTools(body.tools.map((item: any) => item.function.name)).name(name), arguments: JSON.stringify(args)}}]}}]})
const system = (body: any) => body.messages.find((message: any) => message.role === 'system').content as string

async function fixture(t: TestContext, respond: (body: any, signal: AbortSignal) => Response | Promise<Response> = () => answer()) {
  const directory = mkdtempSync(join(tmpdir(), 'berry-runtime-templates-')), runtime = new JavaScript(), requests: any[] = []
  const grants = ['openrouter-deepseek-v4.1-flash', 'openrouter-jev', "machine.context.read", "machine.catalog.read", "machine.user.profile.read", "machine.instance.state.read", "machine.instance.state.write"]
  const environment = new Map([['host.platform', 'linux']]), person = {profile: {name: 'Person', email: 'person@example.test'} as UserProfile}
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'fixture'}, async (_url, init) => {
    const body = JSON.parse(String(init?.body)); requests.push(body)
    return respond(body, init!.signal!)
  })
  const open = (file = 'history.sqlite', bundle?: Uint8Array) => compose(join(directory, file), machine => [...catalog.bindings,
    machineTool(machine, {host: {platform: 'linux', architecture: 'x64', mode: 'local'}, environment,
      components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => Date.now()}),
    userProfileTool(async () => person.profile),
    contextTool({atCall: id => machine.queries.atCall(id), value: ref => machine.value(ref), describeState: view => machine.describeState(view)}), ...instanceTools(machine)], 4,
    {load: compositionLoader(catalog, grants, runtime, new Map([['fixture.literal', '{{ $.parent.input.secret }}']])),
      ...(bundle ? {bundle} : {})})
  let machine = await open()
  t.after(async () => {await machine.close(); await runtime.close(); rmSync(directory, {recursive: true, force: true})})
  return {get machine() {return machine}, requests, grants, environment, person,
    async prepare(sources: Source[], entry: string, permissions = grants) {
      return machine.prepare(buildComposition(sources, entry, [], grants), permissions)
    },
    async run(root: string, entry: string, input?: Json) {
      const id = await machine.invoke(root, entry, input, budget())
      return {id, outcome: await machine.run(id)}
    },
    async reopen() {await machine.close(); machine = await open()},
    async restore(bundle: Uint8Array) {await machine.close(); machine = await open('restored.sqlite', bundle)},
  }
}

test('runtime paths are singular, selective and single-pass across environment, input and escaped examples', () => {
  const template = new InstructionTemplate('A={{ $.input["a}}b"][0] }} B={{ $.input.obj }} C={{env.example}} D=\\{{ $.parent.input.no }}')
  assert.equal(template.render(template.bind(new Map([['example', '{{ $.input.no }}']])), {'a}}b': ['{{env.no}}'], obj: {z: null, a: 1}}, []),
    'A={{env.no}} B={"a":1,"z":null} C={{ $.input.no }} D={{ $.parent.input.no }}')
  assert.deepEqual(template.dependencies, [])
  for (const path of ['$.output', '$.secret', '$.parent.state.secret', '$.input.*', '$.calls', '$.state', '$.input[?@.x]'])
    assert.throws(() => new InstructionTemplate('{{ ' + path + ' }}'))
  assert.throws(() => template.render(template.bind(new Map([['example', 'x']])), {}, []), /unavailable/)
})

test('a Tool batch leaves room for dynamic system-variable refresh and the final inference', async t => {
  const f = await fixture(t, body => body.tool_choice === 'none' ? answer('Finished from the recorded result.')
    : Response.json({choices: [{finish_reason: 'tool_calls', message: {role: 'assistant', content: '',
      tool_calls: ['first', 'second'].map(id => ({id, type: 'function', function: {name: offeredTools(body.tools.map((item: any) => item.function.name)).name('machine.catalog.read'),
        arguments: JSON.stringify({select: ['$.machine.agents']})}}))}}]}))
  const root = await f.prepare([model('bounded', 'Machine orientation: {{ $.machine.summary }}', "tools: [machine.catalog.read]\n")], 'bounded')
  const id = await f.machine.invoke(root, 'bounded', 'Read the declarations, then finish.', {...budget(), calls: 5})
  const outcome = await f.machine.run(id)
  assert.deepEqual(outcome, {status: 'completed', content: 'Finished from the recorded result.'})
  assert.equal(f.requests.length, 2)
  assert.equal(f.requests[1].tool_choice, 'none')
  const calls = f.machine.inspect(id).calls
  assert.equal(calls.length, 5, 'Initial read, inference, one proposed read, fresh read, final inference')
  let proposed = 0
  for (const call of calls.filter(call => call.target?.definition.name === "machine.catalog.read")) {
    const args = await f.machine.value(call.args!) as {select: string[]}
    if (args.select[0] === '$.machine.agents') proposed++
  }
  assert.equal(proposed, 1, 'The excess proposal is refused without losing final-answer capacity')
})

test('machine templates share one snapshot, refresh new decisions and retain accepted retries', async t => {
  let count = 0
  const f = await fixture(t, body => {
    count++
    if (count === 1) {
      f.environment.set('host.platform', 'darwin')
      return Response.json({error: {message: 'busy'}}, {status: 503, headers: {'retry-after': '0'}})
    }
    if (count === 2) return invoke(body, "machine.instance.state.write", {key: 'note', version: 0, value: 'continue'})
    return answer()
  })
  const source = model('main', 'PLATFORM={{ $.machine.environments.execution.platform }}\nALL={{ $.machine.environments }}\nAGENTS={{ $.machine.agents.total }}\nWORK={{ $.machine.work.items[0].request.preview }}', "tools:\n  - machine.instance.state.write\n")
  const template = new InstructionTemplate(source.content)
  assert.deepEqual(template.dependencies, ["machine.catalog.read"])
  assert.equal(template.reads.length, 1)
  assert.equal(template.dynamic, true)
  await assert.rejects(f.prepare([source], 'main', f.grants.filter(id => id !== "machine.catalog.read")), /granted/)
  const root = await f.prepare([source], 'main'), {id, outcome} = await f.run(root, 'main', 'Retained task')
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  assert.equal(f.requests.length, 3)
  assert.deepEqual(f.requests[0], f.requests[1], 'A changed supplier cannot change an accepted retry')
  assert.match(system(f.requests[0]), /PLATFORM=linux/)
  assert.match(system(f.requests[0]), /AGENTS=0/)
  assert.match(system(f.requests[0]), /WORK="Retained task"/)
  assert.match(system(f.requests[2]), /PLATFORM=darwin/)
  assert.equal(f.machine.inspect(id).calls.filter(call => call.target?.id === "machine.catalog.read").length, 2)
  assert.ok(!f.requests[0].tools.some((tool: any) => tool.function.name === "machine.catalog.read"))
  const original = JSON.stringify(f.machine.inspect(id).outcome)
  await f.reopen()
  assert.equal(JSON.stringify(f.machine.inspect(id).outcome), original)
  assert.equal((await f.machine.run(id)).status, 'completed')
  assert.equal(f.requests.length, 3, 'Completed restoration performs no new observation or inference')
  const literal = new InstructionTemplate('{{ $.machine.resources }}')
  assert.equal(literal.render(literal.bind(new Map()), {}, [{values: {'$.machine.resources': '{{ $.input.secret }}'}}]), '{{ $.input.secret }}')
})

test('unchanged machine summary preserves Tool continuation while actual host changes use public replay', async t => {
  let count = 0
  const f = await fixture(t, async body => {
    count++
    await new Promise(resolve => setTimeout(resolve, 5))
    if (count === 1) return invoke(body, "machine.instance.state.write", {key: 'note', version: 0, value: 'first'})
    if (count === 2) {
      f.environment.set('host.platform', 'darwin')
      return invoke(body, "machine.instance.state.write", {key: 'note', version: 1, value: 'second'})
    }
    return answer()
  })
  const root = await f.prepare([model('main', 'MACHINE={{ $.machine.summary }}', "tools:\n  - machine.instance.state.write\n")], 'main')
  const {id, outcome} = await f.run(root, 'main', 'Keep the machine observation current')
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  assert.equal(f.requests.length, 3)
  assert.equal(system(f.requests[0]), system(f.requests[1]), 'A later read alone must not replace the instruction prefix')
  assert.ok(f.requests[1].messages.some((message: any) => message.role === 'tool'), 'The completed Tool keeps its native result role')
  assert.match(JSON.stringify(f.requests[1]), /opaque-original-prefix/)
  assert.notEqual(system(f.requests[1]), system(f.requests[2]), 'Changed supplied facts must remain visible')
  assert.match(system(f.requests[2]), /darwin/)
  assert.doesNotMatch(JSON.stringify(f.requests[2]), /opaque-original-prefix/)
  assert.equal(f.machine.inspect(id).calls.filter(call => call.target?.id === "machine.catalog.read").length, 3,
    'Every generation still records a fresh ordinary reader call')
})

test('concurrent children read exact caller inputs and completed outputs without copying them into arguments', async t => {
  const f = await fixture(t)
  const root = await f.prepare([
    code('root', ['make_plan', 'child'], 'export default async (input, tools) => { await tools.make_plan(input.goal); return Promise.all([tools.child("A"), tools.child("B")]) }'),
    code('make_plan', [], 'export default input => ({goal: input, steps: ["draft", "review"]})'),
    model('child', 'TASK={{ $.input }}\nGOAL={{ $.parent.input.goal }}\nPLAN={{ $.parent.calls[0].output }}\nENV={{env.fixture.literal}}'),
  ], 'root')
  const result = await f.run(root, 'root', {goal: 'Exact goal', secret: 'do-not-disclose'})
  assert.equal(result.outcome.status, 'completed', JSON.stringify(result.outcome))
  assert.equal(f.requests.length, 2)
  for (const request of f.requests) {
    assert.match(system(request), /GOAL=Exact goal\nPLAN={"goal":"Exact goal","steps":\["draft","review"\]}/)
    assert.match(system(request), /ENV={{ \$.parent.input.secret }}/)
    assert.doesNotMatch(JSON.stringify(request), /do-not-disclose/)
    assert.ok(!request.tools?.some((tool: any) => tool.function.name === "machine.context.read"), 'Internal reads are not offered to the model')
  }
  const children = f.machine.executions.filter(item => item.target.definition.name === 'child')
  assert.equal(children.length, 2)
  for (const child of children) {
    const read = (await f.machine.details(child.id)).calls[0]!
    assert.equal(read.target?.definition.name, "machine.context.read")
    assert.deepEqual((read.outcome!.content as any).values['$.parent.calls[0].output'], {goal: 'Exact goal', steps: ['draft', 'review']})
    assert.equal((read.outcome!.content as any).sources['$.parent.input.goal'].executionId, result.id)
  }
  const before = children.map(child => f.machine.inspect(child.id))
  await f.reopen()
  assert.deepEqual(children.map(child => f.machine.inspect(child.id)), before)
  assert.deepEqual(await f.machine.run(result.id), result.outcome)
  assert.equal(f.requests.length, 2, 'Recovery does not render or infer completed work again')
  const reader = contextTool({atCall: id => f.machine.queries.atCall(id), value: ref => f.machine.value(ref), describeState: view => f.machine.describeState(view)})
  assert.ok('tool' in reader)
  const future = await reader.tool.execute({select: ['$.parent.calls[-1].output']},
    {id: before[0]!.calls[0]!.id, signal: new AbortController().signal})
  assert.equal(future.isError, true, 'Later child completion cannot change the frozen caller snapshot')
  assert.match(String(future.content), /pending call has no output/)
  // The bare call list carries identities only; a field of the list is refused with the forms that work.
  const whole = await reader.tool.execute({select: ['$.parent.calls']}, {id: before[0]!.calls[0]!.id, signal: new AbortController().signal})
  assert.equal(whole.isError, false, String(whole.content))
  const identities = (whole.content as {values: Record<string, {id: string; name: string | null; status: string}[]>}).values['$.parent.calls']!
  assert.ok(identities.length >= 1 && identities.every(call => typeof call.id === 'string' && typeof call.status === 'string' && Object.keys(call).length === 3), JSON.stringify(identities))
  const field = await reader.tool.execute({select: ['$.parent.calls.id']}, {id: before[0]!.calls[0]!.id, signal: new AbortController().signal})
  assert.equal(field.isError, true)
  assert.match(String(field.content), /requires an explicit array index, such as \$\.calls\[0\] or \$\.calls\[-1\].*bare \$\.calls.*Omit select to read the whole context/)
})

test('next changes the active input; nested caller selection and classifier rendering use the same reader', async t => {
  const f = await fixture(t, body => body.questions ? Response.json(nativeClassification) : answer())
  const classifier = readFileSync('bundles/classify/classify.md', 'utf8') + '\nORIGINAL={{ $.parent.parent.input.goal }}\nTRANSFER={{ $.parent.input }}'
  const root = await f.prepare([
    code('root', ['bridge'], 'export default (input, tools) => tools.bridge("old input")'),
    code('bridge', [], 'export default () => "new input"', 'next: transferred\n'),
    code('transferred', ['classify-text'], 'export default (input, tools) => tools["classify-text"]("Billing problem")'),
    {path: 'classify.md', content: classifier},
  ], 'root')
  const result = await f.run(root, 'root', {goal: 'Do not rewrite this goal'})
  assert.equal(result.outcome.status, 'completed', JSON.stringify(result.outcome))
  assert.match(f.requests[0].state.instructions, /ORIGINAL=Do not rewrite this goal\nTRANSFER=new input/)
  assert.equal(f.requests[0].state.input, 'Billing problem')
})

test('user templates read the current profile before each decision and refuse an absent claim', async t => {
  let count = 0
  const f = await fixture(t, body => {
    if (++count === 1) {
      f.person.profile = {name: 'Renamed person', email: 'person@example.test'}
      return invoke(body, "machine.instance.state.write", {key: 'note', version: 0, value: 'continue'})
    }
    return answer()
  })
  const source = model('main', 'USER={{ $.user }}\nNAME={{ $.user.name }}', "tools:\n  - machine.instance.state.write\n")
  const template = new InstructionTemplate(source.content)
  assert.deepEqual(template.dependencies, ["machine.user.profile.read"]); assert.equal(template.reads.length, 1); assert.equal(template.dynamic, true)
  await assert.rejects(f.prepare([source], 'main', f.grants.filter(id => id !== "machine.user.profile.read")), /granted/)
  const root = await f.prepare([source], 'main'), {id, outcome} = await f.run(root, 'main', 'Task')
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  assert.match(system(f.requests[0]), /USER={"email":"person@example.test","name":"Person"}\nNAME=Person/)
  assert.match(system(f.requests[1]), /NAME=Renamed person/, 'A changed profile reaches the next decision')
  assert.equal(f.machine.inspect(id).calls.filter(call => call.target?.id === "machine.user.profile.read").length, 2)
  assert.ok(!f.requests[0].tools.some((tool: any) => tool.function.name.includes('profile')), 'The reader is not offered to the model')
  f.person.profile = {}
  const signedOut = await f.run(await f.prepare([model('signed_out', 'USER={{ $.user }}')], 'signed_out'), 'signed_out', 'Task')
  assert.equal(signedOut.outcome.status, 'completed', JSON.stringify(signedOut.outcome))
  assert.match(system(f.requests.at(-1)), /USER={}/)
  const requests = f.requests.length
  const absent = await f.run(await f.prepare([model('absent', 'EMAIL={{ $.user.email }}')], 'absent'), 'absent', 'Task')
  assert.equal(absent.outcome.status, 'failed'); assert.match(JSON.stringify(absent.outcome), /no \$\.user\.email/)
  assert.equal(f.requests.length, requests, 'An absent claim refuses before inference')
})

test('missing values, nonexistent state and denied readers refuse before inference', async t => {
  const f = await fixture(t)
  for (const path of ['$.input.missing', '$.parent.input.goal', '$.state.absent.value']) {
    const root = await f.prepare([model('main', '{{ ' + path + ' }}')], 'main')
    const result = await f.run(root, 'main', {})
    assert.equal(result.outcome.status, 'failed', JSON.stringify(result.outcome))
    assert.match(JSON.stringify(result.outcome), /unavailable|not set|caller depth/)
  }
  await assert.rejects(f.prepare([model('main', '{{ $.parent.input }}')], 'main', ['openrouter-deepseek-v4.1-flash']), /granted/)
  assert.equal(f.requests.length, 0)
})

test('versioned state changes only the next decision; API retries retain the complete prepared request', async t => {
  let step = 0
  const f = await fixture(t, body => {
    step++
    if (step === 1) return Response.json({error: {message: 'busy'}}, {status: 503, headers: {'retry-after': '0'}})
    if (step === 2) return invoke(body, "machine.instance.state.write", {key: 'plan', version: Number(/VERSION=(\d+)/.exec(system(body))![1]), value: {steps: ['changed']}})
    return answer()
  })
  const root = await f.prepare([
    code('root', ["machine.instance.state.write", 'worker'], "export default async (input, tools) => { await tools[\"machine.instance.state.write\"]({key:\"plan\",version:0,value:{steps:[\"initial\"]}}); return tools.worker(\"Proceed\") }"),
    model('worker', 'PLAN={{ $.state.plan.value }} VERSION={{ $.state.plan.version }}', "tools:\n  - machine.instance.state.write\n"),
  ], 'root')
  const result = await f.run(root, 'root', {})
  assert.equal(result.outcome.status, 'completed', JSON.stringify(result.outcome))
  assert.equal(f.requests.length, 3)
  assert.deepEqual(f.requests[0], f.requests[1], 'No state read or rerender inside an accepted retry')
  assert.match(system(f.requests[0]), /PLAN={"steps":\["initial"\]} VERSION=\d+/)
  assert.match(system(f.requests[2]), /PLAN={"steps":\["changed"\]} VERSION=\d+/)
  assert.doesNotMatch(JSON.stringify(f.requests[2]), /opaque-original-prefix/)
  assert.notEqual(/VERSION=(\d+)/.exec(system(f.requests[0]))![1], /VERSION=(\d+)/.exec(system(f.requests[2]))![1])
  const worker = f.machine.executions.find(item => item.target.definition.name === 'worker')!
  assert.equal(f.machine.inspect(worker.id).calls.filter(call => call.target?.definition.name === "machine.instance.state.read").length, 2)
  const saved = await modelState(f.machine, f.machine.inspect(worker.id).state!) as any
  assert.equal(saved.context.turns[0].response.continuation.reasoning_details[0].data, 'opaque-original-prefix', 'Original opaque evidence remains retained')
  const next = await f.run(root, 'root', {})
  assert.equal(next.outcome.status, 'completed', 'Another root owns a distinct state namespace')
  assert.match(system(f.requests.at(-1)), /PLAN={"steps":\["initial"\]}/)
})

test('restoration of interrupted inference reuses the recorded read and rendered request', async t => {
  const started = Promise.withResolvers<void>()
  let first = true
  const f = await fixture(t, (_body, signal) => {
    if (!first) return answer()
    first = false
    started.resolve()
    return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}))
  })
  const root = await f.prepare([
    code('root', ['child'], 'export default (input, tools) => tools.child("Continue")'),
    model('child', 'Keep this exact goal:\n\n{{ $.parent.input.goal }}'),
  ], 'root')
  const id = await f.machine.invoke(root, 'root', {goal: 'Original retained goal'}, budget())
  const running = f.machine.run(id)
  await started.promise
  const bundle = await f.machine.export()
  const request = f.requests[0]
  await f.machine.cancel(id)
  await running
  await f.restore(bundle)
  const restored = await f.machine.run(id)
  assert.equal(restored.status, 'completed', JSON.stringify(restored))
  assert.equal(f.requests.length, 2)
  assert.deepEqual(f.requests[1], request)
  const child = f.machine.executions.find(item => item.target.definition.name === 'child')!
  assert.equal(f.machine.inspect(child.id).calls.filter(call => call.target?.definition.name === "machine.context.read").length, 1,
    'An interrupted inference does not re-read caller data or create another child')
})
