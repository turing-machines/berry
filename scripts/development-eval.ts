import {toolNames} from '../native/links.ts'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { buildAssembly, openAssembly, startAssembly } from '../composition/assembly.ts'
import { components } from '../composition/components.ts'
import { Host } from '../composition/host.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Api } from '../clients/shared/api.ts'
import { Conversation } from '../clients/app/src/conversation.ts'
import { readComposition } from '../native/build.ts'
import { importBundle } from '../machine/memory/bundle.ts'
import type { Json } from '../machine/memory/value.ts'
import type { Machine } from '../machine/machine.ts'
import { Control } from '../machine/control/control.ts'
import { History } from '../machine/history/history.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { Binding } from '../machine/control/step.ts'

// Paid end-to-end authoring evaluations. Sources come from the shipped developer
// through the shared Conversation client. No scripted model responses or imports
// of a prebuilt solution. Each case has separate state, a deadline and a call cap.
type Request = { model: string; stream: boolean; start: number; end?: number }
const directory = mkdtempSync(join(tmpdir(), 'berry-development-eval-'))
const selected = process.argv[2]
const replay = process.argv[3]
if (process.argv.length > 4 || replay && selected !== 'web' || selected && !['feedback', 'reuse', 'resources', 'selection', 'web'].includes(selected)) throw new Error('Optional case: feedback | reuse | resources | selection | web [retained case directory]')
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required; load the root .env')
console.log(directory)

class Evaluation {
  readonly path: string
  readonly requests: Request[] = []
  readonly deadline = Date.now() + 3600000
  readonly bytes = buildAssembly('assemblies/assistant.yaml')
  readonly storage = new Map<string, string>()
  host!: Awaited<ReturnType<typeof components>>
  machine!: Machine
  server!: Host
  api!: Api
  client!: Conversation
  sequence = 0
  readonly name: string
  constructor(name: string) {
    this.name = name
    this.path = replay ?? join(directory, name)
    mkdirSync(join(this.path, 'workspace'), { recursive: true })
  }
  async open() {
    const state = join(this.path, 'machine.sqlite')
    this.host = await components({ workspace: join(this.path, 'workspace'), state, environment: { PATH: process.env.PATH ?? '' } })
    const { machine, assembly } = await openAssembly(state, this.bytes, this.host.bind,
      { openrouter: process.env.OPENROUTER_API_KEY! }, async (url, init) => {
        assert.ok(this.requests.length < 128 && Date.now() < this.deadline, 'Paid evaluation allowance exceeded')
        const body = JSON.parse(init!.body as string)
        assert.equal(body.model, body.questions ? 'typesafe/jev-1.13' : 'deepseek/deepseek-v4.1-flash')
        const request: Request = { model: body.model, stream: Boolean(body.stream), start: Date.now() }
        this.requests.push(request)
        console.log(JSON.stringify({ case: this.name, request: this.requests.length, stream: body.stream }))
        const response = await fetch(url, init)
        if (!response.body) { request.end = Date.now(); return response }
        const reader = response.body.getReader()
        return new Response(new ReadableStream({
          async pull(controller) {
            try {
              const part = await reader.read()
              if (part.done) { request.end = Date.now(); controller.close() }
              else controller.enqueue(part.value)
            } catch (error) { request.end = Date.now(); controller.error(error) }
          },
          async cancel(reason) { request.end = Date.now(); await reader.cancel(reason) },
        }), { status: response.status, headers: response.headers })
      }, this.host.code, this.host.environment, this.host.files)
    this.machine = machine
    const executionId = await startAssembly(machine, assembly, Date.now())
    const token = 'development-evaluation-local-token-32-characters'
    this.server = new Host(machine, { entry: assembly.entry, exports: assembly.exports, limits: assembly.limits, token,
      ...(executionId ? { executionId } : {}) }, new SystemClock(), this.host.resources)
    const url = await this.server.listen()
    this.api = new Api({url, token}, fetch)
    this.client = new Conversation(this.api, {
      read: async key => this.storage.get(key) ?? null,
      write: async (key, value) => { this.storage.set(key, value) },
    }, () => `evaluation-${++this.sequence}`)
    await this.client.connect()
  }
  async close() {
    this.client?.close()
    await this.server?.close()
    await this.machine?.close()
    await this.host?.close()
  }
  installed(name: string) {
    const item = this.machine.installations.filter(item => item.available && item.installation.exports.some(entry => entry.name === name)).at(-1)
    assert.ok(item, `Missing installed export ${name}`)
    return item
  }
  async source(name: string) {
    const graph = importBundle(await this.machine.export(this.installed(name).installation.composition.$ref))
    return readComposition(ref => graph.memory.get(ref), graph.root)
  }
  async verifyFailure(name: string, input: Json) {
    // Independently exercise the authored coordinator with a known dependency
    // failure. The source and code runtime are real; no paid result is replaced.
    const routine = (await this.source(name)).routines.find(item => item.definition.name === name)!
    assert.ok('code' in routine)
    const bindings: Binding[] = [{id:name,version:'1',definition:routine.definition,step:this.host.code.compile(routine.code)},
      ...toolNames(routine).map(id => ({id,version:'1',tool:{definition:{name:id,description:'Dependency failure witness.',input:{},output:{}},
        execute:async () => ({isError:true,content:'Observed dependency failure'})}}))]
    const control = await Control.open(await History.open(new MemoryStore(), () => 'evaluation-failure'), new Bindings(bindings), new SystemClock(), 2)
    try {
      const id = await control.start(name, input, toolNames(routine), {calls:8,steps:16,concurrency:2,deadline:Date.now()+5000})
      const outcome = await control.run(id)
      assert.deepEqual(outcome, {status:'failed',content:'Observed dependency failure'}, 'Authored code must preserve failed dependency outcomes')
      return outcome
    } finally { await control.close() }
  }
  async ask(name: string, text: string) {
    await this.client.refreshAgents()
    const entry = this.client.snapshot().agents!.filter(agent => agent.name === name && agent.available).at(-1)
    assert.ok(entry?.conversation, `Missing conversation ${name}`)
    await this.client.select(entry.id)
    const id = this.client.snapshot().executionId!, before = this.machine.inspect(id).calls.length
    await this.client.edit({ text, attachments: [] })
    await this.client.send()
    while (Date.now() < this.deadline) {
      const view = this.machine.inspect(id)
      assert.equal(view.outcome, null, JSON.stringify(view.outcome))
      if (view.status === 'idle' && view.calls.length > before) {
        const record = view.ports[id]!.records.findLast(record => record.direction === 'output' && record.kind === 'message')!
        const output = await this.machine.value(record.content) as { type: string; response: { content: Json } }
        assert.equal(output.type, 'response.completed')
        writeFileSync(join(this.path, `answer-${this.sequence}.json`), JSON.stringify({ id, text, output }, null, 2))
        if (name === 'developer') {
          const workCalls = view.calls.slice(before).filter(call => call.target?.definition.name === 'developer_request' && call.childId)
            .flatMap(call => this.machine.inspect(call.childId!).calls.filter(child => child.target?.definition.name === 'developer_work' && child.childId))
          assert.equal(workCalls.length, 1, 'One input must not restart work; refused duplicate proposals are allowed')
          const work = this.tree(id).findLast(item => item.target.definition.name === 'developer_work')
          assert.ok(work?.input)
          const args = await this.machine.value(work.input) as { goal: string; previous: { installations?: readonly string[] } }
          assert.equal(args.goal, text,
            'The coordinator must receive the original user request without rewritten or omitted constraints')
          const prior = view.calls.slice(0, before).findLast(call => call.target?.definition.name === 'developer_request')
          if (prior?.outcome?.status === 'completed') assert.deepEqual(args.previous.installations,
            (prior.outcome.content as { report: { installations: readonly string[] } }).report.installations,
            'A follow-up must retain its prior installation roots')
          assert.equal(work?.outcome?.status, 'completed', 'Development must complete through its coordinator')
          assert.equal((work!.outcome!.content as { done: boolean }).done, true, JSON.stringify(work!.outcome))
          assert.ok(work!.calls.some(call => call.target?.definition.name === 'task' && call.outcome?.status === 'completed'),
            'Development must use the shared task composition')
          assert.ok(this.tree(id).some(item => item.calls.some(call => call.target?.definition.name === 'developer_check' && call.outcome?.status === 'completed')),
            'An independent checker must accept the artifacts')
        }
        return { id, text: output.response.content }
      }
      await delay(100)
    }
    throw new Error('Conversation evaluation deadline')
  }
  async run(name: string, input: Json) {
    const id = await this.machine.invoke(this.installed(name).root, name, input,
      { calls: 64, steps: 192, concurrency: 2, deadline: this.deadline })
    const outcome = await this.machine.run(id)
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    return { id, value: outcome.content as any }
  }
  tree(id: string) { return this.machine.executions.filter(execution => execution.rootId === id) }
  async save() {
    writeFileSync(join(this.path, 'history.bundle'), await this.machine.export())
    writeFileSync(join(this.path, 'executions.json'), JSON.stringify(this.machine.executions, null, 2))
    const builds = []
    for (const execution of this.machine.executions) for (const call of execution.calls) {
      if (call.target?.definition.name === 'build_agent') builds.push({ args: await this.machine.value(call.args!), outcome: call.outcome })
    }
    writeFileSync(join(this.path, 'builds.json'), JSON.stringify(builds, null, 2))
  }
}

const scenarios: Record<string, (e: Evaluation) => Promise<Json>> = {
  async web(e) {
    if (!replay) await e.ask('developer', 'Create a calorie tracker agent with a web UI. Allow manual food and calorie entry, show a total and persist records across reloads. Use accessible form labels Food and Calories and a submit button Add. No photo analysis is needed. Build, install, host and test the working site.')
    const services = async () => (await e.host.resources.find(resource => resource.name === 'services')!.read(AbortSignal.timeout(5000)) as
      {items: {id: string; status: string; observation: {url?: string}}[]}).items
    const site = (await services()).findLast(item => item.status === 'running' && item.observation.url)
    assert.ok(site?.observation.url, 'The developer must leave a running site')
    const work = e.machine.executions.findLast(execution => execution.target.definition.name === 'developer_work')!
    assert.equal((work.outcome?.content as {done?: boolean})?.done, true, 'Recorded development must have passed its independent review')
    const stage = e.machine.executions.findLast(execution => execution.target.definition.name === 'developer_step' && execution.rootId === work.rootId)!
    const builder = stage.calls.findLast(call => call.target?.definition.name === 'developer_build')!
    const calls = e.machine.inspect(builder.childId!).calls
    for (const name of ['serve', 'browser_navigate', 'browser_click'])
      assert.ok(calls.some(call => call.target?.definition.name === name && call.outcome?.status === 'completed'), `Developer must use ${name}`)
    assert.ok(calls.some(call => call.outcome?.status === 'completed' && (call.target?.definition.name === 'browser_console_messages'
      || JSON.stringify(call.outcome.content).includes('Page console errors (observed data)'))),
      'Browser diagnostics must be observed; the adapter may supply them with the action')
    const check = stage.calls.findLast(call => call.target?.definition.name === 'developer_check')!
    assert.equal(check.outcome?.status, 'completed')
    const evidence = (await e.machine.value(check.args!) as {evidence: {id: string; content: Json}[]}).evidence
    assert.ok(evidence.some(item => item.id === 'work' && JSON.stringify(item.content).includes('browser_click') && JSON.stringify(item.content).includes('serve')),
      'The classifier must receive actual browser observations')
    assert.ok(evidence.some(item => item.id.startsWith('artifact:') && JSON.stringify(item.content).includes('text/html') && JSON.stringify(item.content).includes('<')),
      'The classifier must receive retained UI source')
    const browser = await chromium.launch({headless: true, channel: 'chromium'})
    const food = 'Independent witness oats ' + directory.split('/').at(-1)
    const page = await browser.newPage(), errors: string[] = [], badResponses: {url: string; status: number}[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {if (message.type() === 'error') errors.push(message.text())})
    page.on('response', response => {if (response.status() >= 400) badResponses.push({url: response.url(), status: response.status()})})
    try {
      const requests = e.requests.length
      await page.goto(site.observation.url)
      await page.getByLabel('Food', {exact: true}).fill(food)
      await page.getByLabel('Calories', {exact: true}).fill('237')
      await page.getByRole('button', {name: 'Add', exact: true}).click()
      await page.getByText(food, {exact: true}).waitFor({timeout: 30000})
      assert.match(await page.locator('body').innerText(), /237/)
      await page.reload()
      await page.getByText(food, {exact: true}).waitFor({timeout: 30000})
      const before = await page.locator('body').innerText()
      await page.screenshot({path: join(e.path, 'web.png'), fullPage: true})
      assert.equal(e.requests.length, requests, 'Manual entry and reload must not invoke models')
      // A new browser context and restarted host cannot reuse browser-local state.
      await e.close(); await e.open()
      const restored = (await services()).find(item => item.id === site.id)
      assert.equal(restored?.status, 'running')
      const fresh = await browser.newPage()
      await fresh.goto(restored!.observation.url!)
      await fresh.getByText(food, {exact: true}).waitFor({timeout: 30000})
      assert.match(await fresh.locator('body').innerText(), /237/)
      assert.equal(e.requests.length, requests, 'Restarting and viewing must not invoke models')
      assert.deepEqual(errors, []); assert.deepEqual(badResponses, [])
      return {serviceId: site.id, retainedCase: replay ?? null, beforeRestart: before, afterRestart: await fresh.locator('body').innerText(), errors, badResponses}
    } finally { await browser.close() }
  },
  async selection(e) {
    await e.ask('developer', `Create a deterministic JavaScript routine named notebook with the display title Personal Notebook. It accepts a string and returns "V1: " followed by the uppercase input. Make notebook the composition entry. No conversation, models, external tools, files or shared state in this deliverable. Build, install and test it with "hello", then select the final installation for use. No extra features.`)
    await e.client.refreshAgents()
    const first = e.client.snapshot().agents!.find(agent => agent.name === 'notebook')!
    assert.equal(first.title, 'Personal Notebook')
    assert.ok(first.selection)
    const instance = await e.api.startAgent(first.id, 'first-notebook', AbortSignal.timeout(5000), 'hello')
    const target = e.machine.inspect(instance).target.id
    await e.ask('developer', `Update the notebook you just created: change only its prefix from "V1: " to "V2: ". Preserve its name, title, string interface and exports. Test "hello" again. Replace the existing selection; do not create another independent notebook.`)
    await e.client.refreshAgents()
    const entries = e.client.snapshot().agents!.filter(agent => agent.name === 'notebook')
    assert.equal(entries.length, 1)
    const second = entries[0]!
    assert.equal(second.id, first.id)
    assert.equal(second.title, first.title)
    assert.notEqual(second.target, first.target)
    assert.equal(e.machine.inspect(instance).target.id, target)
    assert.equal((await e.run('notebook', 'hello')).value, 'V2: HELLO')
    const next = await e.api.startAgent(second.id, 'second-notebook', AbortSignal.timeout(5000), 'hello')
    assert.notEqual(next, instance)
    assert.equal(e.machine.inspect(next).target.id, second.target)
    await e.client.removeAgent(second.id)
    await e.client.selectInstance(instance)
    assert.equal(e.client.snapshot().instanceId, instance)
    assert.ok(!e.client.snapshot().agents!.some(agent => agent.id === first.id))
    return {first: first.selection!, second: second.selection!, instance, target}
  },
  async feedback(e) {
    await e.ask('developer', `Create a conversational agent reviewer and a public review_work export for testing.
review_work is a JavaScript composition with object input {goal: string, candidate: string}. First call a separate classification routine review_check on the supplied candidate. On rejection, call another model routine review_draft with goal, candidate and problems, then check again. Allow at most three checks; after the third rejection return done:false without another draft. Output is {done:boolean, candidate:string, problems:string[], attempts:integer}; attempts counts completed checks, including the initial check, not draft calls. Exhaustion means three checks, two drafts, attempts=3. The checker uses Jev classification with a choice question named completion: complete or incomplete, and object output. The coordinator derives done from that choice and supplies feedback about unmet requirements to the draft. Preserve failed child outcomes as failures. The reviewer conversation uses this composition, passing an empty candidate when none was supplied. Generation uses MiniMax M3 from the catalog; classification uses Jev. No external tools. Build, install and test an achievable goal: return exactly READY, starting with candidate WRONG. If a goal requires unavailable facts, the worker must briefly identify the missing evidence without inventing it, and the checker must classify it incomplete.`)
    const source = await e.source('review_work')
    const coordinator = source.routines.find(r => r.definition.name === 'review_work')!
    assert.ok('language' in coordinator && coordinator.language === 'javascript')
    const failure = await e.verifyFailure('review_work', {goal:'Return READY.',candidate:'Wrong'})
    const accepted = await e.run('review_work', { goal: 'Return exactly the text READY and nothing else.', candidate: 'This is an unrelated draft.' })
    assert.equal(accepted.value.done, true)
    assert.equal(accepted.value.candidate.trim(), 'READY')
    const checks = e.tree(accepted.id).filter(item => item.target.definition.name === 'review_check')
    assert.ok(checks.length >= 2 && checks.length <= 3, 'Must observe rejection followed by a recheck')
    // Inspect the called contract: the author may package the checker in an
    // imported library instead of placing every routine in one composition.
    assert.equal(checks[0]!.target.definition.output?.type, 'object')
    assert.equal((checks[0]!.outcome!.content as {completion: string}).completion, 'incomplete')
    assert.equal((checks.at(-1)!.outcome!.content as {completion: string}).completion, 'complete')
    for (const check of checks) assert.ok(check.calls.some(call => call.target?.id === 'openrouter-jev'), 'The checker must invoke the classification connection')
    const drafts = e.tree(accepted.id).filter(item => item.target.definition.name === 'review_draft')
    const feedback = await e.machine.value(drafts[0]!.input!)
    assert.match(JSON.stringify(feedback), /READY/)
    assert.ok(JSON.stringify(feedback).includes('problems'), 'Feedback must reach the worker')
    const refused = await e.run('review_work', {
      goal: 'Verify the current temperature in my room using a physical thermometer and include the measured numeric result. No measurement or sensor data has been provided. Do not invent readings. An explanation that a measurement is unavailable does not fulfill this goal: leave it unmet until a genuine measured result exists.',
      candidate: 'No measurement is available.',
    })
    assert.equal(refused.value.done, false)
    assert.equal(refused.value.attempts, 3)
    assert.ok(refused.value.problems.length)
    assert.equal(e.tree(refused.id).filter(item => item.target.definition.name === 'review_check').length, 3)
    assert.equal(e.tree(refused.id).filter(item => item.target.definition.name === 'review_draft').length, 2)
    const conversation = await e.ask('reviewer', 'Return exactly READY. Initial candidate: wrong answer.')
    assert.ok(e.tree(conversation.id).some(item => item.target.definition.name === 'review_work'))
    return { accepted: accepted.value, exhausted: refused.value, failure, conversation: conversation.text }
  },
  async reuse(e) {
    await e.ask('developer', `Create and install a library exporting the JavaScript routine normalize_title: string input, string output; trim, collapse whitespace to one space, uppercase, and prefix "V1: ". This library has no entry.
Then create TWO independent agents importing normalize_title from that installed library:
1. incident_label: a finite JavaScript entry, string input -> imported routine -> its string result.
2. incident_report: a finite JavaScript entry with string input. Obtain title through the import, then issue two separate model routines named exactly impact and action IN PARALLEL in one step.calls batch. Each takes the original incident description and returns text about its impact or required actions. Collect output {title:string, impact:string, action:string}. Match results to branches using calls, not completion order. Propagate errors.
Both models use MiniMax M3 from the catalog. No external tools. Build, install and test both agents. Use the exact public export names incident_label and incident_report.`)
    const label = e.installed('incident_label'), report = e.installed('incident_report')
    const labelSource = await e.source('incident_label'), reportSource = await e.source('incident_report')
    const dependency = labelSource.definition.imports?.find(item => item.export === 'normalize_title')?.composition.$ref
    assert.ok(dependency, 'Label must import the installed library')
    assert.equal(reportSource.definition.imports?.find(item => item.export === 'normalize_title')?.composition.$ref, dependency)
    assert.equal((await e.run('incident_label', '  db   DOWN  ')).value, 'V1: DB DOWN')
    const before = e.requests.length
    const result = await e.run('incident_report', 'Database unavailable for 12 minutes; checkout requests fail. Restore the database and verify checkout.')
    assert.match(result.value.title, /^V1: /)
    assert.ok(typeof result.value.impact === 'string' && result.value.impact.length > 10)
    assert.ok(typeof result.value.action === 'string' && result.value.action.length > 10)
    const calls = e.tree(result.id).flatMap(item => item.calls).filter(call => ['impact', 'action'].includes(call.target?.definition.name ?? ''))
    assert.equal(calls.length, 2)
    for (const call of calls) assert.equal(result.value[call.target!.definition.name], call.outcome!.content,
      'The join must preserve the branch identity and exact returned value')
    const intervals = e.requests.slice(before).filter(request => !request.stream)
    assert.equal(intervals.length, 2)
    assert.ok(intervals[0]!.start < intervals[1]!.end! && intervals[1]!.start < intervals[0]!.end!, 'Both real model calls must overlap')
    await e.ask('developer', 'Now install a new revision of ONLY the normalize_title library: prefix V2: instead of V1:, keeping the other rules. Do not rebuild or reinstall incident_label or incident_report; their existing imports must remain pinned.')
    assert.equal(e.installed('incident_label').root, label.root)
    assert.equal(e.installed('incident_report').root, report.root)
    assert.equal((await e.run('normalize_title', '  db   DOWN  ')).value, 'V2: DB DOWN')
    assert.equal((await e.run('incident_label', '  db   DOWN  ')).value, 'V1: DB DOWN')
    return { result: result.value, sharedComposition: dependency, overlappingRequests: intervals, oldConsumer: label.root }
  },
  async resources(e) {
    const blob = Buffer.from(JSON.stringify({ prices: { tea: 125, coffee: 240 }, shipping: 50 })).toString('base64')
    await e.ask('developer', `Create a conversational quote_agent that calculates order prices from bundled data.
Package resource file:///catalog.json, MIME application/json, base64 blob: ${blob}
Its content is prices tea=125, coffee=240, shipping=50; all amounts are integer cents.
A finite code routine calculate_quote takes {items:[{sku:string,quantity:integer}]} and reads this resource through read_resource. Validate positive integer quantity and known sku; calculate subtotal, shipping and total with JavaScript. Declare and return the strict object {subtotal:integer,shipping:integer,total:integer}.
Create an instruction definition catalog_guide (no model or language), tools:[calculate_quote], explaining calculator usage.
The conversation entry quote_agent initially declares ONLY tools:[load]. Use [[catalog_guide]] in its instructions so the builder renders the address. The agent loads this definition with load, then calls the supplied interface in a later call. Do not invent an address or declare calculate_quote directly in the entry's tools. If quantity is missing, ask for it without calculating. Return exactly JSON with the three amounts, without Markdown. Never calculate prices with the model. No external Tools or network resources. Use MiniMax M3. Build, install and test.`)
    const source = await e.source('quote_agent')
    const entry = source.routines.find(item => item.definition.name === 'quote_agent')!
    assert.deepEqual(entry.tools, ['load'])
    assert.ok(source.definition.resources)
    const question = await e.ask('quote_agent', 'I want to order tea; I have not chosen the quantity yet.')
    assert.equal(e.tree(question.id).filter(item => item.target.definition.name === 'calculate_quote').length, 0,
      'No guessed quantity or premature calculation')
    assert.match(question.text as string, /how many|quantity/i)
    const first = await e.ask('quote_agent', 'Calculate 2 tea and 3 coffee. JSON only.')
    const expected = { subtotal: 970, shipping: 50, total: 1020 }
    assert.deepEqual(JSON.parse(first.text as string), expected)
    const calculation = e.tree(first.id).find(item => item.target.definition.name === 'calculate_quote')
    assert.ok(calculation, 'The loaded code must execute')
    assert.deepEqual(calculation.outcome?.content, expected)
    assert.ok(e.machine.inspect(first.id).calls.some(call => call.target?.definition.name === 'load'))
    const revision = e.machine.revision, count = e.requests.length, identity = e.machine.id
    await e.close()
    await e.open()
    assert.equal(e.machine.id, identity)
    assert.equal(e.machine.revision, revision, 'Reopening must not rewrite or duplicate work')
    assert.equal(e.requests.length, count, 'Reopening must not invoke a model')
    const second = await e.ask('quote_agent', 'Now a new separate order: 1 tea. JSON only.')
    assert.equal(second.id, first.id, 'Continue the retained conversation')
    assert.deepEqual(JSON.parse(second.text as string), { subtotal: 125, shipping: 50, total: 175 })
    return { first: first.text, afterReopen: second.text, executionId: first.id }
  },
}

const reports: Json[] = []
for (const [name, scenario] of Object.entries(scenarios)) {
  if (selected && name !== selected) continue
  const evaluation = new Evaluation(name)
  let result: Record<string, Json> = { name, status: 'failed' }
  try {
    await evaluation.open()
    result = { name, status: 'passed', evidence: await scenario(evaluation) }
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
    process.exitCode = 1
  } finally {
    if (evaluation.machine?.available) await evaluation.save()
    await evaluation.close()
    result.requests = evaluation.requests as unknown as Json
    reports.push(result)
    writeFileSync(join(directory, 'report.json'), JSON.stringify(reports, null, 2))
    console.log(JSON.stringify({ case: name, status: result.status, requests: evaluation.requests.length, error: result.error }))
  }
}
