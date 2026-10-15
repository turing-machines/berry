import {execFile, execFileSync, spawn} from 'node:child_process'
import {closeSync, existsSync, openSync} from 'node:fs'
import {appendFile, mkdir, open, readFile, readdir, symlink, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {promisify} from 'node:util'
import {EvidenceReader, credentialName, writeJson} from '../evidence.ts'
import {readSteps} from '../steps.ts'
import {alive, identity, type ProcessIdentity} from '../nightly/process.ts'
import type {Dashboard, Trial} from './server.ts'
import {consumerAudience, designStandard} from '../audience.ts'
import {uxVersion} from '../graders/ux.ts'

// Reviewed trials are handed to Claude Code, one scenario at a time per
// scenario. Each scenario has its own worktree (branch `review/<scenario>`,
// started from main) and its own session there, which every handoff of that
// scenario resumes, so it keeps the context of earlier fixes; different
// scenarios work in parallel. A handoff covers trials of one scenario: trials
// without a current model review get one first, its findings become open
// comments of the agent, and one report lists every open comment of those
// trials step by step with the screens. The session brings its worktree up to
// date with main, fixes, rebuilds, runs the journey again into the same runs
// directory, replies to each comment and fast-forwards main with its commit.
// A reviewer can pause, resume or stop a handoff; automatic mode hands off each
// newly finished run, for a set number of runs. Handoffs are appended to
// `<root>/handoffs.jsonl`; settings live in `<root>/settings.json`.

export type Selection = Readonly<{run: string; trial: string; scenario: string}>
export type Handoff = Readonly<{
  id: string; at: string; mode: 'review' | 'auto' | 'message'; scenario: string; trials: readonly Selection[]
  status: 'assessing' | 'queued' | 'working' | 'paused' | 'done' | 'failed' | 'stopped' | 'empty'
  assessing?: readonly ProcessIdentity[]; process?: ProcessIdentity; session?: string; worktree?: string
  report?: string; message?: string; summary?: string; costUSD?: number
}>
export type Settings = Readonly<{auto: boolean; remaining: number; limit: number; since: string; sessions: Readonly<Record<string, string>>}>
type Start = (command: string, args: readonly string[], options: Readonly<{cwd: string; output: string; log: string; environment: NodeJS.ProcessEnv}>) => number
type Collaborators = Readonly<{
  start: Start
  identify: (pid: number) => Promise<ProcessIdentity | undefined>
  alive: (process: ProcessIdentity) => Promise<boolean>
  signal: (process: ProcessIdentity, signal: NodeJS.Signals) => Promise<void>
  sessions: () => Promise<readonly string[]>
  worktree: (scenario: string) => Promise<string>
}>

// A session and its model reviews outlive the page that started them. On
// Linux the page runs inside a workload whose cgroup is ended with it, so they
// start as transient systemd user services instead; a detached child would
// share that cgroup.
const startProcess: Start = (command, args, options) => {
  if (process.platform !== 'linux') {
    const output = openSync(options.output, 'w'), log = openSync(options.log, 'w')
    try {
      const child = spawn(command, args, {cwd: options.cwd, detached: true, stdio: ['ignore', output, log], env: options.environment})
      child.on('error', () => {})
      child.unref()
      if (!child.pid) throw new Error('Could not start ' + command)
      return child.pid
    } finally {closeSync(output); closeSync(log)}
  }
  const executable = command.includes('/') ? command
    : (options.environment.PATH ?? '').split(':').map(directory => join(directory, command)).find(path => existsSync(path))
  if (!executable) throw new Error('Command is not on PATH: ' + command)
  const unit = `berry-ux-${randomUUID()}`
  execFileSync('systemd-run', ['--user', '--unit', unit, '--collect', '--quiet', `--property=WorkingDirectory=${options.cwd}`,
    `--property=StandardOutput=file:${options.output}`, `--property=StandardError=file:${options.log}`,
    ...Object.entries(options.environment).flatMap(([key, value]) => value === undefined || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? [] : [`--setenv=${key}=${value}`]),
    '--', executable, ...args], {stdio: 'ignore', timeout: 30000})
  const pid = Number(execFileSync('systemctl', ['--user', 'show', '--property=MainPID', '--value', unit], {encoding: 'utf8', timeout: 30000}).trim())
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`${command} ended before it could be observed; see ${options.log}`)
  return pid
}
// Pause, resume and stop reach the whole process tree: a session's builds and
// journeys are its descendants. A signal goes only to the recorded process
// itself, never to a later process that reused its PID.
const signalTree = async (owner: ProcessIdentity, signal: NodeJS.Signals) => {
  if (!await alive(owner)) return
  const children = new Map<number, number[]>()
  if (process.platform === 'linux') for (const entry of (await readdir('/proc')).filter(entry => /^\d+$/.test(entry))) {
    const stat = await readFile(`/proc/${entry}/stat`, 'utf8').catch(() => '')
    const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
    if (parent) children.set(parent, [...children.get(parent) ?? [], Number(entry)])
  }
  const tree = [owner.pid]
  for (let index = 0; index < tree.length; index++) tree.push(...children.get(tree[index]!) ?? [])
  for (const pid of tree) try {process.kill(pid, signal)} catch {/* The process already ended. */}
}
// Sessions Claude Code currently runs, interactive or in the background.
const openSessions = async () => {
  const {stdout} = await promisify(execFile)('claude', ['agents', '--json'], {timeout: 30000, maxBuffer: 4194304})
  return (JSON.parse(stdout) as {sessionId?: string}[]).flatMap(item => item.sessionId ? [item.sessionId] : [])
}
const scenarioName = (path: string) => path.split('/').pop()!.replace(/\.ts$/, '')
const branch = (scenario: string) => `review/${scenarioName(scenario)}`
// A scenario's worktree sits beside the main checkout and, like the other
// worktrees, shares its installed dependencies.
const worktreeOf = (repository: string) => async (scenario: string) => {
  const path = join(dirname(repository), `berry-review-${scenarioName(scenario)}`)
  if (existsSync(path)) return path
  const git = (...args: string[]) => promisify(execFile)('git', ['-C', repository, ...args], {timeout: 120000})
  const exists = await git('rev-parse', '--verify', '--quiet', `refs/heads/${branch(scenario)}`).then(() => true, () => false)
  await git('worktree', 'add', ...(exists ? [path, branch(scenario)] : ['-b', branch(scenario), path, 'main']))
  for (const modules of ['node_modules', 'clients/app/node_modules', 'clients/ui-kit/node_modules'])
    if (existsSync(join(repository, modules))) await symlink(join(repository, modules), join(path, modules))
  return path
}
// Reviews and sessions get the page's environment without credentials: they
// stay out of command lines, and the evaluation commands read the repository's
// credential file themselves. Without an API key, the session signs in as the
// person's Claude Code.
const environment = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !credentialName(key)))
const active = new Set(['assessing', 'queued', 'working', 'paused'])
const defaults: Settings = {auto: false, remaining: 0, limit: 3, since: '', sessions: {}}

export class Iterations {
  readonly #dashboard: Dashboard
  readonly #repository: string
  readonly #url: string
  readonly #with: Collaborators
  #writes: Promise<unknown> = Promise.resolve()
  constructor(dashboard: Dashboard, repository: string, url: string, options: Partial<Collaborators> = {}) {
    this.#dashboard = dashboard; this.#repository = repository; this.#url = url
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
      const worktree = join(dirname(this.#repository), `berry-review-${scenarioName(scenario)}`), exists = existsSync(worktree)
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
  async submit(selection: readonly Readonly<{run: string; trial: string}>[], mode: Handoff['mode'] = 'review'): Promise<Handoff[]> {
    if (!selection.length) throw new Error('Select at least one finished trial')
    const trials = await Promise.all(selection.map(item => this.#dashboard.locate(item.run, item.trial)))
    if (trials.some(trial => trial.status === 'running')) throw new Error('A selected trial is still running')
    const busy = (await this.handoffs()).filter(item => active.has(item.status)).flatMap(item => item.trials)
    if (trials.some(trial => busy.some(item => item.run === trial.run && item.trial === trial.id))) throw new Error('A selected trial is already handed off')
    const submitted: Handoff[] = []
    for (const scenario of new Set(trials.map(trial => trial.scenario))) {
      const own = trials.filter(trial => trial.scenario === scenario)
      const handoff: Handoff = {id: randomUUID(), at: new Date().toISOString(), mode, scenario, status: 'assessing',
        trials: own.map(trial => ({run: trial.run, trial: trial.id, scenario}))}
      await mkdir(this.#directory(handoff), {recursive: true})
      // Trials without a review by the current model review get one before the report.
      const assessing: ProcessIdentity[] = []
      for (const trial of own) {
        const judge = (await this.#dashboard.trial(trial.run, trial.id)).grades.find(grade => grade.id === 'ux')
        if (judge?.metrics.steps && judge.version === uxVersion) continue
        const name = `assess-${trial.run}-${trial.id}`
        const process = await this.#with.identify(this.#with.start(globalThis.process.execPath, ['--env-file-if-exists=.env', 'scripts/eval.ts', 'assess', trial.directory],
          {cwd: this.#repository, output: join(this.#directory(handoff), name + '.json'), log: join(this.#directory(handoff), name + '.log'), environment: environment()}))
        if (process) assessing.push(process)
      }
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
    await mkdir(this.#directory(handoff), {recursive: true})
    await writeFile(report, ['# Message from the reviewer', '',
      `About your handoff of ${handoff.trials.map(trial => `${scenarioName(trial.scenario)} (${trial.run})`).join(', ')}.`,
      ...(previous.report ? [`Its report, with the goal and the rules for checks, rebuild, rerun, replies and merging, is ${previous.report}; they still apply.`] : []), '',
      '## Message', '', handoff.message!, ''].join('\n'))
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
  async #prepare(handoff: Handoff): Promise<Handoff> {
    const comments = await this.#dashboard.comments(), notes: string[] = []
    for (const selected of handoff.trials) {
      const view = await this.#dashboard.trial(selected.run, selected.trial), judge = view.grades.find(grade => grade.id === 'ux')
      if (!judge?.metrics.steps) notes.push(`The model review of ${scenarioName(selected.scenario)} (${selected.run}) did not complete: ${judge?.explanation ?? 'no review'}`)
      // A finding the reviewer has seen on this run keeps its decision; a new one becomes an open comment.
      for (const finding of view.findings) {
        if (!finding.step) continue
        const text = finding.also.length ? `${finding.summary} Also seen on steps ${finding.also.join(', ')}.` : finding.summary
        if (!comments.some(comment => comment.origin === 'model' && comment.run === selected.run && comment.trial === selected.trial
          && comment.step === finding.step && comment.text === text))
          await this.#dashboard.comment({author: 'agent', origin: 'model', scenario: selected.scenario, step: finding.step, run: selected.run, trial: selected.trial, text})
      }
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
    // Comments belong to the run they were written on; a later run starts without them.
    const open = (await this.#dashboard.comments()).filter(comment => comment.status === 'open'
      && handoff.trials.some(item => item.run === comment.run && item.trial === comment.trial))
    if (!open.length) return undefined
    const directory = this.#directory(handoff)
    const marks = new Set(await readdir(join(this.#dashboard.root, 'marks')).catch(() => [] as string[]))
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
        ...comment.replies.map(reply => `  - Reply (${reply.author === 'user' ? 'reviewer' : 'agent'}): ${reply.text}`)].join('\n')
    }
    // Requirements first, then hypotheses.
    const listed = (comments: readonly (typeof open)[number][]) => {
      const reviewer = comments.filter(comment => comment.origin !== 'model' || comment.author === 'user'), model = comments.filter(comment => !reviewer.includes(comment))
      return [...(reviewer.length ? ['Reviewer:', ...reviewer.map(item)] : []), ...(reviewer.length && model.length ? [''] : []),
        ...(model.length ? ['Model findings (hypotheses):', ...model.map(item)] : [])]
    }
    // One rerun per suite runs all of its selected journeys with one desktop preparation.
    const suites = new Map<string, string[]>(), unlisted: string[] = []
    for (const file of (await readdir(join(this.#repository, 'evals/suites')).catch(() => [] as string[])).filter(file => file.endsWith('.json')).sort()) {
      const cases = (JSON.parse(await readFile(join(this.#repository, 'evals/suites', file), 'utf8')) as {cases?: {scenario: string}[]}).cases ?? []
      for (const {scenario} of handoff.trials) if (cases.some(item => item.scenario === scenario) && ![...suites.values()].flat().includes(scenario))
        suites.set('evals/suites/' + file, [...suites.get('evals/suites/' + file) ?? [], scenario])
    }
    for (const {scenario} of handoff.trials) if (![...suites.values()].flat().includes(scenario)) unlisted.push(scenario)
    const reruns = [...suites].map(([suite, scenarios]) => `   \`npm run eval -- suite ${suite} --cases ${scenarios.join(',')} --desktop clients/desktop/release/win-unpacked --output ${this.#dashboard.root}/$(date +%Y%m%d-%H%M)-${scenarioName(handoff.scenario)}\``)
    const sections: string[] = []
    for (const selected of handoff.trials) {
      const trial = await this.#dashboard.locate(selected.run, selected.trial)
      const reader = await EvidenceReader.open(join(trial.directory, 'evidence')), steps = await readSteps(reader)
      const {description} = reader.index.entries.some(entry => entry.name === 'scenario') ? await reader.json<{description: string}>('scenario') : {description: ''}
      const own = open.filter(comment => comment.run === selected.run && comment.trial === selected.trial)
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
          `Platform errors: ${step.errors.length ? JSON.stringify(step.errors) : 'none'}`, '', ...listed(comments))
      }
      sections.push(parts.join('\n'))
    }
    const report = join(directory, 'report.md')
    await writeFile(report, [`# UX review: ${handoff.trials.map(item => scenarioName(item.scenario)).join(', ')}`, '',
      '## Goal', '',
      `Berry must be a consumer-grade product. ${consumerAudience}`, '',
      `${designStandard} Fix the product the way they would: remove what they would remove, redo what they would redo. Prefer removing, hiding, merging and simplifying over adding controls, settings or explanations; let the product decide what it can decide itself; use plain words everywhere. Keep safety, authority and data guarantees; when one needs the person\'s decision, ask for it once, in plain words.`, '',
      'Reviewer comments are requirements. Model findings are hypotheses: change the product only for a real problem this audience meets.', '',
      '## What to do', '',
      `This checkout is the worktree of ${scenarioName(handoff.scenario)} on branch \`${branch(handoff.scenario)}\`. Work only here; the main checkout at ${this.#repository} is touched only by the final merge.`, '',
      '1. Bring the worktree up to date: commit anything an earlier handoff left uncommitted, then `git rebase main`, resolving conflicts so both sides keep their intent.',
      '2. Read every item below and look at its step\'s screen. For a comment with marked areas, look at its marked screen: the red boxes show exactly what it is about. Fix the product following AGENTS.md and the governing subsystem documents.',
      '3. Run the affected tests, then rebuild the desktop distribution: `npm run desktop:build -- win32 x64`.',
      '4. Run the journeys again so the reviewer sees the new screens:', ...reruns,
      ...unlisted.map(scenario => `   No controlled suite lists ${scenario}; say that this journey could not be run again.`),
      `5. Reply to every item with what changed, or why nothing changed: \`curl -s -X POST ${this.#url}api/comments -H 'content-type: application/json' -d '{"ref": "<comment id>", "author": "agent", "text": "<reply>"}'\`. Do not resolve items; the reviewer resolves them on the new runs.`,
      `6. When the checks, the build and the rerun pass, commit on this branch with a sentence-case message and no co-author line, run \`git rebase main\` again (rerun the affected checks if main changed), and fast-forward main: \`git -C ${this.#repository} merge --ff-only ${branch(handoff.scenario)}\`. If git refuses, for example because the main checkout has uncommitted changes in the same files, do not force anything: say that the branch waits to be merged.`,
      '7. End with a short summary of what changed, whether main has it, and what remains.',
      ...(notes.length ? ['', ...notes] : []), '', ...sections, ''].join('\n'))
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
          '--output-format', 'stream-json', '--verbose', handoff.mode === 'message'
            ? `The reviewer sent you a message about your last handoff; it is in ${handoff.report}. Read it and act on it.`
            : `Take the UX review in ${handoff.report} into work. It lists the problems found on each step and what to do.`],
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
      // A run's journeys go together; repetitions keep the newest of each scenario.
      const newest = new Map(trials.map(trial => [trial.scenario, trial]))
      await this.submit([...newest.values()].map(trial => ({run: trial.run, trial: trial.id})), 'auto')
    }
  }
}
