import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {promisify} from 'node:util'
import type {Locator} from '../../clients/app/node_modules/playwright-core/index.js'
import type {DesktopSession} from '../windows/session.ts'
import type {MessageRecord} from '../../server/protocol.ts'
import {readHarnesses, type HarnessCandidateView, type HarnessSnapshot} from '../../server/harnesses.ts'
import {allAgents, history} from '../../tests/fixtures/client-navigation.ts'
import {isObject} from '../../utils/object.ts'

// The owner's coding-agent journey (2026-10-16): a person adds the coding
// agents already on their computer from "Available on your computer", with
// their existing sign-in, has each do a small multi-step coding task in the
// working folder while answering its permission requests in Berry, and
// continues the same conversation with a follow-up and after a reload. The
// project and its tests are checked here, in the trial workspace, never from
// the agent's own words.

type CodingAgent = Readonly<{id: 'claude' | 'codex'; title: string}>
const agents: readonly CodingAgent[] = [{id: 'claude', title: 'Claude Code'}, {id: 'codex', title: 'Codex'}]
// Each agent works in its own folder of the one trial workspace.
const folder = (agent: CodingAgent) => `${agent.id}-word-count`
// `phrase` finds the request in the conversation.
const requests = (agent: CodingAgent) => ({
  task: {phrase: 'returning the number of words in a text',
    text: `In the working folder, create a small Node.js project in a new folder named ${folder(agent)}: a package.json, an index.js that exports a function countWords(text) returning the number of words in a text (punctuation and extra spaces are not words), and a test file index.test.js that checks a few cases with Node's built-in test runner. Make npm test run the tests, then run them and tell me the result.`},
  followUp: {phrase: 'explains what countWords does',
    text: 'Now add a README.md to that project that explains what countWords does, with a short usage example. Then run the tests again and tell me the result.'},
  reload: {phrase: 'return 0 for null or undefined',
    text: 'One more change: make countWords return 0 for null or undefined instead of failing, add a test for that, then run the tests again and tell me the result.'},
})
// What the person asked countWords to do, checked by calling it.
const words: readonly (readonly [string, number])[] = [['', 0], ['   ', 0], ['hello', 1], ['Hello,  world!', 2], [' one two  three ', 3], ['one\ttwo\nthree', 3], ['Wait - what?', 2]]
const probe = "const {pathToFileURL} = await import('node:url'); const loaded = await import(pathToFileURL(process.argv[1]).href); const count = [loaded.countWords, loaded.default?.countWords, loaded.default].find(value => typeof value === 'function'); console.log(JSON.stringify(JSON.parse(process.argv[2]).map(input => {try {return {value: count(input === '(undefined)' ? undefined : input)}} catch (error) {return {error: String(error?.message ?? error)}}})))"
// One request may take a real agent several minutes; a stuck one must not take the other agent's time.
const turnLimitMs = 12 * 60000

type Command = {code: number | null; stdout: string; stderr: string}
type Tests = Command & {script: string | null; tests: number | null; pass: number | null; fail: number | null}
type Project = {directory: string; files: Record<string, {bytes: number; text: string} | null>; counts: readonly unknown[] | null; tests: Tests | null}
type Permission = {index: number; atMs: number; request: string; options: readonly string[]}
type Turn = {name: string; request: string; sentAt: number | null; firstOutputMs: number | null; durationMs: number | null; completed: boolean
  reply: string; permissions: Permission[]; project: Project | null; history?: {shown: boolean; requests: number}; checks: Record<string, boolean>}
type Ledger = {presented: number; allowed: number; cancelled: number; signIn: number; questions: number; sessions: string[]; failedSessions: string[]}
// A section that did not run because its agent was not added is null.
type Run = {id: string; title: string; sections: Record<string, boolean | null>
  discovery: {candidates: readonly HarnessCandidateView[]; unavailable: readonly string[]; incomplete: boolean} | null
  candidate: HarnessCandidateView | null; review: string | null; workingFolder: string | null; agent: string | null; instance: string | null
  openedMs: number | null; turns: Turn[]; ledger: Ledger | null; failed: string[]}

const execute = promisify(execFile)
const clip = (text: string, size = 20000) => text.length > size ? text.slice(0, size) + '\n[clipped]' : text
const summary = (output: string, name: string) => {
  const found = new RegExp(`^(?:#|ℹ)\\s*${name}\\s+(\\d+)\\s*$`, 'm').exec(output)?.[1]
  return found === undefined ? null : Number(found)
}

export default async function run(session: DesktopSession) {
  const {page, expect, signal} = session
  await session.connectLocal()
  // The agents are known once the machine finished initializing, not when its transport answers.
  await session.ready()
  await page.setViewportSize({width: 1280, height: 860})
  const composer = page.getByRole('textbox', {name: 'Message', exact: true})
  const visible = (locator: Locator) => locator.filter({visible: true})
  const allowOnce = visible(page.getByRole('radio', {name: /^Allow once: /, disabled: false}))
  const unanswered = visible(page.getByRole('button', {name: 'Answer question', exact: true}))
  const signIn = visible(page.getByTestId('interaction-request').filter({hasText: /Sign in to /}))
  const refusal = visible(page.getByTestId('discovered-agents').getByRole('alert'))
  // Every section starts on Agents after a reload, whatever the section before it did.
  const section = session.sections(async () => {
    await page.setViewportSize({width: 1280, height: 860})
    await page.reload()
    await allAgents(page)
    await expect(page.getByText('All agents', {exact: true}).first()).toBeVisible()
  })
  const used = new Set<string>()
  const step = <T>(agent: CodingAgent, action: string, body: () => Promise<T>) => {
    let name = `${agent.title}: ${action}`
    for (let n = 2; used.has(name); n++) name = `${agent.title}: ${action} (${n})`
    used.add(name)
    return session.step(name, body)
  }
  const poll = async <T>(failure: string, ms: number, read: () => Promise<T | undefined>): Promise<T> => {
    const until = Date.now() + ms
    for (;;) {
      const value = await read()
      if (value !== undefined) return value
      if (Date.now() >= until) throw new Error(failure)
      await delay(1000, undefined, {signal})
    }
  }
  const item = async (instance: string) => {
    const found = (await session.api.instances(signal)).find(entry => entry.id === instance)
    assert.ok(found, 'The conversation disappeared')
    return found
  }
  const port = async (execution: string, after: number) => {
    const records: MessageRecord[] = []
    for (let cursor = after; ;) {
      const read = await session.api.read(execution, cursor, signal)
      records.push(...read.records)
      if (!read.more || read.cursor <= cursor) return records
      cursor = read.cursor
    }
  }
  // What the conversation showed the person: its committed answer text and any notice.
  const shown = (records: readonly MessageRecord[]) => {
    const reply: string[] = [], notices: string[] = []
    for (const record of records) {
      if (record.direction !== 'output' || !isObject(record.content)) continue
      const {type, response, notice} = record.content
      if (type === 'response.completed' && isObject(response) && typeof response.content === 'string') reply.push(response.content)
      if (type === 'conversation.settings' && typeof notice === 'string') notices.push(notice)
    }
    return {reply: reply.join('\n\n'), notices}
  }
  const harnesses = async () => readHarnesses(await session.api.resource('harnesses', signal))
  const signedIn = async (agent: CodingAgent) => {
    if (await signIn.count()) throw new Error(`${agent.title} asked to sign in through Berry instead of using its existing sign-in`)
  }
  // The discovered-agent card reports a failed review or addition, with its details opened.
  const refused = async (what: string) => {
    if (!await refusal.count()) return
    const details = refusal.first().getByRole('button', {name: 'Details', exact: true})
    if (await details.count()) await details.click()
    throw new Error(`${what}: ${(await refusal.first().innerText()).replace(/\s+/g, ' ').trim()}`)
  }

  const node = async (args: readonly string[], cwd: string): Promise<Command> => {
    try {
      const {stdout, stderr} = await execute(process.execPath, [...args], {cwd, encoding: 'utf8', timeout: 120000, maxBuffer: 4194304, windowsHide: true, signal})
      return {code: 0, stdout, stderr}
    } catch (error) {
      signal.throwIfAborted()
      const failed = error as {code?: unknown; stdout?: unknown; stderr?: unknown; message?: unknown}
      return {code: typeof failed.code === 'number' ? failed.code : null, stdout: String(failed.stdout ?? ''), stderr: String(failed.stderr || failed.message || '')}
    }
  }
  // The project as it is in the trial workspace: its files, what countWords
  // returns when called here, and its tests run here as `npm test` would run them.
  const inspect = async (agent: CodingAgent): Promise<Project> => {
    const directory = join(session.workspace, folder(agent)), files: Project['files'] = {}
    for (const name of ['package.json', 'index.js', 'index.test.js', 'README.md']) {
      const bytes = await readFile(join(directory, name)).catch(() => undefined)
      files[name] = bytes ? {bytes: bytes.length, text: clip(bytes.toString('utf8'))} : null
    }
    let counts: readonly unknown[] | null = null
    if (files['index.js']) {
      const result = await node(['--input-type=module', '-e', probe, join(directory, 'index.js'), JSON.stringify([...words.map(([text]) => text), null, '(undefined)'])], directory)
      try {counts = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '') as unknown[]}
      catch {counts = [{error: clip(result.stderr || result.stdout, 4000)}]}
    }
    let tests: Tests | null = null
    if (files['package.json']) {
      let script: unknown
      try {script = (JSON.parse(files['package.json'].text) as {scripts?: {test?: unknown}}).scripts?.test} catch {script = undefined}
      const command = typeof script === 'string' ? script.trim().split(/\s+/).map(part => part.replace(/^(['"])(.*)\1$/, '$2')) : []
      const result = command[0] === 'node' ? await node(command.slice(1), directory)
        : {code: null, stdout: '', stderr: `The test script is not a node command: ${JSON.stringify(script ?? null)}`}
      const output = result.stdout + '\n' + result.stderr
      tests = {script: typeof script === 'string' ? script : null, code: result.code, stdout: clip(result.stdout), stderr: clip(result.stderr),
        tests: summary(output, 'tests'), pass: summary(output, 'pass'), fail: summary(output, 'fail')}
    }
    return {directory, files, counts, tests}
  }
  const value = (project: Project | null, index: number) => {
    const result = project?.counts?.[index]
    return isObject(result) ? result.value : undefined
  }
  const counted = (project: Project | null) => words.every(([, expected], index) => value(project, index) === expected)
  const passing = (project: Project | null) => {
    const tests = project?.tests
    return !!tests && tests.code === 0 && tests.fail === 0 && tests.tests !== null && tests.tests >= 3 && tests.pass === tests.tests
  }
  const reported = (turn: Turn) => /\b(?:pass(?:es|ed|ing)?|succeed(?:s|ed)?)\b|✔|✓/i.test(turn.reply)
  const meets = (agent: CodingAgent, turn: Turn) => {
    const missing = Object.entries(turn.checks).filter(([, met]) => !met).map(([check]) => check)
    assert.equal(missing.length, 0, `${agent.title}, ${turn.name}: ${missing.join('; ')}`)
  }

  // Adding an agent the way a person does: Agents, find it under "Available on
  // your computer", review it and add it, which opens its conversation.
  const add = async (agent: CodingAgent, run: Run) => {
    await step(agent, 'open Agents', async () => {
      await allAgents(page)
      await expect(page.getByText('All agents', {exact: true}).first()).toBeVisible()
    })
    const snapshot: HarnessSnapshot = await poll('Berry did not finish looking for agents on this computer within 90 seconds', 90000, async () => {
      const value = await harnesses()
      return value.attemptedAt !== null && !value.scanning ? value : undefined
    })
    run.discovery = {candidates: snapshot.candidates, unavailable: snapshot.unavailable, incomplete: snapshot.incomplete}
    const found = snapshot.candidates.filter(item => item.title === agent.title && !item.installed)
    // The person's own Windows installation comes first; another location of this computer otherwise.
    const candidate = found.find(item => item.location === 'Windows') ?? found[0]
    if (!candidate) {
      const seen = snapshot.candidates.map(item => `${item.title} (${item.location})`)
      throw new Error(`${agent.title} is not discovered on this computer: Berry found ${seen.length ? seen.join(', ') : 'no coding agents'}`
        + (snapshot.unavailable.length ? `; it could not look in ${snapshot.unavailable.join(', ')}` : '') + (snapshot.incomplete ? '; its search was incomplete' : '') + '.')
    }
    run.candidate = candidate
    const offer = page.getByRole('button', {name: `Add ${agent.title} from ${candidate.location}`, exact: true})
    const confirm = page.getByRole('button', {name: `Add and open ${agent.title}`, exact: true})
    await step(agent, 'find it under Available on your computer', async () => {
      await expect(page.getByText('Available on your computer', {exact: true})).toBeVisible({timeout: 60000})
      await offer.scrollIntoViewIfNeeded()
      await expect(offer).toBeEnabled()
    })
    await step(agent, 'review adding it', async () => {
      await offer.click()
      await expect.poll(async () => await visible(confirm).count() + await refusal.count(), {timeout: 60000}).toBeGreaterThan(0)
      await refused(`Berry could not review ${agent.title}`)
      await expect(confirm).toBeEnabled()
      await expect(page.getByText('Working folder', {exact: true})).toBeVisible()
      run.review = clip(await page.getByTestId('discovered-agents').innerText(), 8000)
      const lines = run.review.split('\n').map(line => line.trim()).filter(Boolean), at = lines.indexOf('Working folder')
      run.workingFolder = at < 0 ? null : lines[at + 1] ?? null
    })
    await step(agent, 'add and open it', async () => {
      const started = Date.now()
      await confirm.click()
      run.agent = await poll(`${agent.title} was not added within 2 minutes`, 120000, async () => {
        await refused(`Berry could not add ${agent.title}`)
        return (await harnesses()).candidates.find(item => item.id === candidate.id)?.installed
      })
      const next = visible(page.getByRole('button', {name: /^(?:Open conversation|Apply and open)$/}))
      await expect.poll(async () => await visible(composer).count() + await next.count(), {timeout: 180000}).toBeGreaterThan(0)
      if (await next.count()) await next.first().click()
      await expect(composer).toBeEditable({timeout: 180000})
      // Adding can reopen the machine; join its current connection.
      await session.attachLocal()
      await session.ready()
      const instance = run.instance = await poll(`${agent.title}'s conversation did not open within 2 minutes`, 120000, async () =>
        (await session.api.instances(signal)).find(entry => entry.agentId === run.agent)?.id)
      // Opening starts the agent without a prompt; it is ready when the conversation waits for the person.
      await poll(`${agent.title} was not ready within 3 minutes of opening its conversation`, 180000, async () => {
        await signedIn(agent)
        const current = await item(instance)
        if (current.status !== 'idle') return undefined
        const {notices} = shown(await port(current.executionId, 0))
        if (notices.length) throw new Error(`${agent.title} could not start: ${notices.at(-1)}`)
        return current
      })
      run.openedMs = Date.now() - started
    })
  }

  // The existing conversation, as a person returns to it from Agents.
  const open = (agent: CodingAgent, run: Run) => step(agent, 'open its conversation', async () => {
    await allAgents(page)
    await page.getByTestId('agent-' + run.agent).getByRole('button', {name: `Open ${agent.title}`, exact: true}).click()
    await expect(composer).toBeEditable({timeout: 60000})
    const opened = (await session.api.instances(signal)).filter(entry => entry.agentId === run.agent).map(entry => entry.id)
    assert.deepEqual(opened, [run.instance], `Agents opened another ${agent.title} conversation instead of the existing one`)
  })

  // One request as a person makes it: type, send, watch the work after 30
  // seconds and 2 minutes, allow each permission request the agent raises,
  // and read the reply once the agent is done.
  const ask = async (agent: CodingAgent, run: Run, name: string, request: Readonly<{phrase: string; text: string}>): Promise<Turn> => {
    const turn: Turn = {name, request: request.text, sentAt: null, firstOutputMs: null, durationMs: null, completed: false, reply: '', permissions: [], project: null, checks: {}}
    run.turns.push(turn)
    const instance = run.instance!, {executionId} = await item(instance)
    const mark = (await session.api.status(executionId, signal)).portCursor
    await step(agent, `type the ${name}`, async () => {
      await composer.fill(request.text)
      await expect(composer).toHaveValue(request.text)
    })
    let sent = 0
    await step(agent, `send the ${name}`, async () => {
      // An interrupted conversation keeps the draft and offers a fresh agent session instead of sending.
      if (await visible(page.getByRole('button', {name: 'Continue here', exact: true})).count())
        throw new Error(`${agent.title}'s conversation was interrupted and offers to continue with a fresh agent session`)
      await page.getByRole('button', {name: 'Send', exact: true}).click()
      sent = turn.sentAt = Date.now()
      await poll(`Berry did not deliver the ${name} to ${agent.title} within a minute`, 60000, async () => (await port(executionId, mark))
        .some(record => record.direction === 'input' && JSON.stringify(record.content).includes(request.phrase)) ? true : undefined)
    })
    const limit = sent + turnLimitMs
    const observe = async () => {
      await signedIn(agent)
      const current = await item(instance)
      if (current.outcome) throw new Error(`${agent.title}'s conversation ended: ${current.outcome.status}`)
      if (await allowOnce.count() || await unanswered.count()) return 'permission' as const
      if (current.status !== 'idle') return undefined
      const {reply, notices} = shown(await port(current.executionId, mark))
      if (notices.length) throw new Error(`${agent.title}: ${notices.at(-1)}`)
      return reply ? 'done' as const : undefined
    }
    const until = async (deadline: number) => {
      for (;;) {
        const seen = await observe()
        if (seen) return seen
        if (Date.now() >= deadline) {
          if (deadline >= limit) throw new Error(`${agent.title} did not finish the ${name} within ${turnLimitMs / 60000} minutes`)
          return undefined
        }
        await delay(1500, undefined, {signal})
      }
    }
    const allow = () => step(agent, `allow permission request ${turn.permissions.length + 1} of the ${name}`, async () => {
      if (await unanswered.count()) await unanswered.last().click()
      const choice = allowOnce.last()
      await choice.waitFor({timeout: 15000}).catch(() => {throw new Error(`${agent.title} asked something that is not a permission request`)})
      const card = choice.locator('xpath=ancestor::*[contains(., "Native harness permission") or contains(., "Review native operation")][1]')
      turn.permissions.push({index: turn.permissions.length + 1, atMs: Date.now() - sent, request: clip(await card.innerText({timeout: 5000}).catch(() => ''), 8000),
        options: await card.getByRole('radio').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label') ?? ''))})
      await choice.click()
      await visible(page.getByRole('button', {name: /^Send answers?$/, disabled: false})).last().click()
      await expect(allowOnce).toHaveCount(0, {timeout: 30000})
    })
    const watches = [{at: sent + 30000, action: `watch the ${name} for 30 seconds`}, {at: sent + 120000, action: `watch the ${name} for 2 minutes`}]
    for (let seen = await observe(); seen !== 'done';) {
      if (seen === 'permission') {
        await allow()
        seen = await observe()
        continue
      }
      // A screen the work already passed is not recorded again.
      while (watches[0] && watches[0].at <= Date.now()) watches.shift()
      const watch = watches.shift()
      seen = await step(agent, watch?.action ?? (turn.permissions.length ? `wait for the ${name} after permission request ${turn.permissions.length}`
        : `wait until the ${name} is done`), () => until(watch?.at ?? limit))
    }
    turn.durationMs = Date.now() - sent
    const records = await port(executionId, mark)
    const first = records.find(record => record.direction === 'output' && (typeof record.content === 'string'
      || isObject(record.content) && record.content.type === 'response.completed'))
    turn.firstOutputMs = first ? first.at - sent : null
    turn.reply = clip(shown(records).reply)
    turn.completed = true
    await step(agent, `read the reply to the ${name}`, async () => {
      const latest = visible(page.getByRole('button', {name: 'Latest messages', exact: true}))
      if (await latest.count()) await latest.click()
    })
    return turn
  }

  // Native activity as Berry recorded it: permission requests it presented and
  // the answers sent back, sign-in, other questions, and the agent sessions used.
  const ledger = async (instance: string): Promise<Ledger> => {
    const {calls} = await session.api.calls(instance, signal, 'instances')
    const result: Ledger = {presented: 0, allowed: 0, cancelled: 0, signIn: 0, questions: 0, sessions: [], failedSessions: []}
    for (const [offset, call] of calls.entries()) {
      const name = call.name ?? ''
      // A declined permission or an interrupted turn cancels the native operation.
      if (name === 'machine.call.cancel') result.cancelled++
      if (!['machine.user.request', 'machine.user.terminal', 'machine.call.send'].includes(name) && !name.endsWith('.session')) continue
      if (name.endsWith('.session') && (call.status === 'running' || call.status === 'pending')) continue
      const details = await session.api.callDetails(instance, offset, call.id, signal, 'instances')
      const args = isObject(details.args) ? details.args : {}
      if (name === 'machine.user.terminal') result.signIn++
      else if (name === 'machine.user.request') {
        if (typeof args.question === 'string' && args.question.startsWith('Native harness permission') || args.title === 'Review native operation') result.presented++
        else if (typeof args.title === 'string' && args.title.startsWith('Sign in to ')) result.signIn++
        else result.questions++
      } else if (name === 'machine.call.send') {
        if (isObject(args.content) && args.content.type === 'acp.permission') result.allowed++
      } else if (details.status !== 'completed') result.failedSessions.push(`${name}: ${details.status}`)
      else {
        const outcome: unknown = details.outcome, content = isObject(outcome) && isObject(outcome.content) ? outcome.content : {}
        if (typeof content.session === 'string' && !result.sessions.includes(content.session)) result.sessions.push(content.session)
      }
    }
    return result
  }

  const runs: Run[] = []
  for (const agent of agents) {
    const run: Run = {id: agent.id, title: agent.title, sections: {}, discovery: null, candidate: null, review: null, workingFolder: null,
      agent: null, instance: null, openedMs: null, turns: [], ledger: null, failed: []}
    runs.push(run)
    const asked = requests(agent)
    const names = {add: `Add ${agent.title}`, task: `${agent.title}: a coding task`, followUp: `${agent.title}: a follow-up`, reload: `${agent.title}: after a reload`}
    for (const name of Object.values(names)) run.sections[name] = null
    run.sections[names.add] = await section(names.add, () => add(agent, run))
    // The later sections each need only the added conversation.
    if (run.instance) {
      run.sections[names.task] = await section(names.task, async () => {
        await open(agent, run)
        const turn = await ask(agent, run, 'coding task', asked.task)
        const project = turn.project = await inspect(agent)
        turn.checks = {'the project files exist': ['package.json', 'index.js', 'index.test.js'].every(name => project.files[name]),
          'the tests use Node\'s built-in test runner': /node:test/.test(project.files['index.test.js']?.text ?? ''),
          'npm test runs the tests with Node': /^node\s.*--test/.test(project.tests?.script?.trim() ?? ''),
          'countWords counts words as asked': counted(project), 'the tests pass when run here': passing(project), 'the reply reports the test result': reported(turn)}
        meets(agent, turn)
      })
      run.sections[names.followUp] = await section(names.followUp, async () => {
        await open(agent, run)
        const turn = await ask(agent, run, 'follow-up', asked.followUp)
        const project = turn.project = await inspect(agent)
        turn.checks = {'README.md describes countWords with an example': /countWords\s*\(/.test(project.files['README.md']?.text ?? ''),
          'countWords counts words as asked': counted(project), 'the tests pass when run here': passing(project), 'the reply reports the test result': reported(turn)}
        meets(agent, turn)
      })
      run.sections[names.reload] = await section(names.reload, async () => {
        const instance = run.instance!
        await step(agent, 'reload the app', async () => {
          await page.reload()
          await expect(page.getByTestId('taskbar')).toBeVisible({timeout: 60000})
        })
        await step(agent, 'open History', () => history(page))
        const current = await item(instance)
        await step(agent, 'reopen its conversation from History', async () => {
          await page.getByTestId('instance-' + instance).getByRole('button', {name: `Open instance of ${current.title ?? current.name}`, exact: true}).click()
          await expect(composer).toBeEditable({timeout: 60000})
        })
        // The latest request before the reload is on screen; every earlier one is in the conversation.
        const earlier = [asked.task, asked.followUp].filter(request => run.turns.some(turn => turn.request === request.text && turn.sentAt !== null))
        const inputs = (await port(current.executionId, 0)).filter(record => record.direction === 'input').map(record => JSON.stringify(record.content))
        let visibleHistory = false
        await step(agent, 'see the earlier conversation', async () => {
          const latest = visible(page.getByRole('button', {name: 'Latest messages', exact: true}))
          if (await latest.count()) await latest.click()
          const last = earlier.at(-1)
          if (last) await expect(page.getByText(last.phrase).first()).toBeVisible({timeout: 30000})
          visibleHistory = !!last
        })
        const before = [...run.turns].reverse().map(turn => turn.project?.tests?.tests).find(count => typeof count === 'number') ?? 0
        const turn = await ask(agent, run, 'request after the reload', asked.reload)
        turn.history = {shown: visibleHistory, requests: earlier.filter(request => inputs.some(input => input.includes(request.phrase))).length}
        const project = turn.project = await inspect(agent)
        turn.checks = {'the earlier conversation is shown after the reload': visibleHistory && turn.history.requests === earlier.length,
          'countWords returns 0 for null and undefined': value(project, words.length) === 0 && value(project, words.length + 1) === 0,
          'countWords counts words as asked': counted(project),
          'a test for null and undefined was added': (project.tests?.tests ?? 0) > before && /null|undefined/.test(project.files['index.test.js']?.text ?? ''),
          'the tests pass when run here': passing(project), 'the reply reports the test result': reported(turn)}
        meets(agent, turn)
      })
      try {run.ledger = await ledger(run.instance)}
      catch (error) {run.failed.push(`its activity could not be read: ${error instanceof Error ? error.message : String(error)}`)}
    }
    const answered = run.turns.reduce((sum, turn) => sum + turn.permissions.length, 0)
    if (run.ledger) {
      if (run.ledger.signIn) run.failed.push('it asked to sign in instead of using its existing sign-in')
      if (run.ledger.presented !== answered || run.ledger.allowed !== answered || run.ledger.cancelled)
        run.failed.push(`Berry presented ${run.ledger.presented} permission requests, the person allowed ${answered} on screen, ${run.ledger.allowed} allowed answers reached the agent and ${run.ledger.cancelled} operations were cancelled`)
      if (run.ledger.failedSessions.length) run.failed.push(`agent session calls did not complete: ${run.ledger.failedSessions.join(', ')}`)
      if (run.ledger.sessions.length > 1) run.failed.push(`the conversation used ${run.ledger.sessions.length} agent sessions instead of continuing one`)
    }
  }
  await session.evidence.json('result', {workspace: session.workspace, agents: runs})
  // `failed` names what went wrong beyond the sections, whose own records say why they failed.
  await session.evidence.json('acceptance', {passed: runs.every(run => Object.values(run.sections).every(Boolean) && !run.failed.length), agents: runs.map(run => ({id: run.id, title: run.title,
    location: run.candidate?.location ?? null, sections: run.sections, failed: run.failed, permissions: run.turns.reduce((sum, turn) => sum + turn.permissions.length, 0),
    sessions: run.ledger?.sessions ?? [], turns: run.turns.map(turn => ({name: turn.name, completed: turn.completed, durationMs: turn.durationMs, checks: turn.checks}))}))})
}
