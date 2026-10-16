import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {appendFile, mkdir, open, readFile, readdir, symlink, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {promisify} from 'node:util'
import {EvidenceReader, writeJson} from '../evidence.ts'
import {platformErrors, readSections, readSteps, sectionComment, type RecordedStep} from '../steps.ts'
import {alive, identity, type ProcessIdentity} from '../nightly/process.ts'
import {environment, signalTree, startProcess, type Start} from './processes.ts'
import type {Comment, Dashboard, Resolution, Trial} from './server.ts'
import {consumerAudience, designStandard} from '../audience.ts'
import type {Reviews} from './reviews.ts'
import {reviewCheckout, type Scenarios} from './scenarios.ts'
import {rejectedSuggestion, type Triage} from './triage.ts'
import {pageCommand} from './guard.ts'
import {inProgress} from '../runner.ts'

// Reviewed trials are handed to Claude Code, one scenario at a time per
// scenario. Each scenario has its own worktree (branch `review/<scenario>`,
// started from main) and its own session there, which every handoff of that
// scenario resumes, so it keeps the context of earlier fixes; different
// scenarios work in parallel. A handoff covers trials of one scenario: it waits
// for each trial's model review (evals/dashboard/reviews.ts), and one report
// lists the goals a run did not reach and why, the failed sections, the
// platform errors and the open comments of those trials step by step with the
// screens, and hands over the run's trajectory and logs. Model findings are suggestions: only those the reviewer
// accepted go into a report; automatic mode, where no reviewer decides, hands
// off the undecided ones as hypotheses. A finished session's work is checked
// against the report's definition of done once its rerun ends: whatever remains
// goes back to the same session, at most twice in a row, then to the reviewer;
// an item the session is blocked on waits for the reviewer. The session brings its worktree up to
// date with main, fixes, rebuilds, has the page run the journey again from its
// worktree into the same runs directory (the page owns that run, so it goes on
// when the session is paused or stopped), replies to each comment and
// fast-forwards main with its commit.
// A reviewer can pause, resume or stop a handoff; automatic mode hands off each
// newly finished run, for a set number of runs. Handoffs are appended to
// `<root>/handoffs.jsonl`; settings live in `<root>/settings.json`.

export type Selection = Readonly<{run: string; trial: string; scenario: string}>
export type Handoff = Readonly<{
  id: string; at: string; mode: 'review' | 'auto' | 'message'; scenario: string; trials: readonly Selection[]
  status: 'assessing' | 'queued' | 'working' | 'paused' | 'done' | 'failed' | 'stopped' | 'empty'
  assessing?: readonly ProcessIdentity[]; process?: ProcessIdentity; session?: string; worktree?: string
  report?: string; message?: string; note?: string; summary?: string; costUSD?: number
  // A finished session's work is checked once its rerun ends: `open` lists what
  // remains for the session, `blocked` what waits for the reviewer's decision.
  checked?: boolean; open?: readonly string[]; blocked?: readonly string[]; round?: number
}>
export type Settings = Readonly<{auto: boolean; remaining: number; limit: number; since: string; sessions: Readonly<Record<string, string>>}>
type Collaborators = Readonly<{
  start: Start
  identify: (pid: number) => Promise<ProcessIdentity | undefined>
  alive: (process: ProcessIdentity) => Promise<boolean>
  signal: (process: ProcessIdentity, signal: NodeJS.Signals) => Promise<void>
  sessions: () => Promise<readonly string[]>
  worktree: (scenario: string) => Promise<string>
}>

// Sessions Claude Code currently runs, interactive or in the background.
const openSessions = async () => {
  const {stdout} = await promisify(execFile)('claude', ['agents', '--json'], {timeout: 30000, maxBuffer: 4194304})
  return (JSON.parse(stdout) as {sessionId?: string}[]).flatMap(item => item.sessionId ? [item.sessionId] : [])
}
export const scenarioName = (path: string) => path.split('/').pop()!.replace(/\.ts$/, '')
// A session runs with the process guard (evals/dashboard/guard.ts) as a
// Claude Code hook, and may use the review page's command (evals/dashboard/page.ts)
// without the auto mode classifier, which once took a session's reads of its
// own run for a change to shared resources.
export const guarded = (repository: string, page: string) => JSON.stringify({
  permissions: {allow: [`Bash(${pageCommand(page)} *)`]},
  hooks: {PreToolUse: [{matcher: 'Bash', hooks: [{type: 'command', command: `"${process.execPath}" "${join(repository, 'evals/dashboard/guard.ts')}" "${page}"`}]}]}})
const branch = (scenario: string) => `review/${scenarioName(scenario)}`
// A scenario's worktree sits beside the main checkout and, like the other
// worktrees, shares its installed dependencies.
const worktreeOf = (repository: string) => async (scenario: string) => {
  const path = reviewCheckout(repository, scenario)
  if (existsSync(path)) return path
  const git = (...args: string[]) => promisify(execFile)('git', ['-C', repository, ...args], {timeout: 120000})
  const exists = await git('rev-parse', '--verify', '--quiet', `refs/heads/${branch(scenario)}`).then(() => true, () => false)
  await git('worktree', 'add', ...(exists ? [path, branch(scenario)] : ['-b', branch(scenario), path, 'main']))
  for (const modules of ['node_modules', 'clients/app/node_modules', 'clients/ui-kit/node_modules'])
    if (existsSync(join(repository, modules))) await symlink(join(repository, modules), join(path, modules))
  return path
}
const active = new Set(['assessing', 'queued', 'working', 'paused'])
// Reviews derive the platform's primitives, so every session turn starts from the
// person's first-principles skill (~/.claude/skills/kill-the-class).
const method = 'First load the kill-the-class skill with the Skill tool and work by it: each problem is evidence of a missing or wrong platform primitive, so derive the primitive and refactor the platform to it instead of adding code.'
// A run's platform logs, including every rotated generation.
const logFile = /(?:^|\/)logs\/[^/]+\.jsonl(?:\.\d+)?$/
type Platform = Readonly<{outcome: string | undefined; steps: readonly RecordedStep[]; outside: ReadonlyMap<string, number>; logged: ReadonlyMap<string, number>; warnings: ReadonlyMap<string, number>}>
const erred = (platform: Platform) => !!platform.outcome || platform.steps.length > 0 || platform.outside.size > 0 || platform.logged.size > 0
const defaults: Settings = {auto: false, remaining: 0, limit: 3, since: '', sessions: {}}
// The latest reply decides how a comment stands: the agent's resolution, or
// nothing while the agent owes an answer, also when the reviewer answered after it.
const resolution = (comment: Comment): Resolution | undefined => {
  const last = comment.replies.at(-1)
  return last?.author === 'agent' ? last.resolution : undefined
}
// The reviewer's answer that follows an agent's reply.
const answered = (comment: Comment) => comment.replies.at(-1)?.author === 'user' && comment.replies.some(reply => reply.author === 'agent')
// Duplicates of a task seen after the session's latest reply on it: a problem
// seen again after its fix is not fixed.
const again = (comment: Comment, comments: readonly Comment[]) => {
  const replied = comment.replies.findLast(reply => reply.author === 'agent')?.at ?? ''
  return comments.filter(other => other.duplicate === comment.id && other.at > replied)
}

export class Iterations {
  readonly #dashboard: Dashboard
  readonly #repository: string
  readonly #url: string
  readonly #reviews: Reviews
  readonly #scenarios: Scenarios
  readonly #triage: Triage
  readonly #with: Collaborators
  #writes: Promise<unknown> = Promise.resolve()
  constructor(dashboard: Dashboard, repository: string, url: string, reviews: Reviews, scenarios: Scenarios, triage: Triage, options: Partial<Collaborators> = {}) {
    this.#dashboard = dashboard; this.#repository = repository; this.#url = url; this.#reviews = reviews; this.#scenarios = scenarios; this.#triage = triage
    this.#with = {start: startProcess, identify: pid => identity(pid).catch(() => undefined), alive, signal: signalTree,
      sessions: openSessions, worktree: worktreeOf(repository), ...options}
  }
  async handoffs(): Promise<(Handoff & {activity?: string | undefined})[]> {
    const text = await readFile(join(this.#dashboard.root, 'handoffs.jsonl'), 'utf8').catch(error => {if (error.code === 'ENOENT') return ''; throw error})
    const handoffs = new Map<string, Handoff>()
    for (const line of text.split('\n').filter(Boolean)) {
      const entry = JSON.parse(line) as Handoff
      handoffs.set(entry.id, {...handoffs.get(entry.id), ...entry})
    }
    return Promise.all([...handoffs.values()].map(async handoff => ['working', 'paused'].includes(handoff.status) ? {...handoff, activity: await this.#activity(handoff)} : handoff))
  }
  // Where a task stands: fixed or blocked by its session's latest reply unless
  // it was seen again since, in work while a handoff holds its run, otherwise
  // accepted and not handed off yet.
  async standing(task: Comment): Promise<'accepted' | 'in work' | 'fixed' | 'blocked'> {
    const settled = resolution(task)
    if (settled === 'blocked' || settled === 'fixed' && !again(task, await this.#dashboard.comments()).length) return settled
    return (await this.handoffs()).some(handoff => !['stopped', 'empty', 'failed'].includes(handoff.status)
      && handoff.trials.some(item => item.run === task.run && item.trial === task.trial)) ? 'in work' : 'accepted'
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
    if (value.auto !== undefined && typeof value.auto !== 'boolean' || value.reset !== undefined && typeof value.reset !== 'string'
      || value.limit !== undefined && (!Number.isSafeInteger(value.limit) || (value.limit as number) < 1 || (value.limit as number) > 20)) throw new Error('Invalid settings')
    // A new session for a scenario starts with its next handoff.
    const reset = value.reset as string | undefined
    if (reset && (await this.handoffs()).some(item => item.scenario === reset && ['working', 'paused'].includes(item.status))) throw new Error(`The session of ${scenarioName(reset)} is working`)
    const limit = (value.limit as number | undefined) ?? current.limit
    // Turning automatic mode on grants a fresh allowance for runs that finish from now.
    const next: Settings = {...current, limit, ...(reset ? {sessions: Object.fromEntries(Object.entries(current.sessions).filter(([scenario]) => scenario !== reset))} : {}),
      ...(value.auto === true && !current.auto ? {auto: true, remaining: limit, since: new Date().toISOString()} : {}),
      ...(value.auto === false ? {auto: false} : {})}
    await this.#save(next)
    return next
  }
  // Each scenario's worktree, branch, session and commits not yet in main.
  async lanes() {
    const settings = await this.settings(), scenarios = new Set([...Object.keys(settings.sessions), ...(await this.handoffs()).filter(item => item.worktree).map(item => item.scenario)])
    const git = (...args: string[]) => promisify(execFile)('git', ['-C', this.#repository, ...args], {timeout: 30000}).then(({stdout}) => stdout.trim(), () => undefined)
    return Promise.all([...scenarios].map(async scenario => {
      const worktree = reviewCheckout(this.#repository, scenario), exists = existsSync(worktree)
      return {scenario, branch: branch(scenario), session: settings.sessions[scenario] ?? null, worktree: exists ? worktree : null,
        unmerged: exists ? Number(await git('rev-list', '--count', `main..${branch(scenario)}`) ?? 0) : 0}
    }))
  }
  // The newest finished trial of every scenario.
  async latest(): Promise<Selection[]> {
    const latest = new Map<string, Trial>()
    for (const run of await this.#dashboard.runs()) for (const trial of await this.#dashboard.trials(run))
      if (trial.status !== 'running' && trial.started > (latest.get(trial.scenario)?.started ?? '')) latest.set(trial.scenario, trial)
    return [...latest.values()].map(trial => ({run: trial.run, trial: trial.id, scenario: trial.scenario}))
  }
  // One handoff per scenario of the selection.
  // A reviewer's note about the whole run goes first in the report and takes precedence.
  async submit(selection: readonly Readonly<{run: string; trial: string}>[], mode: Handoff['mode'] = 'review', note?: unknown): Promise<Handoff[]> {
    if (!selection.length) throw new Error('Select at least one finished trial')
    if (note !== undefined && (typeof note !== 'string' || note.length > 20000)) throw new Error('A note is text of at most 20000 characters')
    const text = typeof note === 'string' && note.trim() ? note.trim() : undefined
    const trials = await Promise.all(selection.map(item => this.#dashboard.locate(item.run, item.trial)))
    if (trials.some(trial => trial.status === 'running')) throw new Error('A selected trial is still running')
    const busy = (await this.handoffs()).filter(item => active.has(item.status)).flatMap(item => item.trials)
    if (trials.some(trial => busy.some(item => item.run === trial.run && item.trial === trial.id))) throw new Error('A selected trial is already handed off')
    const submitted: Handoff[] = []
    for (const scenario of new Set(trials.map(trial => trial.scenario))) {
      const own = trials.filter(trial => trial.scenario === scenario)
      const handoff: Handoff = {id: randomUUID(), at: new Date().toISOString(), mode, scenario, status: 'assessing',
        trials: own.map(trial => ({run: trial.run, trial: trial.id, scenario})), ...(text ? {note: text} : {})}
      await mkdir(this.#directory(handoff), {recursive: true})
      const assessing: ProcessIdentity[] = []
      for (const trial of own) {const process = await this.#reviews.ensure(trial); if (process) assessing.push(process)}
      // The periodic tick alone moves a handoff on, so two callers never prepare
      // or start one handoff twice.
      await this.#record({...handoff, assessing})
      submitted.push({...handoff, assessing})
    }
    return submitted
  }
  // A message continues the session of an earlier handoff where it worked,
  // after anything that scenario still has in progress.
  async follow(id: string, text: unknown): Promise<Handoff> {
    const previous = (await this.handoffs()).find(item => item.id === id)
    if (!previous?.session) throw new Error('That handoff has no session to continue')
    if (typeof text !== 'string' || !text.trim() || text.length > 200000) throw new Error('A message needs text')
    const handoff: Handoff = {id: randomUUID(), at: new Date().toISOString(), mode: 'message', scenario: previous.scenario, trials: previous.trials,
      status: 'queued', session: previous.session, worktree: previous.worktree ?? this.#repository, message: text.trim()}
    const report = join(this.#directory(handoff), 'message.md')
    // The reviewer's answers to the session's replies go with the message.
    const answers = (await this.#dashboard.comments()).filter(comment => comment.status === 'open' && answered(comment)
      && handoff.trials.some(item => item.run === comment.run && item.trial === comment.trial))
    await mkdir(this.#directory(handoff), {recursive: true})
    await writeFile(report, ['# Message from the reviewer', '',
      `About your handoff of ${handoff.trials.map(trial => `${scenarioName(trial.scenario)} (${trial.run})`).join(', ')}.`,
      ...(previous.report ? [`Its report, with the goal and the rules for checks, rebuild, rerun, replies and merging, is ${previous.report}; they still apply.`] : []), '',
      '## Message', '', handoff.message!, '',
      ...(answers.length ? ['## The reviewer answered your replies', '', 'Act on each answer and reply again with its resolution.', '',
        ...answers.map(comment => {
          const agent = comment.replies.findLast(reply => reply.author === 'agent')!
          return [`- Comment \`${comment.id}\` on step "${comment.step}": ${comment.text}`, `  - Your reply (${agent.resolution ?? 'no resolution'}): ${agent.text}`,
            `  - The reviewer: ${comment.replies.at(-1)!.text}`].join('\n')
        }), ''] : [])].join('\n'))
    const queued = {...handoff, report}
    await this.#record(queued)
    return queued
  }
  async control(id: string, action: unknown): Promise<Handoff> {
    const handoff = (await this.handoffs()).find(item => item.id === id)
    if (!handoff) throw new Error('Unknown handoff')
    const processes = [...(handoff.process ? [handoff.process] : []), ...(handoff.status === 'assessing' ? handoff.assessing ?? [] : [])]
    if (action === 'pause' && handoff.status === 'working') {
      for (const process of processes) await this.#with.signal(process, 'SIGSTOP')
      await this.#record({id, status: 'paused'})
    } else if (action === 'resume' && handoff.status === 'paused') {
      for (const process of processes) await this.#with.signal(process, 'SIGCONT')
      await this.#record({id, status: 'working'})
    } else if (action === 'stop' && active.has(handoff.status)) {
      // Recorded first, so the tick does not read the ending session as finished.
      await this.#record({id, status: 'stopped', summary: 'Stopped by the reviewer.'})
      for (const process of processes) {
        if (handoff.status === 'paused') await this.#with.signal(process, 'SIGCONT')
        await this.#with.signal(process, 'SIGTERM')
      }
    } else throw new Error(`A ${handoff.status} handoff cannot ${String(action)}`)
    return (await this.handoffs()).find(item => item.id === id)!
  }
  #directory(handoff: Pick<Handoff, 'id'>) {return join(this.#dashboard.root, 'handoffs', handoff.id)}
  // A session's work is done when its rerun reaches every goal, passes every
  // section without a platform error, and the session's latest reply on every
  // requirement says it is fixed. What remains goes back to the session, at
  // most twice in a row; a requirement it is blocked on waits for the reviewer.
  async #check(handoff: Handoff) {
    const reruns: Trial[] = []
    for (const run of await this.#dashboard.runs()) for (const trial of await this.#dashboard.trials(run))
      if (trial.scenario === handoff.scenario && trial.started > handoff.at) reruns.push(trial)
    // The rerun's own end decides; until then the check waits.
    if (reruns.some(trial => trial.status === 'running')) return
    const rerun = reruns.sort((a, b) => b.started.localeCompare(a.started))[0], open: string[] = []
    const clip = (text: string, limit = 300) => text.split('\n')[0]!.slice(0, limit)
    if (!rerun) open.push(`No run of ${scenarioName(handoff.scenario)} started after this work began: run the journey again as the report says.`)
    else {
      const reader = await EvidenceReader.open(join(rerun.directory, 'evidence'))
      const steps = await readSteps(reader), platform = await this.#platform(rerun, reader, steps), where = `in the rerun ${rerun.run}`
      if (platform.outcome) open.push(`The rerun ${rerun.run} did not pass: ${clip(platform.outcome, 400)}`)
      for (const section of (await readSections(reader)).filter(section => section.status === 'failed'))
        open.push(`Section ${section.index}. ${section.name} failed ${where}${section.step !== undefined ? ` at step ${section.step}` : ''}: ${clip(section.error ?? '')}`)
      for (const grade of ((await this.#dashboard.assessment(rerun))?.grades ?? []).filter(grade => grade.id !== 'ux' && grade.status !== 'pass'))
        open.push(`Goal ${grade.id} is ${grade.status} ${where}: ${clip(grade.explanation)}`)
      for (const step of platform.steps) open.push(`Step ${step.index}. ${step.name} raised ${step.errors.length} platform error${step.errors.length === 1 ? '' : 's'} ${where}, such as ${clip(JSON.stringify(step.errors[0]))}`)
      const sum = (counted: ReadonlyMap<string, number>) => [...counted.values()].reduce((total, count) => total + count, 0)
      if (platform.outside.size) open.push(`${sum(platform.outside)} platform errors outside the steps ${where}, such as ${clip([...platform.outside.keys()][0]!)}`)
      if (platform.logged.size) open.push(`${sum(platform.logged)} error records in the platform logs ${where}, such as ${clip([...platform.logged.keys()][0]!)}`)
    }
    // Work is integrated when main has every commit of its branch and its worktree holds nothing uncommitted.
    const git = (directory: string, ...args: string[]) => promisify(execFile)('git', ['-C', directory, ...args], {timeout: 30000}).then(({stdout}) => stdout.trim(), () => undefined)
    const ahead = Number(await git(this.#repository, 'rev-list', '--count', `main..${branch(handoff.scenario)}`) ?? 0)
    if (ahead) open.push(`${ahead} commit${ahead === 1 ? '' : 's'} of ${branch(handoff.scenario)} ${ahead === 1 ? 'is' : 'are'} not in main: integrate each checked fix into main at once, as step 4 of the report says.`)
    const loose = handoff.worktree ? (await git(handoff.worktree, 'status', '--porcelain'))?.split('\n').filter(Boolean).length ?? 0 : 0
    if (loose) open.push(`The worktree ${handoff.worktree} has ${loose} uncommitted change${loose === 1 ? '' : 's'}: check, commit and integrate them, or remove what is not needed.`)
    const blocked: string[] = [], comments = await this.#dashboard.comments()
    for (const comment of comments.filter(comment => comment.status === 'open'
      && handoff.trials.some(item => item.run === comment.run && item.trial === comment.trial)
      && (handoff.mode === 'auto' || comment.origin !== 'model' || comment.author === 'user'))) {
      const settled = resolution(comment), about = `Comment ${comment.id} on step "${comment.step}"`, last = comment.replies.at(-1), seen = again(comment, comments)
      if (settled === 'fixed' && seen.length) open.push(`${about}: seen again after your reply, ${seen.map(other => `on run ${other.run ?? 'unknown'} at step "${other.step}": ${clip(other.text, 300)}`).join('; ')}`)
      else if (settled === 'blocked') blocked.push(`${about}: ${clip(comment.text, 200)} — blocked: ${clip(last!.text, 400)}`)
      else if (!settled) open.push(answered(comment) ? `${about}: the reviewer answered your reply: ${clip(last!.text, 400)}`
        : `${about} has no reply saying it is fixed or blocked: ${clip(comment.text, 200)}`)
    }
    await this.#record({id: handoff.id, checked: true, open, blocked})
    const round = handoff.round ?? 0
    if (!open.length || round >= 2 || !handoff.session) return
    const report = (await this.handoffs()).filter(item => item.session === handoff.session && item.mode !== 'message' && item.report).at(-1)?.report
    const next: Handoff = {id: randomUUID(), at: new Date().toISOString(), mode: 'message', scenario: handoff.scenario, trials: handoff.trials, status: 'queued',
      session: handoff.session, worktree: handoff.worktree ?? this.#repository, round: round + 1, message: open.join('\n')}
    const path = join(this.#directory(next), 'message.md')
    await mkdir(this.#directory(next), {recursive: true})
    await writeFile(path, ['# Not done yet', '',
      `The review page checked your work against the definition of done${report ? ` in ${report}` : ''}. These remain:`, '', ...open.map(item => `- ${item}`), '',
      'Fix each one, run the journey again and reply to every comment with its resolution; the work is done only when a rerun is clean and every comment is fixed. Only an item this checkout cannot change may remain: reply on it with the resolution "blocked" and name it under Blocked in your summary with its evidence and the remaining step.', ''].join('\n'))
    await this.#record({...next, report: path})
  }
  // Every platform error of a trial: its outcome when it did not pass, the
  // errors during each step and between steps, and the error and fatal records
  // of its logs, with a count of their warnings.
  async #platform(trial: Trial, reader: EvidenceReader, steps: readonly RecordedStep[]): Promise<Platform> {
    const count = (counted: Map<string, number>, key: string) => counted.set(key, (counted.get(key) ?? 0) + 1)
    const failure = reader.index.entries.find(entry => /(?:^|\/)failure$/.test(entry.name))
    const message = failure ? (await reader.json<{message?: string}>(failure.name).catch(() => ({message: undefined}))).message : undefined
    const outside = new Map<string, number>()
    const diagnostics = reader.index.entries.find(entry => /(?:^|\/)diagnostics$/.test(entry.name))
    if (diagnostics) for (const item of await reader.json<Record<string, unknown>[]>(diagnostics.name).catch(() => [])) {
      const at = typeof item.at === 'number' ? item.at : NaN
      if (!platformErrors.has(String(item.type)) || steps.some(step => at >= step.started && at <= step.started + step.durationMs)) continue
      const {at: _at, ...kind} = item
      count(outside, JSON.stringify(kind))
    }
    const logged = new Map<string, number>(), warnings = new Map<string, number>()
    for (const entry of reader.index.entries.filter(entry => logFile.test(entry.name)))
      for (const line of Buffer.from(await reader.bytes(entry.name)).toString().split('\n')) {
        let record: {severityNumber?: number; scope?: string; name?: string; attributes?: Record<string, unknown>}
        try {record = JSON.parse(line)} catch {continue}
        const severity = record.severityNumber ?? 0, name = `${record.scope ?? ''} ${record.name ?? ''}`.trim()
        const detail = record.attributes?.error ?? record.attributes?.message
        if (severity >= 17) count(logged, `${entry.name.split('/').at(-1)!.replace(/\.\d+$/, '')} · ${name}${detail === undefined ? '' : ` — ${JSON.stringify(detail).slice(0, 240)}`}`)
        else if (severity >= 13) count(warnings, name)
      }
    return {outcome: trial.status !== 'pass' ? `${trial.status}${message ? `: ${message}` : ''}` : undefined, steps: steps.filter(step => step.errors.length), outside, logged, warnings}
  }
  async #prepare(handoff: Handoff): Promise<Handoff> {
    const comments = await this.#dashboard.comments(), notes: string[] = []
    for (const selected of handoff.trials) {
      const view = await this.#dashboard.trial(selected.run, selected.trial), judge = view.grades.find(grade => grade.id === 'ux')
      if (!judge?.metrics.steps) notes.push(`The model review of ${scenarioName(selected.scenario)} (${selected.run}) did not complete: ${judge?.explanation ?? 'no review'}`)
      if (handoff.mode !== 'auto') continue
      // Without a reviewer, an undecided finding becomes an open comment of the
      // agent, unless triage matched it to a decision: a duplicate stays with
      // its open task, a repeated rejection stays out.
      const trial = await this.#dashboard.locate(selected.run, selected.trial)
      await this.#triage.ensure(trial)
      const duplicates = await this.#triage.duplicates(trial)
      const matched = view.findings.flatMap(finding => comments.filter(comment => comment.id === duplicates.get(finding.summary)))
      const repeated = matched.filter(rejectedSuggestion).length, kept = matched.length - repeated
      if (kept) notes.push(`${kept} model finding${kept === 1 ? '' : 's'} of ${scenarioName(selected.scenario)} (${selected.run}) duplicate${kept === 1 ? 's' : ''} open tasks and stay${kept === 1 ? 's' : ''} with them.`)
      if (repeated) notes.push(`${repeated} model finding${repeated === 1 ? '' : 's'} of ${scenarioName(selected.scenario)} (${selected.run}) repeat${repeated === 1 ? 's' : ''} rejected suggestions and stay${repeated === 1 ? 's' : ''} out.`)
      for (const finding of view.findings) {
        if (!finding.step || duplicates.has(finding.summary)) continue
        const text = finding.also.length ? `${finding.summary} Also seen on steps ${finding.also.join(', ')}.` : finding.summary
        if (!comments.some(comment => comment.origin === 'model' && comment.run === selected.run && comment.trial === selected.trial
          && comment.step === finding.step && comment.text.startsWith(finding.summary)))
          await this.#dashboard.comment({author: 'agent', origin: 'model', scenario: selected.scenario, step: finding.step, run: selected.run, trial: selected.trial, text})
      }
    }
    const report = await this.#report(handoff, notes)
    if (!report) {
      const entry = {id: handoff.id, status: 'empty' as const, summary: ['No open comments or failed sections in the selected scenarios.', ...notes].join(' ')}
      await this.#record(entry)
      return {...handoff, ...entry}
    }
    await this.#record({id: handoff.id, status: 'queued', report})
    await this.#next()
    return {...handoff, status: 'queued', report}
  }
  async #report(handoff: Handoff, notes: readonly string[]): Promise<string | undefined> {
    // Comments belong to the run they were written on; a later run starts without them.
    // A finding the reviewer did not accept is a suggestion, not a comment of the report.
    // A failed journey section is a requirement of its run as well.
    const open = (await this.#dashboard.comments()).filter(comment => comment.status === 'open'
      && handoff.trials.some(item => item.run === comment.run && item.trial === comment.trial)
      && (handoff.mode === 'auto' || comment.origin !== 'model' || comment.author === 'user'))
    const trials = await Promise.all(handoff.trials.map(async selected => {
      const trial = await this.#dashboard.locate(selected.run, selected.trial), reader = await EvidenceReader.open(join(trial.directory, 'evidence'))
      const steps = await readSteps(reader)
      return {selected, trial, reader, steps, platform: await this.#platform(trial, reader, steps),
        failed: (await readSections(reader)).filter(section => section.status === 'failed')}
    }))
    // Every platform error of a run is a requirement of that run as well.
    if (!handoff.note && !open.length && !trials.some(item => item.failed.length || erred(item.platform))) return undefined
    const directory = this.#directory(handoff)
    const marks = new Set(await readdir(join(this.#dashboard.root, 'marks')).catch(() => [] as string[]))
    // Where each task was seen again, with that run's screen of the step.
    const all = await this.#dashboard.comments(), witnesses = new Map<string, string[]>()
    for (const comment of open) for (const other of all.filter(item => item.duplicate === comment.id)) {
      const trial = other.run && other.trial ? await this.#dashboard.locate(other.run, other.trial).catch(() => undefined) : undefined
      const reader = trial ? await EvidenceReader.open(join(trial.directory, 'evidence')).catch(() => undefined) : undefined
      const step = reader ? (await readSteps(reader)).find(item => item.name === other.step) : undefined
      const screen = reader && step?.screenshot ? join(directory, `seen-${other.id}.png`) : undefined
      if (screen) await writeFile(screen, await reader!.bytes(step!.screenshot!))
      witnesses.set(comment.id, [...witnesses.get(comment.id) ?? [], `  - Seen again on run ${other.run ?? 'unknown'} at step "${other.step}"${screen ? ` (screen: ${screen})` : ''}: ${other.text}`])
    }
    const percent = (value: number) => `${Math.round(value * 1000) / 10}%`
    // Marked areas are red boxes numbered 1..n on the run's screen, saved as the
    // comment's marked screen.
    const item = (comment: (typeof open)[number]) => {
      const regions = comment.regions ?? [], boxes = regions.length === 1 ? 'one red box numbered 1' : `${regions.length} red boxes numbered 1-${regions.length}`
      return [`- Comment \`${comment.id}\` (${comment.origin !== 'model' ? 'reviewer' : comment.author === 'user' ? 'model finding the reviewer accepted' : 'model finding'}, written on run ${comment.run ?? 'unknown'}): ${comment.text}`,
        ...(regions.length ? [marks.has(comment.id + '.png')
          ? `  - Marked screen: ${this.#dashboard.mark(comment.id)} is the screen of run ${comment.run ?? 'unknown'} with ${boxes}; the comment is about what is inside ${regions.length === 1 ? 'it' : 'them'}.`
          : `  - The reviewer marked ${regions.length === 1 ? 'one area' : `${regions.length} areas`} on the screen of run ${comment.run ?? 'unknown'}; no marked screen was saved.`,
          `  - Boxes as fractions of that screen (left, top, width, height): ${regions
            .map((region, index) => `${index + 1}) ${percent(region.x)}, ${percent(region.y)}, ${percent(region.width)}, ${percent(region.height)}`).join('; ')}`] : []),
        ...comment.replies.map(reply => `  - Reply (${reply.author === 'user' ? 'reviewer' : `agent${reply.resolution ? `, ${reply.resolution}` : ''}`}): ${reply.text}`),
        ...witnesses.get(comment.id) ?? []].join('\n')
    }
    // Requirements first, then hypotheses.
    const listed = (comments: readonly (typeof open)[number][]) => {
      const reviewer = comments.filter(comment => comment.origin !== 'model' || comment.author === 'user'), model = comments.filter(comment => !reviewer.includes(comment))
      return [...(reviewer.length ? ['Reviewer:', ...reviewer.map(item)] : []), ...(reviewer.length && model.length ? [''] : []),
        ...(model.length ? ['Model findings (hypotheses):', ...model.map(item)] : [])]
    }
    // The review page runs the journey, so the run goes on when the session is paused or stopped.
    const rerun = await this.#scenarios.listed(handoff.scenario)
      ? [`5. Once main has your fixes, run the journey again through the review page, which owns the run: it goes on when this session is paused or stopped, and the session guard refuses journey runs started here. From this worktree, \`${pageCommand(this.#url)} run ${handoff.scenario}\` has the page build the desktop from this worktree's current source and run the journey on it at the trace log level, into ${this.#dashboard.root}/<run>, and waits for its end. If it still runs after nine minutes, \`${pageCommand(this.#url)} wait <run>\` waits again. Use this command for the page; it is allowed for this session. To check another journey, run it the same way with its scenario.`]
      : [`5. The review page cannot run ${handoff.scenario}: neither a suite nor its live journeys list it. Say that this journey could not be run again.`]
    const blocks: string[] = []
    for (const {selected, trial, reader, steps, platform, failed} of trials) {
      const {description} = reader.index.entries.some(entry => entry.name === 'scenario') ? await reader.json<{description: string}>('scenario') : {description: ''}
      const own = open.filter(comment => comment.run === selected.run && comment.trial === selected.trial)
      if (!own.length && !failed.length && !erred(platform)) continue
      const save = async (evidence: string | undefined, name: string) => {
        if (!evidence) return 'none'
        const path = join(directory, `${scenarioName(selected.scenario)}-${name}.png`)
        await writeFile(path, await reader.bytes(evidence))
        return path
      }
      const parts = [`# ${scenarioName(selected.scenario)}`, '', `Run ${selected.run}, trial ${selected.trial}. Scenario: ${description}`]
      // What the evidence files of a run are, as files the session reads.
      const copy = async (names: readonly string[], folder: string) => {
        const files: string[] = []
        for (const name of names.filter(name => reader.index.entries.some(entry => entry.name === name))) {
          const path = join(directory, `${scenarioName(selected.scenario)}-${folder}`, name.replaceAll('/', '-'))
          await mkdir(dirname(path), {recursive: true})
          await writeFile(path, await reader.bytes(name))
          files.push(`- ${path} (${reader.index.entries.find(entry => entry.name === name)!.bytes} bytes)`)
        }
        return files
      }
      // The scenario's goals are its graders; a run that did not reach one says why in the evidence the grader names.
      const assessment = await this.#dashboard.assessment(trial)
      const missed = (assessment?.grades ?? []).filter(grade => grade.id !== 'ux' && grade.status !== 'pass')
      if (missed.length) parts.push('', '## Goals not reached', '',
        'The scenario states its goals as graders. These did not pass; each names the evidence its verdict rests on. Find why the goal was not reached before changing anything.',
        ...(await Promise.all(missed.map(async grade => ['', `- ${grade.id} (${grade.required ? 'required' : 'advisory'}): ${grade.status}. ${grade.explanation}`,
          ...(await copy(grade.evidence.filter(name => !/\.(?:png|jpe?g|webp|mp4)$/.test(name)), 'goals')).map(line => '  ' + line)].join('\n')))))
      if (failed.length) parts.push('', '## Failed sections', '',
        'Each journey section starts from the application\'s starting screen, and a failure ends only its own section. A failed section is a requirement: find whether the product or the journey is wrong, fix the cause, and make the section pass.',
        ...await Promise.all(failed.map(async section => {
          const step = steps.find(item => item.index === section.step)
          const remarks = own.filter(comment => comment.step === sectionComment(section.name))
          return ['', `- Section ${section.index}. ${section.name} failed ${step ? `at step ${step.index}. ${step.name}` : 'outside its steps'}.`,
            `  - Screen at the failure: ${await save(step ? step.screenshot : section.screenshot, step ? `step-${String(step.index).padStart(3, '0')}` : `section-${String(section.index).padStart(2, '0')}`)}`,
            '  - Error:', '', '```', section.error!.slice(0, 4000), '```', ...(remarks.length ? ['', ...listed(remarks)] : [])].join('\n')
        })))
      const listing = (counted: ReadonlyMap<string, number>) => [...counted].map(([key, count]) => `  - ${count > 1 ? `${count} × ` : ''}${key}`)
      if (erred(platform)) parts.push('', '## Platform errors', '',
        'Every error the platform raised in this run: its outcome, failed requests, HTTP errors, page errors, transport failures and process exits during and between the steps, and the error records of its logs. Each one must be gone from your rerun: find its cause in the platform logs below and fix it. One the browser or a provider causes is still an error this product lets a person meet; change the product so it does not happen.',
        ...(platform.outcome ? ['', `- Run outcome: ${platform.outcome}`] : []),
        ...await Promise.all(platform.steps.map(async step => {
          // The same error repeated on one step is listed once with its count.
          const counted = new Map<string, number>()
          for (const error of step.errors) {
            const {at: _at, ...kind} = error as Record<string, unknown>
            const key = JSON.stringify(kind)
            counted.set(key, (counted.get(key) ?? 0) + 1)
          }
          return ['', `- Step ${step.index}. ${step.name}${step.section !== undefined ? ` (section ${step.section})` : ''}: ${step.errors.length} error${step.errors.length === 1 ? '' : 's'}; screen after the step: ${await save(step.screenshot, `step-${String(step.index).padStart(3, '0')}`)}`,
            ...listing(counted)].join('\n')
        })),
        ...(platform.outside.size ? ['', '- Outside the steps:', ...listing(platform.outside)] : []),
        ...(platform.logged.size ? ['', '- Error and fatal records of the logs (log · scope name — detail):', ...listing(platform.logged)] : []),
        ...(platform.warnings.size ? ['', `- Warnings in the logs: ${[...platform.warnings].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([name, count]) => `${name} × ${count}`).join(', ')}`] : []))
      // What the agents did: the machine's History with every conversation and call, and the conversations it held.
      const trajectory = await copy(reader.index.entries.map(entry => entry.name).filter(name => /(?:^|\/)(?:history\.bundle|instances|trace|calls)$/.test(name)), 'trajectory')
      if (trajectory.length) parts.push('', '## Trajectory', '',
        'The machine\'s History of this run, exported as a bundle: every conversation, call, input, output and outcome of its agents, with the conversations it held. Follow it to see what the agents decided and where the run went wrong.', '', ...trajectory)
      // The platform's own logs of the run, as files the session reads when it needs them.
      const logs = await copy(reader.index.entries.map(entry => entry.name).filter(name => logFile.test(name)), 'logs')
      if (logs.length) {
        const level = (JSON.parse(await readFile(join(trial.directory, 'manifest.json'), 'utf8').catch(() => '{}')) as {logLevel?: string}).logLevel ?? 'unknown'
        parts.push('', '## Platform logs', '', `JSON lines of this run at log level ${level}, oldest generation first: the desktop shell (desktop), the machine runtime (runtime), the evaluation's view of the desktop (observer) and the trial worker (worker). They hold the platform's side of every goal, failure, error and slow step above.`, '', ...logs)
      }
      for (const step of steps) {
        const comments = own.filter(comment => comment.step === step.name)
        if (!comments.length) continue
        parts.push('', `## Step ${step.index}. ${step.name}`, '', `Screen after the step: ${await save(step.screenshot, `step-${String(step.index).padStart(3, '0')}`)}`,
          `Duration until the expected result: ${step.durationMs} ms; status ${step.status}${step.error ? ` (${step.error})` : ''}`,
          `Platform errors: ${step.errors.length ? JSON.stringify(step.errors) : 'none'}`, '', ...listed(comments))
      }
      blocks.push(parts.join('\n'))
    }
    const report = join(directory, 'report.md')
    await writeFile(report, [`# Review: ${handoff.trials.map(item => scenarioName(item.scenario)).join(', ')}`, '',
      ...(handoff.note ? ['## Reviewer\'s note', '', 'The reviewer\'s guidance for this run as a whole. Read it first and follow it: it sets the priorities, and where it conflicts with another item below or with your own judgement, the note wins.', '',
        ...handoff.note.split('\n').map(line => '> ' + line), ''] : []),
      '## Goal', '',
      'These iterations derive the platform, not only its screens. Every problem a run shows, a confusing screen, an error, a slow or failed step or a goal not reached, is evidence about the platform: find the primitive or abstraction it shows to be missing or wrong, and refactor the platform to it, instead of adding code for this case. Iteration by iteration, Berry converges on a correct, agnostic architecture whose few primitives express everything the platform can do in the canon of the LLM and agent era: shape and name them after MCP, OpenAI, Anthropic, Google Gemini and ADK, A2A and AG-UI, as AGENTS.md requires, and coin no name the canon already has.', '',
      'Work by the kill-the-class skill: widen to the whole dataflow, state the violated invariant, and change the representation so the class cannot recur; a real fix usually deletes code. When a need has no home yet, grow an existing mechanism before building a new one (the grow-the-mechanism skill); when a module has become scar tissue, re-derive it from its laws (the rewrite-from-the-laws skill). Refactor the platform whenever the right primitive needs it. A special case, flag, parallel path, or a branch for one scenario, provider or screen is a patch, not a fix: patches turn the architecture into mush.', '',
      `What those primitives produce must be a consumer-grade product. ${consumerAudience}`, '',
      `${designStandard} Fix the product the way they would: remove what they would remove, redo what they would redo. Prefer removing, hiding, merging and simplifying over adding controls, settings or explanations; let the product decide what it can decide itself; use plain words everywhere. Keep safety, authority and data guarantees; when one needs the person\'s decision, ask for it once, in plain words.`, '',
      'Reviewer comments are requirements. Model findings are hypotheses: change the product only for a real problem this audience meets.', '',
      '## Definition of done', '',
      'Your work is done only when all of these hold. Until then, keep fixing; a summary that explains a remaining problem does not end the work.', '',
      '- The rerun of every journey below reaches every goal and passes every section, with no platform error at all.',
      '- Every reviewer comment and accepted suggestion is fixed in the product, and your latest reply on it has the resolution "fixed" and says what changed.',
      '- Each fix lives in the right primitive: the platform gained no special case, flag or parallel path for this scenario, provider or screen, and what the right primitive replaced is deleted, with no alias or fallback left behind.',
      '- Main has every commit of your branch, your worktree has nothing uncommitted, and the affected checks and the desktop build pass.', '',
      'There is no "not a defect": an error the browser, a provider or the network causes is still one a person meets in this product, so change the product until the run is clean (for example, deliver media in a form the browser streams without cancelling, or let a call survive a provider failure). Improve the system, not only this run: fix the cause where it lives, in the mechanism, rule or component that let it happen, so the same class of problem cannot recur, and add a test that would have caught it.', '',
      'Only what this checkout cannot change may remain: a missing external account, credential or payment, or a decision only the person can make. Reply on each such item with the resolution "blocked", saying what the person must provide or decide, and name it under Blocked in your summary with its evidence and the exact step that remains. Work that needs more code, a new mechanism or more time is not blocked: do it. When you finish, the review page checks your rerun and your replies against this list: what remains goes back to you, and blocked items wait for the reviewer\'s decision.', '',
      '## What to do', '',
      `This checkout is the worktree of ${scenarioName(handoff.scenario)} on branch \`${branch(handoff.scenario)}\`. Work only here; the main checkout at ${this.#repository} is touched only by the final merge.`, '',
      '1. Bring the worktree up to date: commit anything an earlier handoff left uncommitted, then `git rebase main`, resolving conflicts so both sides keep their intent.',
      `2. ${handoff.note ? 'Follow the reviewer\'s note above. ' : ''}First study each run as a whole: the goals it did not reach and why, its failed sections, every platform error, its trajectory and its platform logs; find the root cause before changing anything. Then read every item below and look at its screen. For a comment with marked areas, look at its marked screen: the red boxes show exactly what it is about. Derive each fix from the platform's primitives following AGENTS.md, MANIFESTO.md and the governing subsystem documents, and refactor the platform where a primitive is missing or wrong.`,
      '3. Run the affected tests, then rebuild the desktop distribution: `npm run desktop:build -- win32 x64`. Stop only processes you started yourself: the desktops of other runs and sessions use the same evaluation directories and runtime artifacts, so a matching path or name does not make a process yours.',
      `4. Integrate each fix as soon as its checks and the build pass; do not hold it for the journey. Every other run and session tests main, so a fix waiting in this branch shows them a product that no longer exists, and they find the same problem again. Commit on this branch with a sentence-case message and no co-author line, run \`git rebase main\` (rerun the affected checks if main changed), and fast-forward main: \`git -C ${this.#repository} merge --ff-only ${branch(handoff.scenario)}\`. If git refuses, for example because the main checkout has uncommitted changes in the same files, do not force anything: say that the branch waits to be merged. What the journey then shows, fix and integrate the same way.`,
      ...rerun,
      `6. Reply to every item with its resolution: "fixed" with what changed and the evidence, or "blocked" only for what this checkout cannot change, with what the person must provide or decide: \`${pageCommand(this.#url)} reply <comment id> fixed "<what changed and the evidence>"\`, or \`blocked\` in place of \`fixed\`. A reply without a resolution is refused. Your latest reply counts: when the reviewer answers after it, act on the answer and reply again. Do not resolve items; the reviewer resolves them on the new runs.`,
      '7. End with a summary in four parts: Platform (each invariant you enforced, the primitive you derived, reused or refactored, its name in the canon, and the code it let you delete), Fixed (each item, what changed and the evidence), Blocked (only items this checkout cannot change, with their evidence and the remaining step), and the rerun that shows the result and whether main has it.',
      ...(notes.length ? ['', ...notes] : []), '', ...blocks, ''].join('\n'))
    return report
  }
  // Different scenarios work in parallel; one scenario takes its handoffs in order.
  async #next() {
    const handoffs = await this.handoffs()
    for (const scenario of new Set(handoffs.filter(item => item.status === 'queued').map(item => item.scenario))) {
      if (handoffs.some(item => item.scenario === scenario && ['working', 'paused'].includes(item.status))) continue
      const handoff = handoffs.filter(item => item.scenario === scenario && item.status === 'queued').sort((a, b) => a.at.localeCompare(b.at))[0]!
      // A message resumes its own session where it worked; a review uses the scenario's session.
      const settings = await this.settings(), known = handoff.session ?? settings.sessions[scenario], session = known ?? randomUUID()
      // Resuming a session that is open in a terminal would write one transcript twice.
      if (known && (await this.#with.sessions().catch((): readonly string[] => [])).includes(known)) continue
      try {
        const worktree = handoff.worktree ?? await this.#with.worktree(scenario)
        const process = await this.#with.identify(this.#with.start('claude', ['-p', '--permission-mode', 'auto',
          ...(known ? ['--resume', session] : ['--session-id', session, '-n', `Berry UX · ${scenarioName(scenario)}`]),
          '--settings', guarded(this.#repository, this.#url), '--output-format', 'stream-json', '--verbose', `${method} ${handoff.mode === 'message'
            ? handoff.round ? `Your last work is not done yet; what remains is in ${handoff.report}. Read it and act on it.`
              : `The reviewer sent you a message about your last handoff; it is in ${handoff.report}. Read it and act on it.`
            : `Take the review in ${handoff.report} into work. It lists the problems found on each step and what to do.`}`],
        {cwd: worktree, output: join(this.#directory(handoff), 'session.jsonl'), log: join(this.#directory(handoff), 'session.log'), environment: environment()}))
        if (!known) await this.#save({...settings, sessions: {...settings.sessions, [scenario]: session}})
        await this.#record({id: handoff.id, status: 'working', session, worktree, ...(process ? {process} : {})})
      } catch (error) {
        await this.#record({id: handoff.id, status: 'failed', summary: error instanceof Error ? error.message : String(error)})
      }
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
  // next queued sessions and hands off newly finished runs automatically.
  async tick(): Promise<void> {
    for (const handoff of await this.handoffs()) {
      if (handoff.status === 'assessing') {
        if (!(await Promise.all((handoff.assessing ?? []).map(process => this.#with.alive(process)))).some(Boolean)) await this.#prepare(handoff)
        continue
      }
      if (!['working', 'paused'].includes(handoff.status) || handoff.process && await this.#with.alive(handoff.process)) continue
      const events = (await readFile(join(this.#directory(handoff), 'session.jsonl'), 'utf8').catch(() => '')).split('\n')
      const result = events.map(line => {try {return JSON.parse(line) as {type?: string; is_error?: boolean; result?: string; total_cost_usd?: number}} catch {return {}}})
        .findLast(event => event.type === 'result')
      // A stop recorded meanwhile stays the outcome.
      if ((await this.handoffs()).find(item => item.id === handoff.id)?.status === 'stopped') continue
      const done = result?.result !== undefined && !result.is_error
      await this.#record({id: handoff.id, status: done ? 'done' : 'failed', ...(done ? {checked: false} : {}),
        summary: (result?.result ?? 'The session ended without a result; see session.log.').slice(0, 6000),
        ...(result?.total_cost_usd === undefined ? {} : {costUSD: result.total_cost_usd})})
    }
    for (const handoff of await this.handoffs()) if (handoff.status === 'done' && handoff.checked === false) await this.#check(handoff)
    await this.#next()
    const settings = await this.settings()
    if (!settings.auto || settings.remaining < 1) return
    const handed = (await this.handoffs()).flatMap(item => item.trials)
    for (const run of await this.#dashboard.runs()) {
      if (inProgress(run.status) || run.started < settings.since) continue
      const trials = (await this.#dashboard.trials(run)).filter(trial => !handed.some(item => item.run === run.id && item.trial === trial.id))
      if (!trials.length || trials.some(trial => trial.status === 'running')) continue
      const current = await this.settings()
      if (current.remaining < 1) return
      await this.#save({...current, remaining: current.remaining - 1, ...(current.remaining === 1 ? {auto: false} : {})})
      // A run's journeys go together; repetitions keep the newest of each scenario.
      const newest = new Map(trials.map(trial => [trial.scenario, trial]))
      await this.submit([...newest.values()].map(trial => ({run: trial.run, trial: trial.id})), 'auto')
    }
  }
}
