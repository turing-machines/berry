import {execFile, spawn} from 'node:child_process'
import {closeSync, openSync} from 'node:fs'
import {appendFile, mkdir, open, readFile, readdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {promisify} from 'node:util'
import {EvidenceReader, writeJson} from '../evidence.ts'
import {readSteps} from '../steps.ts'
import type {Dashboard, Trial} from './server.ts'

// Reviewed trials are handed to one Claude Code session, the "Berry UX"
// session of this runs directory. Every handoff resumes it, so it keeps the
// context of earlier fixes; the person opens it with `claude --resume <id>`.
// A handoff covers one or more trials: trials without a model review get one
// first, its findings become open comments of the agent, and one report lists
// every open comment of those scenarios step by step with the screens. The
// session fixes, rebuilds, runs the journeys again into the same runs
// directory and replies to each comment; the reviewer resolves comments on the
// new runs. Handoffs run one at a time and each has a spending limit; automatic
// mode hands off each newly finished run, for a set number of runs. Handoffs
// are appended to `<root>/handoffs.jsonl`; settings live in `<root>/settings.json`.

export type Selection = Readonly<{run: string; trial: string; scenario: string}>
export type Handoff = Readonly<{
  id: string; at: string; mode: 'review' | 'auto'; trials: readonly Selection[]
  status: 'assessing' | 'queued' | 'working' | 'done' | 'failed' | 'empty'
  assessing?: readonly number[]; pid?: number; session?: string; report?: string; summary?: string; costUSD?: number
}>
export type Settings = Readonly<{auto: boolean; remaining: number; limit: number; budgetUSD: number; since: string; session?: string}>
type Start = (command: string, args: readonly string[], options: Readonly<{cwd: string; output: string; log: string; environment: NodeJS.ProcessEnv}>) => number
type Sessions = () => Promise<readonly string[]>

const startProcess: Start = (command, args, options) => {
  const output = openSync(options.output, 'w'), log = openSync(options.log, 'w')
  try {
    const child = spawn(command, args, {cwd: options.cwd, detached: true, stdio: ['ignore', output, log], env: options.environment})
    child.on('error', () => {})
    child.unref()
    if (!child.pid) throw new Error('Could not start ' + command)
    return child.pid
  } finally {closeSync(output); closeSync(log)}
}
const processAlive = (pid: number) => {
  try {process.kill(pid, 0); return true}
  catch (error) {return (error as NodeJS.ErrnoException).code === 'EPERM'}
}
// Sessions Claude Code currently runs, interactive or in the background.
const openSessions: Sessions = async () => {
  const {stdout} = await promisify(execFile)('claude', ['agents', '--json'], {timeout: 30000, maxBuffer: 4194304})
  return (JSON.parse(stdout) as {sessionId?: string}[]).flatMap(item => item.sessionId ? [item.sessionId] : [])
}
const active = new Set(['assessing', 'queued', 'working'])
const defaults: Settings = {auto: false, remaining: 0, limit: 3, budgetUSD: 15, since: ''}
const scenarioName = (path: string) => path.split('/').pop()!.replace(/\.ts$/, '')

export class Iterations {
  readonly #dashboard: Dashboard
  readonly #repository: string
  readonly #url: string
  readonly #start: Start
  readonly #alive: (pid: number) => boolean
  readonly #sessions: Sessions
  #writes: Promise<unknown> = Promise.resolve()
  constructor(dashboard: Dashboard, repository: string, url: string,
    options: Readonly<{start?: Start; alive?: (pid: number) => boolean; sessions?: Sessions}> = {}) {
    this.#dashboard = dashboard; this.#repository = repository; this.#url = url
    this.#start = options.start ?? startProcess; this.#alive = options.alive ?? processAlive; this.#sessions = options.sessions ?? openSessions
  }
  async handoffs(): Promise<(Handoff & {activity?: string | undefined})[]> {
    const text = await readFile(join(this.#dashboard.root, 'handoffs.jsonl'), 'utf8').catch(error => {if (error.code === 'ENOENT') return ''; throw error})
    const handoffs = new Map<string, Handoff>()
    for (const line of text.split('\n').filter(Boolean)) {
      const entry = JSON.parse(line) as Handoff
      handoffs.set(entry.id, {...handoffs.get(entry.id), ...entry})
    }
    return Promise.all([...handoffs.values()].map(async handoff => handoff.status === 'working' ? {...handoff, activity: await this.#activity(handoff)} : handoff))
  }
  #record(entry: Partial<Handoff> & Readonly<{id: string}>): Promise<void> {
    const write = this.#writes.then(() => appendFile(join(this.#dashboard.root, 'handoffs.jsonl'), JSON.stringify(entry) + '\n', {mode: 0o600}))
    this.#writes = write.catch(() => {})
    return write
  }
  async settings(): Promise<Settings> {
    return {...defaults, ...JSON.parse(await readFile(join(this.#dashboard.root, 'settings.json'), 'utf8').catch(() => '{}'))}
  }
  async #save(settings: Settings) {await writeJson(join(this.#dashboard.root, 'settings.json'), settings)}
  async configure(input: unknown): Promise<Settings> {
    const value = (input ?? {}) as Record<string, unknown>, current = await this.settings()
    if (value.auto !== undefined && typeof value.auto !== 'boolean' || value.session !== undefined && value.session !== null
      || value.limit !== undefined && (!Number.isSafeInteger(value.limit) || (value.limit as number) < 1 || (value.limit as number) > 20)
      || value.budgetUSD !== undefined && (typeof value.budgetUSD !== 'number' || value.budgetUSD < 1 || value.budgetUSD > 200)) throw new Error('Invalid settings')
    const limit = (value.limit as number | undefined) ?? current.limit
    const {session, ...rest} = current
    // Turning automatic mode on grants a fresh allowance for runs that finish from now.
    const next: Settings = {...(value.session === null ? rest : current), limit, ...(value.budgetUSD !== undefined ? {budgetUSD: value.budgetUSD as number} : {}),
      ...(value.auto === true && !current.auto ? {auto: true, remaining: limit, since: new Date().toISOString()} : {}),
      ...(value.auto === false ? {auto: false} : {})}
    if (value.session === null && (await this.handoffs()).some(item => item.status === 'working')) throw new Error(`Session ${session} is working`)
    await this.#save(next)
    return next
  }
  // The newest finished trial of every scenario.
  async latest(): Promise<Selection[]> {
    const latest = new Map<string, Trial>()
    for (const run of await this.#dashboard.runs()) for (const trial of await this.#dashboard.trials(run))
      if (trial.status !== 'running' && trial.started > (latest.get(trial.scenario)?.started ?? '')) latest.set(trial.scenario, trial)
    return [...latest.values()].map(trial => ({run: trial.run, trial: trial.id, scenario: trial.scenario}))
  }
  async submit(selection: readonly Readonly<{run: string; trial: string}>[], mode: Handoff['mode'] = 'review'): Promise<Handoff> {
    if (!selection.length) throw new Error('Select at least one finished trial')
    const trials = await Promise.all(selection.map(item => this.#dashboard.locate(item.run, item.trial)))
    if (trials.some(trial => trial.status === 'running')) throw new Error('A selected trial is still running')
    const busy = (await this.handoffs()).filter(item => active.has(item.status)).flatMap(item => item.trials)
    if (trials.some(trial => busy.some(item => item.run === trial.run && item.trial === trial.id))) throw new Error('A selected trial is already handed off')
    const handoff: Handoff = {id: randomUUID(), at: new Date().toISOString(), mode, status: 'assessing',
      trials: trials.map(trial => ({run: trial.run, trial: trial.id, scenario: trial.scenario}))}
    await mkdir(this.#directory(handoff), {recursive: true})
    // Trials the model has not reviewed yet get that review before the report.
    const assessing: number[] = []
    for (const trial of trials) {
      const judge = (await this.#dashboard.trial(trial.run, trial.id)).grades.find(grade => grade.id === 'ux')
      if (judge?.metrics.steps) continue
      const name = `assess-${trial.run}-${trial.id}`
      assessing.push(this.#start(process.execPath, ['--env-file-if-exists=.env', 'scripts/eval.ts', 'assess', trial.directory],
        {cwd: this.#repository, output: join(this.#directory(handoff), name + '.json'), log: join(this.#directory(handoff), name + '.log'), environment: process.env}))
    }
    await this.#record({...handoff, assessing})
    if (assessing.length) return {...handoff, assessing}
    return this.#prepare(handoff)
  }
  #directory(handoff: Pick<Handoff, 'id'>) {return join(this.#dashboard.root, 'handoffs', handoff.id)}
  async #prepare(handoff: Handoff): Promise<Handoff> {
    const comments = await this.#dashboard.comments(), notes: string[] = []
    for (const selected of handoff.trials) {
      const view = await this.#dashboard.trial(selected.run, selected.trial), judge = view.grades.find(grade => grade.id === 'ux')
      if (!judge?.metrics.steps) notes.push(`The model review of ${scenarioName(selected.scenario)} (${selected.run}) did not complete: ${judge?.explanation ?? 'no review'}`)
      // A finding the reviewer has seen keeps its decision; a new one becomes an open comment.
      for (const finding of view.findings) if (finding.step && !comments.some(comment => comment.origin === 'model' && comment.scenario === selected.scenario
        && comment.step === finding.step && comment.text === finding.summary))
        await this.#dashboard.comment({author: 'agent', origin: 'model', scenario: selected.scenario, step: finding.step, run: selected.run, trial: selected.trial, text: finding.summary})
    }
    const report = await this.#report(handoff, notes)
    if (!report) {
      const entry = {id: handoff.id, status: 'empty' as const, summary: ['No open comments in the selected scenarios.', ...notes].join(' ')}
      await this.#record(entry)
      return {...handoff, ...entry}
    }
    await this.#record({id: handoff.id, status: 'queued', report})
    await this.#next()
    return {...handoff, status: 'queued', report}
  }
  async #report(handoff: Handoff, notes: readonly string[]): Promise<string | undefined> {
    const open = (await this.#dashboard.comments()).filter(comment => comment.status === 'open' && handoff.trials.some(item => item.scenario === comment.scenario))
    if (!open.length) return undefined
    const directory = this.#directory(handoff)
    const marks = new Set(await readdir(join(this.#dashboard.root, 'marks')).catch(() => [] as string[]))
    const percent = (value: number) => `${Math.round(value * 1000) / 10}%`
    const item = (comment: (typeof open)[number]) => [`- Comment \`${comment.id}\` (${comment.origin === 'model' ? 'model finding' : 'reviewer'}): ${comment.text}`,
      ...(comment.regions ? [`  - Marked areas on the screen of run ${comment.run ?? 'unknown'} (left, top, width, height of the screen): ${comment.regions
        .map((region, index) => `${index + 1}) ${percent(region.x)}, ${percent(region.y)}, ${percent(region.width)}, ${percent(region.height)}`).join('; ')}`,
        ...(marks.has(comment.id + '.png') ? [`  - Marked screen: ${this.#dashboard.mark(comment.id)}`] : [])] : []),
      ...comment.replies.map(reply => `  - Reply (${reply.author}): ${reply.text}`)].join('\n')
    // One rerun per suite runs all of its selected journeys with one desktop preparation.
    const suites = new Map<string, string[]>(), unlisted: string[] = []
    for (const file of (await readdir(join(this.#repository, 'evals/suites')).catch(() => [] as string[])).filter(file => file.endsWith('.json')).sort()) {
      const cases = (JSON.parse(await readFile(join(this.#repository, 'evals/suites', file), 'utf8')) as {cases?: {scenario: string}[]}).cases ?? []
      for (const {scenario} of handoff.trials) if (cases.some(item => item.scenario === scenario) && ![...suites.values()].flat().includes(scenario))
        suites.set('evals/suites/' + file, [...suites.get('evals/suites/' + file) ?? [], scenario])
    }
    for (const {scenario} of handoff.trials) if (![...suites.values()].flat().includes(scenario)) unlisted.push(scenario)
    const reruns = [...suites].map(([suite, scenarios]) => `   \`npm run eval -- suite ${suite} --cases ${scenarios.join(',')} --desktop clients/desktop/release/win-unpacked --output ${this.#dashboard.root}/$(date +%Y%m%d-%H%M)-ux\``)
    const sections: string[] = []
    for (const selected of handoff.trials) {
      const trial = await this.#dashboard.locate(selected.run, selected.trial)
      const reader = await EvidenceReader.open(join(trial.directory, 'evidence')), steps = await readSteps(reader)
      const {description} = reader.index.entries.some(entry => entry.name === 'scenario') ? await reader.json<{description: string}>('scenario') : {description: ''}
      const own = open.filter(comment => comment.scenario === selected.scenario)
      if (!own.length) continue
      const parts = [`# ${scenarioName(selected.scenario)}`, '', `Run ${selected.run}, trial ${selected.trial}. Scenario: ${description}`]
      for (const step of steps) {
        const comments = own.filter(comment => comment.step === step.name)
        if (!comments.length) continue
        let screen = 'none'
        if (step.screenshot) {
          screen = join(directory, `${scenarioName(selected.scenario)}-step-${String(step.index).padStart(3, '0')}.png`)
          await writeFile(screen, await reader.bytes(step.screenshot))
        }
        parts.push('', `## Step ${step.index}. ${step.name}`, '', `Screen after the step: ${screen}`,
          `Duration until the expected result: ${step.durationMs} ms; status ${step.status}${step.error ? ` (${step.error})` : ''}`,
          `Platform errors: ${step.errors.length ? JSON.stringify(step.errors) : 'none'}`, '', ...comments.map(item))
      }
      const elsewhere = own.filter(comment => !steps.some(step => step.name === comment.step))
      if (elsewhere.length) parts.push('', '## Steps that are not in this run', '', ...elsewhere.map(comment => `Step "${comment.step}":\n${item(comment)}`))
      sections.push(parts.join('\n'))
    }
    const report = join(directory, 'report.md')
    await writeFile(report, [`# UX review: ${handoff.trials.map(item => scenarioName(item.scenario)).join(', ')}`, '',
      'Reviewer comments are requirements. Model findings are hypotheses: change the product only for a real problem a person meets.', '',
      '## What to do', '',
      '1. Read every item below and look at its screen and marked screen.',
      '2. Fix the product in this checkout, following AGENTS.md and the governing subsystem documents. Keep other sessions\' concurrent edits. Do not commit.',
      '3. Run the affected tests, then rebuild the desktop distribution: `npm run desktop:build -- win32 x64`.',
      '4. Run the journeys again so the reviewer sees the new screens:', ...reruns,
      ...unlisted.map(scenario => `   No controlled suite lists ${scenario}; say that this journey could not be run again.`),
      `5. Reply to every item with what changed, or why nothing changed: \`curl -s -X POST ${this.#url}api/comments -H 'content-type: application/json' -d '{"ref": "<comment id>", "author": "agent", "text": "<reply>"}'\`. Do not resolve items; the reviewer resolves them on the new runs.`,
      '6. End with a short summary of what changed and what remains.',
      ...(notes.length ? ['', ...notes] : []), '', ...sections, ''].join('\n'))
    return report
  }
  async #next() {
    const handoffs = await this.handoffs()
    if (handoffs.some(item => item.status === 'working')) return
    const handoff = handoffs.filter(item => item.status === 'queued').sort((a, b) => a.at.localeCompare(b.at))[0]
    if (!handoff) return
    const settings = await this.settings(), session = settings.session ?? randomUUID()
    // Resuming a session that is open in a terminal would write one transcript twice.
    if (settings.session && (await this.#sessions().catch((): readonly string[] => [])).includes(settings.session)) return
    // The session signs in as the person's Claude Code; an API key in the
    // evaluation environment would otherwise take precedence over that login.
    const {ANTHROPIC_API_KEY: _key, ...environment} = process.env
    try {
      const pid = this.#start('claude', ['-p', '--permission-mode', 'auto', ...(settings.session ? ['--resume', session] : ['--session-id', session, '-n', 'Berry UX']),
        '--max-budget-usd', String(settings.budgetUSD), '--output-format', 'stream-json', '--verbose',
        `Take the UX review in ${handoff.report} into work. It lists the problems found on each step and what to do.`],
      {cwd: this.#repository, output: join(this.#directory(handoff), 'session.jsonl'), log: join(this.#directory(handoff), 'session.log'), environment})
      if (!settings.session) await this.#save({...settings, session})
      await this.#record({id: handoff.id, status: 'working', session, pid})
    } catch (error) {
      await this.#record({id: handoff.id, status: 'failed', summary: error instanceof Error ? error.message : String(error)})
    }
  }
  // The session's latest action, from the tail of its event stream.
  async #activity(handoff: Handoff): Promise<string | undefined> {
    const file = await open(join(this.#directory(handoff), 'session.jsonl')).catch(() => undefined)
    if (!file) return undefined
    try {
      const {size} = await file.stat(), length = Math.min(size, 65536), buffer = Buffer.alloc(length)
      await file.read(buffer, 0, length, size - length)
      for (const line of buffer.toString().split('\n').reverse()) {
        type Part = {type: string; name?: string; text?: string; input?: Record<string, unknown>}
        let event: {type?: string; message?: {content?: Part[]}}
        try {event = JSON.parse(line)} catch {continue}
        const content: Part[] = event.type === 'assistant' ? event.message?.content ?? [] : []
        const tool = content.findLast(part => part.type === 'tool_use'), text = content.findLast(part => part.type === 'text')
        if (tool) return `${tool.name}: ${String(tool.input?.description ?? tool.input?.command ?? tool.input?.file_path ?? tool.input?.pattern ?? '').slice(0, 160)}`
        if (text?.text) return text.text.slice(0, 200)
      }
      return undefined
    } finally {await file.close()}
  }
  // Called periodically: completes finished reviews and sessions, starts the
  // next queued session and hands off newly finished runs automatically.
  async tick(): Promise<void> {
    for (const handoff of await this.handoffs()) {
      if (handoff.status === 'assessing' && !(handoff.assessing ?? []).some(pid => this.#alive(pid))) {await this.#prepare(handoff); continue}
      if (handoff.status !== 'working' || !handoff.pid || this.#alive(handoff.pid)) continue
      const events = (await readFile(join(this.#directory(handoff), 'session.jsonl'), 'utf8').catch(() => '')).split('\n')
      const result = events.map(line => {try {return JSON.parse(line) as {type?: string; is_error?: boolean; result?: string; total_cost_usd?: number}} catch {return {}}})
        .findLast(event => event.type === 'result')
      await this.#record({id: handoff.id, status: result?.result !== undefined && !result.is_error ? 'done' : 'failed',
        summary: (result?.result ?? 'The session ended without a result; see session.log.').slice(0, 6000),
        ...(result?.total_cost_usd === undefined ? {} : {costUSD: result.total_cost_usd})})
    }
    await this.#next()
    const settings = await this.settings()
    if (!settings.auto || settings.remaining < 1) return
    const handed = (await this.handoffs()).flatMap(item => item.trials)
    for (const run of await this.#dashboard.runs()) {
      if (['running', 'preparing', 'preparing-desktop', 'waiting-for-resource'].includes(run.status) || run.started < settings.since) continue
      const trials = (await this.#dashboard.trials(run)).filter(trial => !handed.some(item => item.run === run.id && item.trial === trial.id))
      if (!trials.length || trials.some(trial => trial.status === 'running')) continue
      const current = await this.settings()
      if (current.remaining < 1) return
      await this.#save({...current, remaining: current.remaining - 1, ...(current.remaining === 1 ? {auto: false} : {})})
      // One run's journeys go together; repetitions keep the newest of each scenario.
      const newest = new Map(trials.map(trial => [trial.scenario, trial]))
      await this.submit([...newest.values()].map(trial => ({run: trial.run, trial: trial.id})), 'auto')
    }
  }
}
