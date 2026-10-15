import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {appendFile, mkdir, readFile, readdir} from 'node:fs/promises'
import {basename, dirname, join} from 'node:path'
import {promisify} from 'node:util'
import {alive, identity, type ProcessIdentity} from '../nightly/process.ts'
import {environment, startProcess, type Start} from './processes.ts'
import type {Dashboard} from './server.ts'
import {inProgress} from '../runner.ts'

// The scenarios a person can run from the review page: every case of the
// repository's controlled suites, and every live scenario whose journey records
// steps for review. Suites admit no live models, so a live scenario runs on
// the evaluation's explicit live path, `npm run eval -- run`, with the
// repository's credentials, and spends model credits. A run writes into the
// runs directory and logs at the trace level, so its platform logs hold
// everything a review may need. Different scenarios run in parallel; one
// scenario runs once at a time.
// A run tests the current source of its checkout: a desktop scenario first
// builds that checkout's desktop distribution (`npm run desktop:build`, which
// reuses every unchanged step), then runs on it. The build and the run's
// preparation, which snapshots the source and copies the distribution, write
// and read the same files, so within one checkout one launch at a time builds
// and prepares; the others wait for it. A review session runs its journeys here
// too, from its own worktree: the page owns the run, so it goes on when the
// session is paused or stopped. Launches are appended to
// `<root>/launches/launches.jsonl`.

// `newer` counts the commits of main after it that change the product.
export type Revision = Readonly<{commit: string; merged: boolean; newer: number | null; branch: string | null}>
export type Scenario = Readonly<{scenario: string; name: string; suite: string | null; desktop: boolean; steps: boolean; live: boolean}>
// A launch waits for its checkout until it starts with a process, or fails
// with a reason. `checkout` is the review worktree it runs from, when it is
// not the main checkout.
type Launch = Readonly<{run: string; scenario: string; at: string; desktop: boolean; args: readonly string[]; checkout?: string
  process?: ProcessIdentity; failed?: string}>
type LaunchState = Readonly<{run: string; at: string; state: 'waiting' | 'starting' | 'running' | 'failed' | 'finished'; status?: string; checkout?: string}>
// A scenario's review worktree sits beside the main checkout.
export const reviewCheckout = (repository: string, scenario: string) => join(dirname(repository), `berry-review-${scenario.split('/').pop()!.replace(/\.ts$/, '')}`)
// Where the product lives: a commit that changes none of these leaves the product as it was.
const product = ['clients', 'server', 'machine', 'components', 'composition', 'adapters', 'bundles', 'assemblies', 'native', 'utils',
  'examples/machines', 'distribution.yaml', 'package.json', 'package-lock.json']

const distribution = 'clients/desktop/release/win-unpacked'
// The evaluation command that runs scenarios of one suite, or one live scenario.
const command = (entry: Scenario, cases: readonly string[], output: string) => entry.live
  ? ['run', entry.scenario, ...(entry.desktop ? ['--desktop', distribution] : []), '--output', output]
  : ['suite', entry.suite!, '--cases', cases.join(','), ...(entry.desktop ? ['--desktop', distribution] : []), '--output', output]
// A desktop launch builds, then replaces itself with the run.
const buildThenRun = 'node="$1"; shift; "$node" scripts/desktop-build.ts win32 x64 && exec "$node" "$@"'

export class Scenarios {
  readonly #dashboard: Dashboard
  readonly #repository: string
  readonly #start: Start
  readonly #identify: (pid: number) => Promise<ProcessIdentity | undefined>
  readonly #alive: (process: ProcessIdentity) => Promise<boolean>
  readonly #revisions = new Map<string, Promise<Revision>>()
  // Requests and the periodic tick decide on the same launches one at a time,
  // so a waiting launch starts once.
  #turn: Promise<unknown> = Promise.resolve()
  constructor(dashboard: Dashboard, repository: string, options: Readonly<{start?: Start; identify?: (pid: number) => Promise<ProcessIdentity | undefined>
    alive?: (process: ProcessIdentity) => Promise<boolean>}> = {}) {
    this.#dashboard = dashboard; this.#repository = repository; this.#start = options.start ?? startProcess
    this.#identify = options.identify ?? (pid => identity(pid).catch(() => undefined)); this.#alive = options.alive ?? alive
  }
  async #catalog(): Promise<Scenario[]> {
    const found = new Map<string, Scenario>()
    // A scenario records steps when one of its journeys wraps actions in `session.step`.
    const describe = async (scenario: string) => {
      const source = await readFile(join(this.#repository, scenario), 'utf8').catch(() => '')
      const journeys = await Promise.all([...new Set(source.match(/evals\/journeys\/[a-z0-9-]+\.ts/g) ?? [])]
        .map(journey => readFile(join(this.#repository, journey), 'utf8').catch(() => '')))
      return {name: scenario.split('/').pop()!.replace(/\.ts$/, ''), desktop: /boundary:\s*'desktop'/.test(source),
        steps: journeys.some(text => text.includes('session.step(')), live: /modelMode:\s*'live'/.test(source)}
    }
    const files = (await readdir(join(this.#repository, 'evals/suites')).catch(() => [] as string[])).filter(file => file.endsWith('.json')).sort()
    for (const file of files) {
      const cases = (JSON.parse(await readFile(join(this.#repository, 'evals/suites', file), 'utf8')) as {cases?: {scenario: string}[]}).cases ?? []
      for (const {scenario} of cases) if (!found.has(scenario)) found.set(scenario, {scenario, suite: `evals/suites/${file}`, ...await describe(scenario), live: false})
    }
    for (const file of (await readdir(join(this.#repository, 'evals/scenarios')).catch(() => [] as string[])).filter(file => file.endsWith('.ts'))) {
      const scenario = `evals/scenarios/${file}`, described = await describe(scenario)
      if (!found.has(scenario) && described.live && described.steps) found.set(scenario, {scenario, suite: null, ...described})
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
  }
  // Whether the page can run a scenario.
  async listed(scenario: string): Promise<boolean> {return (await this.#catalog()).some(item => item.scenario === scenario)}
  async #launches(): Promise<Launch[]> {
    const text = await readFile(join(this.#dashboard.root, 'launches', 'launches.jsonl'), 'utf8').catch(error => {if (error.code === 'ENOENT') return ''; throw error})
    const launches = new Map<string, Launch>()
    for (const line of text.split('\n').filter(Boolean)) {
      const entry = JSON.parse(line) as Launch
      launches.set(entry.run, {...launches.get(entry.run), ...entry})
    }
    return [...launches.values()]
  }
  #record(entry: Partial<Launch> & Readonly<{run: string}>) {
    return appendFile(join(this.#dashboard.root, 'launches', 'launches.jsonl'), JSON.stringify(entry) + '\n', {mode: 0o600})
  }
  // A launch waits until it starts, is starting until its run records itself,
  // and is running until that run finishes.
  async #state(launch: Launch): Promise<LaunchState> {
    const known = {run: launch.run, at: launch.at, ...(launch.checkout ? {checkout: launch.checkout} : {})}
    if (launch.failed) return {...known, state: 'failed'}
    if (!launch.process) return {...known, state: 'waiting'}
    const run = (await this.#dashboard.runs()).find(item => item.id === launch.run)
    if (run) return {...known, state: inProgress(run.status) ? 'running' : 'finished', status: run.status}
    return {...known, state: await this.#alive(launch.process) ? 'starting' : 'failed'}
  }
  async state(run: string): Promise<LaunchState> {
    const launch = (await this.#launches()).find(item => item.run === run)
    if (!launch) throw new Error('Unknown launch')
    return this.#state(launch)
  }
  // What a launch wrote before its run could record itself: its build, and why it failed.
  async log(run: string): Promise<string> {
    const launch = (await this.#launches()).find(item => item.run === run)
    if (!launch) throw new Error('Unknown launch')
    const read = (name: string) => readFile(join(this.#dashboard.root, 'launches', name), 'utf8').catch(() => '')
    return ((launch.failed ? launch.failed + '\n' : '') + (await read(`${run}.log`)) + (await read(`${run}.err`))).slice(-20000)
  }
  async list() {
    const launches = await this.#launches()
    return Promise.all((await this.#catalog()).map(async scenario => {
      const latest = launches.filter(launch => launch.scenario === scenario.scenario).at(-1)
      return {...scenario, launch: latest ? await this.#state(latest) : null}
    }))
  }
  // A scenario runs from the main checkout, or from a review worktree with that
  // worktree's harness, journeys and desktop build. Credentials come from the
  // main checkout's credential file.
  run(scenario: unknown, checkout: unknown = this.#repository): Promise<{run: string}> {return this.#exclusive(() => this.#request(scenario, checkout))}
  tick(): Promise<void> {return this.#exclusive(() => this.#tick())}
  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#turn.then(work)
    this.#turn = next.catch(() => {})
    return next
  }
  async #request(scenario: unknown, checkout: unknown): Promise<{run: string}> {
    const entry = (await this.#catalog()).find(item => item.scenario === scenario)
    if (!entry) throw new Error('Unknown scenario')
    if (checkout !== this.#repository && (typeof checkout !== 'string' || dirname(checkout) !== dirname(this.#repository)
      || !basename(checkout).startsWith('berry-review-') || !existsSync(checkout))) throw new Error('A scenario runs from the main checkout or a review worktree beside it')
    const previous = (await this.#launches()).filter(launch => launch.scenario === entry.scenario).at(-1)
    if (previous && ['waiting', 'starting', 'running'].includes((await this.#state(previous)).state)) throw new Error(`${entry.name} is already running; run it when ${previous.run} ends`)
    const at = new Date(), local = new Date(at.getTime() - at.getTimezoneOffset() * 60000)
    const run = `${local.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${entry.name}`
    await mkdir(join(this.#dashboard.root, 'launches'), {recursive: true})
    await this.#record({run, scenario: entry.scenario, at: at.toISOString(), desktop: entry.desktop, ...(checkout !== this.#repository ? {checkout} : {}),
      args: [`--env-file-if-exists=${join(this.#repository, '.env')}`, 'scripts/eval.ts', ...command(entry, [entry.scenario], join(this.#dashboard.root, run))]})
    await this.#tick()
    return {run}
  }
  // Called periodically: starts each waiting launch once no other launch of its
  // checkout is building or preparing.
  async #tick(): Promise<void> {
    const launches = await this.#launches(), states = new Map(await Promise.all(launches.map(async launch => [launch.run, await this.#state(launch)] as const)))
    const preparing = new Set(launches.filter(launch => {
      const state = states.get(launch.run)!
      return state.state === 'starting' || state.state === 'running' && state.status !== 'running'
    }).map(launch => launch.checkout ?? this.#repository))
    for (const launch of launches.filter(item => states.get(item.run)!.state === 'waiting')) {
      const checkout = launch.checkout ?? this.#repository
      if (preparing.has(checkout)) continue
      preparing.add(checkout)
      const directory = join(this.#dashboard.root, 'launches'), output = join(directory, `${launch.run}.log`), log = join(directory, `${launch.run}.err`)
      try {
        const pid = launch.desktop
          ? this.#start('/bin/sh', ['-c', buildThenRun, 'launch', process.execPath, ...launch.args], {cwd: checkout, output, log, environment: {...environment(), BERRY_LOG: 'trace'}})
          : this.#start(process.execPath, launch.args, {cwd: checkout, output, log, environment: {...environment(), BERRY_LOG: 'trace'}})
        const owner = await this.#identify(pid)
        await this.#record({run: launch.run, ...(owner ? {process: owner} : {failed: 'The launch ended before it could be observed'})})
      } catch (error) {
        await this.#record({run: launch.run, failed: error instanceof Error ? error.message : String(error)})
      }
    }
  }
  // Where a tested commit stands against main: whether main has it, and how
  // many later commits of main change the product; otherwise the branch that
  // holds it.
  revision(commit: string): Promise<Revision> {
    const git = (...args: string[]) => promisify(execFile)('git', ['-C', this.#repository, ...args], {timeout: 30000}).then(({stdout}) => stdout.trim())
    return git('rev-parse', 'main').then(main => {
      const key = `${commit}:${main}`
      if (!this.#revisions.has(key)) this.#revisions.set(key, (async () => {
        const merged = await git('merge-base', '--is-ancestor', commit, 'main').then(() => true, () => false)
        const newer = merged ? Number(await git('rev-list', '--count', `${commit}..main`, '--', ...product)) : null
        const branch = merged ? 'main' : (await git('for-each-ref', '--contains', commit, '--format=%(refname:short)', 'refs/heads/').catch(() => '')).split('\n').find(Boolean) ?? null
        return {commit, merged, newer, branch}
      })())
      return this.#revisions.get(key)!
    }, () => ({commit, merged: false, newer: null, branch: null}))
  }
}
