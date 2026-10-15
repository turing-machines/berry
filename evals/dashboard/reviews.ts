import {appendFile, mkdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {EvidenceReader} from '../evidence.ts'
import {readSteps} from '../steps.ts'
import {alive, identity, type ProcessIdentity} from '../nightly/process.ts'
import {environment, startProcess, type Start} from './processes.ts'
import type {Dashboard, Trial} from './server.ts'

// The model review of a trial starts as soon as the trial finishes, so its
// findings are on the steps when a person reviews the run: they accept or
// reject each finding and add their own comments before handing the run off.
// Controlled suites run without credentials, so a run cannot review itself. A
// review is `npm run eval -- assess` of the trial (evals/graders/ux.ts); a
// trial that recorded no steps has nothing to review. Two reviews run at a
// time. A failed review is not retried by itself; the page or a handoff starts
// it again. Reviews are appended to `<root>/reviews/reviews.jsonl`, each one's
// output beside it.

type Review = Readonly<{run: string; trial: string; at: string; name: string; process?: ProcessIdentity}>
export type ReviewState = Readonly<{state: 'waiting' | 'reviewing' | 'reviewed' | 'failed' | 'none'; at?: string; error?: string}>
type Collaborators = Readonly<{
  start: Start
  identify: (pid: number) => Promise<ProcessIdentity | undefined>
  alive: (process: ProcessIdentity) => Promise<boolean>
}>

const key = (trial: Pick<Trial, 'run' | 'id'>) => `${trial.run}/${trial.id}`

export class Reviews {
  readonly #dashboard: Dashboard
  readonly #repository: string
  readonly #with: Collaborators
  // Trials whose automatic review is decided: reviewed, without steps, or failed.
  readonly #settled = new Set<string>()
  readonly #starting = new Map<string, Promise<ProcessIdentity | undefined>>()
  constructor(dashboard: Dashboard, repository: string, options: Partial<Collaborators> = {}) {
    this.#dashboard = dashboard; this.#repository = repository
    this.#with = {start: startProcess, identify: pid => identity(pid).catch(() => undefined), alive, ...options}
  }
  get #directory() {return join(this.#dashboard.root, 'reviews')}
  async #reviews(): Promise<Map<string, Review>> {
    const text = await readFile(join(this.#directory, 'reviews.jsonl'), 'utf8').catch(error => {if (error.code === 'ENOENT') return ''; throw error})
    return new Map(text.split('\n').filter(Boolean).map(line => JSON.parse(line) as Review).map(review => [key({run: review.run, id: review.trial}), review]))
  }
  // A trial is reviewed once its latest assessment holds a completed model review.
  async #reviewed(trial: Trial) {return !!(await this.#dashboard.assessment(trial))?.grades.find(grade => grade.id === 'ux')?.metrics?.steps}
  async #steps(trial: Trial) {
    const reader = await EvidenceReader.open(join(trial.directory, 'evidence')).catch(() => undefined)
    return !!reader && (await readSteps(reader)).length > 0
  }
  async #running(review: Review | undefined) {return !!review?.process && await this.#with.alive(review.process)}
  async state(trial: Trial): Promise<ReviewState> {
    const review = (await this.#reviews()).get(key(trial))
    if (this.#starting.has(key(trial)) || await this.#running(review)) return {state: 'reviewing', ...(review ? {at: review.at} : {})}
    if (await this.#reviewed(trial)) return {state: 'reviewed'}
    if (trial.status === 'running' || !await this.#steps(trial)) return {state: 'none'}
    if (!review) return {state: 'waiting'}
    const output = await readFile(join(this.#directory, review.name + '.log'), 'utf8').catch(() => '')
    return {state: 'failed', at: review.at, error: output.trim().split('\n').slice(-12).join('\n').slice(-3000)}
  }
  // Starts a review of the trial unless one is in progress; resolves the
  // process to wait for.
  async start(trial: Trial): Promise<ProcessIdentity | undefined> {
    if (trial.status === 'running') throw new Error('The trial is still running')
    const pending = this.#starting.get(key(trial))
    if (pending) return pending
    const review = (await this.#reviews()).get(key(trial))
    if (await this.#running(review)) return review!.process
    const starting = (async () => {
      const at = new Date().toISOString(), name = `${trial.run}-${trial.id}-${at.replace(/[-:.]/g, '')}`
      await mkdir(this.#directory, {recursive: true})
      const process = await this.#with.identify(this.#with.start(globalThis.process.execPath, ['--env-file-if-exists=.env', 'scripts/eval.ts', 'assess', trial.directory],
        {cwd: this.#repository, output: join(this.#directory, name + '.json'), log: join(this.#directory, name + '.log'), environment: environment()}))
      await appendFile(join(this.#directory, 'reviews.jsonl'), JSON.stringify({run: trial.run, trial: trial.id, at, name, ...(process ? {process} : {})}) + '\n', {mode: 0o600})
      return process
    })()
    this.#starting.set(key(trial), starting)
    try {return await starting} finally {this.#starting.delete(key(trial))}
  }
  // A handoff waits for the trial's review: the one in progress, or a new one
  // when the trial has none yet or its last one failed.
  async ensure(trial: Trial): Promise<ProcessIdentity | undefined> {
    const review = (await this.#reviews()).get(key(trial))
    if (this.#starting.has(key(trial)) || await this.#running(review)) return this.start(trial)
    if (await this.#reviewed(trial) || !await this.#steps(trial)) return undefined
    return this.start(trial)
  }
  // Called periodically: reviews each newly finished trial that recorded steps.
  async tick(): Promise<void> {
    const reviews = await this.#reviews()
    let running = 0
    for (const review of reviews.values()) if (await this.#running(review)) running++
    for (const run of await this.#dashboard.runs()) for (const trial of await this.#dashboard.trials(run)) {
      if (trial.status === 'running' || this.#settled.has(key(trial)) || this.#starting.has(key(trial))) continue
      const review = reviews.get(key(trial))
      if (await this.#running(review)) continue
      if (review || await this.#reviewed(trial) || !await this.#steps(trial)) {this.#settled.add(key(trial)); continue}
      if (running >= 2) return
      await this.start(trial)
      running++
    }
  }
}
