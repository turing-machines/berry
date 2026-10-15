import {existsSync} from 'node:fs'
import {appendFile, mkdir, readFile, readdir, stat} from 'node:fs/promises'
import {basename, dirname, join} from 'node:path'
import {alive, identity, type ProcessIdentity} from '../nightly/process.ts'
import {environment, startProcess, type Start} from './processes.ts'
import type {Dashboard} from './server.ts'
import {inProgress} from '../runner.ts'

// The scenarios a person can run from the review page: every case of the
// repository's controlled suites, and every live scenario whose journey records
// steps for review. Suites admit no live models, so a live scenario runs on
// the evaluation's explicit live path, `npm run eval -- run`, with the
// repository's credentials, and spends model credits. A run uses the main
// checkout's desktop distribution and writes into the runs directory.
// Different scenarios run in parallel; one scenario runs once at a time. A run
// takes its harness from the main checkout, so a distribution built before one
// of its source files last changed is reported as outdated and can be rebuilt
// there (`npm run desktop:build`); runs and a rebuild never overlap. A run logs
// at the trace level, so its platform logs hold everything a review may need.
// A review session runs its journeys here too, from its own worktree with the
// desktop it built there: the page owns the run, so it goes on when the
// session is paused or stopped. Launches and builds are appended to
// `<root>/launches/launches.jsonl`.

export type Scenario = Readonly<{scenario: string; name: string; suite: string | null; desktop: boolean; steps: boolean; live: boolean}>
// `checkout` is the review worktree a launch ran from, when it was not the main checkout.
type Launch = Readonly<{run: string; scenario: string; at: string; process?: ProcessIdentity; checkout?: string}>
const building = '(desktop build)'
// Files the desktop distribution is built from, without dependencies and build
// outputs. The build takes the working tree, so a commit of content it already
// had changes no file and does not make it outdated.
const sources = ['clients', 'server', 'machine', 'components', 'composition', 'adapters', 'bundles', 'assemblies', 'native', 'utils',
  'examples/machines', 'distribution.yaml', 'package.json', 'package-lock.json']
const outputs = new Set(['node_modules', 'release', 'generated', 'dist', 'runtime', '.build-cache'])
type LaunchState = Readonly<{run: string; at: string; state: 'starting' | 'running' | 'failed' | 'finished'; status?: string; checkout?: string}>
// A scenario's review worktree sits beside the main checkout.
export const reviewCheckout = (repository: string, scenario: string) => join(dirname(repository), `berry-review-${scenario.split('/').pop()!.replace(/\.ts$/, '')}`)

const distribution = 'clients/desktop/release/win-unpacked'
// The evaluation command that runs scenarios of one suite, or one live scenario.
const command = (entry: Scenario, cases: readonly string[], output: string) => entry.live
  ? ['run', entry.scenario, ...(entry.desktop ? ['--desktop', distribution] : []), '--output', output]
  : ['suite', entry.suite!, '--cases', cases.join(','), ...(entry.desktop ? ['--desktop', distribution] : []), '--output', output]

export class Scenarios {
  readonly #dashboard: Dashboard
  readonly #repository: string
  readonly #start: Start
  readonly #identify: (pid: number) => Promise<ProcessIdentity | undefined>
  readonly #alive: (process: ProcessIdentity) => Promise<boolean>
  #changed: {at: number; since: string; value: Promise<{count: number; newest: {path: string; at: string} | null}>} | undefined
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
    return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as Launch)
  }
  // A launch is starting until its run records itself, and running until that run finishes.
  // A build is running while its process lives, and finished when it left a newer distribution.
  async #state(launch: Launch): Promise<LaunchState> {
    if (launch.scenario === building) {
      if (launch.process && await this.#alive(launch.process)) return {run: launch.run, at: launch.at, state: 'running'}
      const built = await this.#built()
      return {run: launch.run, at: launch.at, state: built && built > launch.at ? 'finished' : 'failed'}
    }
    const run = (await this.#dashboard.runs()).find(item => item.id === launch.run), from = launch.checkout ? {checkout: launch.checkout} : {}
    if (run) return {run: launch.run, at: launch.at, state: inProgress(run.status) ? 'running' : 'finished', status: run.status, ...from}
    return {run: launch.run, at: launch.at, state: launch.process && await this.#alive(launch.process) ? 'starting' : 'failed', ...from}
  }
  async state(run: string): Promise<LaunchState> {
    const launch = (await this.#launches()).find(item => item.run === run)
    if (!launch) throw new Error('Unknown launch')
    return this.#state(launch)
  }
  async #built(checkout = this.#repository): Promise<string | null> {
    return stat(join(checkout, distribution, 'resources', 'app.asar')).then(info => info.mtime.toISOString(), () => null)
  }
  // Source files changed after `since`, and the newest; the page asks every
  // few seconds, so one walk serves ten seconds.
  #sourcesChanged(since: string) {
    if (this.#changed?.since === since && Date.now() - this.#changed.at < 10000) return this.#changed.value
    const value = (async () => {
      const after = Date.parse(since)
      let count = 0, newest: {path: string; at: string} | null = null
      const visit = async (path: string): Promise<void> => {
        const info = await stat(join(this.#repository, path)).catch(() => undefined)
        if (info?.isDirectory()) {for (const entry of await readdir(join(this.#repository, path))) if (!outputs.has(entry)) await visit(`${path}/${entry}`)}
        else if (info && info.mtimeMs > after && !path.endsWith('.test.ts')) {
          count++
          if (!newest || info.mtime.toISOString() > newest.at) newest = {path, at: info.mtime.toISOString()}
        }
      }
      for (const path of sources) await visit(path)
      return {count, newest}
    })()
    this.#changed = {at: Date.now(), since, value}
    return value
  }
  // The main checkout's desktop distribution: when it was built, the source
  // files changed since, and the latest rebuild.
  async build() {
    const at = await this.#built(), latest = (await this.#launches()).filter(launch => launch.scenario === building).at(-1)
    const changed = at ? await this.#sourcesChanged(at) : {count: 0, newest: null}
    return {at, outdated: changed.count > 0, changed, rebuild: latest ? await this.#state(latest) : null}
  }
  // A rebuild of the main checkout waits for the runs that use its distribution.
  async #busy(): Promise<string | undefined> {
    for (const launch of await this.#launches()) if (!launch.checkout && ['starting', 'running'].includes((await this.#state(launch)).state))
      return launch.scenario === building ? 'The desktop is being rebuilt' : `${launch.run} is running`
    return undefined
  }
  async rebuild(): Promise<{run: string}> {
    const busy = await this.#busy()
    if (busy) throw new Error(`${busy}; rebuild when it ends`)
    return this.#launch(building, 'desktop-build', () => ['scripts/desktop-build.ts', 'win32', 'x64'])
  }
  async #launch(scenario: string, name: string, args: (run: string) => readonly string[], variables: NodeJS.ProcessEnv = {}, checkout = this.#repository): Promise<{run: string}> {
    const at = new Date(), local = new Date(at.getTime() - at.getTimezoneOffset() * 60000)
    const run = `${local.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${name}`, directory = join(this.#dashboard.root, 'launches')
    await mkdir(directory, {recursive: true})
    const pid = this.#start(process.execPath, args(run),
      {cwd: checkout, output: join(directory, `${run}.log`), log: join(directory, `${run}.err`), environment: {...environment(), ...variables}})
    const owner = await this.#identify(pid)
    await appendFile(join(directory, 'launches.jsonl'), JSON.stringify({run, scenario, at: at.toISOString(), ...(owner ? {process: owner} : {}),
      ...(checkout !== this.#repository ? {checkout} : {})}) + '\n', {mode: 0o600})
    return {run}
  }
  // What a launch wrote before its run could record itself.
  async log(run: string): Promise<string> {
    if (!(await this.#launches()).some(launch => launch.run === run)) throw new Error('Unknown launch')
    const read = (name: string) => readFile(join(this.#dashboard.root, 'launches', name), 'utf8').catch(() => '')
    return ((await read(`${run}.log`)) + (await read(`${run}.err`))).slice(-20000)
  }
  async list() {
    const launches = (await this.#launches()).filter(launch => launch.scenario !== building)
    return Promise.all((await this.#catalog()).map(async scenario => {
      const latest = launches.filter(launch => launch.scenario === scenario.scenario).at(-1)
      return {...scenario, launch: latest ? await this.#state(latest) : null}
    }))
  }
  // A scenario runs from the main checkout, or from a review worktree with the
  // harness, journeys and desktop distribution of that worktree. Credentials
  // come from the main checkout's credential file.
  async run(scenario: unknown, checkout: unknown = this.#repository): Promise<{run: string}> {
    const entry = (await this.#catalog()).find(item => item.scenario === scenario)
    if (!entry) throw new Error('Unknown scenario')
    if (checkout !== this.#repository && (typeof checkout !== 'string' || dirname(checkout) !== dirname(this.#repository)
      || !basename(checkout).startsWith('berry-review-') || !existsSync(checkout))) throw new Error('A scenario runs from the main checkout or a review worktree beside it')
    const previous = (await this.#launches()).filter(launch => launch.scenario === entry.scenario).at(-1)
    if (previous && ['starting', 'running'].includes((await this.#state(previous)).state)) throw new Error(`${entry.name} is already running; run it when ${previous.run} ends`)
    if (entry.desktop && !await this.#built(checkout)) throw new Error(`No desktop distribution is built in ${checkout}`)
    const rebuild = (await this.#launches()).filter(launch => launch.scenario === building).at(-1)
    if (checkout === this.#repository && rebuild && (await this.#state(rebuild)).state === 'running') throw new Error('The desktop is being rebuilt; run when it ends')
    return this.#launch(entry.scenario, entry.name, run => [`--env-file-if-exists=${join(this.#repository, '.env')}`, 'scripts/eval.ts',
      ...command(entry, [entry.scenario], join(this.#dashboard.root, run))], {BERRY_LOG: 'trace'}, checkout)
  }
}
