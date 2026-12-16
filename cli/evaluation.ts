import {emitKeypressEvents, type Key} from 'node:readline'
import {TerminalRows, terminalLine, terminalValue} from './terminal-rows.ts'
import {compareReports} from '../evals/comparison.ts'
import {listPackageCases} from '../evals/suite.ts'
import type {evaluatePackage, EvaluationProgress} from '../evals/package.ts'
import {displayUSD, EvaluationResults, seconds} from './evaluation-results.ts'
import {printResult} from './output.ts'
import {prompt} from './prompt.ts'
import {UsageError} from './arguments.ts'

// A transient view of the current trial. Final rows come only from the
// supervisor's persisted result and survive clearing or closing the live block.
class EvaluationDisplay {
  readonly interactive = Boolean(process.stdin.isTTY && process.stderr.isTTY && process.stdout.isTTY)
  readonly #cancel: () => void
  readonly #signal: AbortSignal
  #timer: NodeJS.Timeout | undefined
  #raw = false
  #flowing: boolean | null = null
  readonly #screen = new TerminalRows(process.stderr)
  #results: EvaluationResults | undefined
  #trial: Extract<EvaluationProgress, {type: 'start'}> | undefined
  #started = 0
  #events: {at: number; text: string}[] = []
  #waiting = new Set<string>()
  #details = false
  #pause: ReturnType<typeof Promise.withResolvers<void>> | undefined
  #paused = 0
  constructor(signal: AbortSignal, cancel: () => void) {this.#signal = signal; this.#cancel = cancel}

  progress(event: EvaluationProgress) {
    if (event.type === 'plan') {
      this.#results = new EvaluationResults(event.scenarios, event.repetitions, event.models.some(model => model.kind === 'evaluator'))
      console.error('\nEvaluating ' + terminalValue(event.subject, 'bold', process.stderr))
      const count = event.scenarios.length, total = this.#results.total
      console.error(`${count} case${count === 1 ? '' : 's'} × ${event.repetitions} run${event.repetitions === 1 ? '' : 's'} per case = ${total} run${total === 1 ? '' : 's'}`)
      if (event.models.length) {
        console.error('\nModels')
        for (const {kind, model, provider} of event.models) {
          console.error('  ' + (kind[0]!.toUpperCase() + kind.slice(1)).padEnd(16) + terminalValue(model + ' (' + provider + ')', 'cyan', process.stderr))
        }
      }
      console.error()
    } else if (event.type === 'result') {
      this.#screen.draw([])
      this.#trial = undefined
      console.log(this.#results!.row(event.trial, process.stdout.columns, this.#details))
    } else if (event.type === 'start') {
      if (!this.#timer && this.interactive && process.env.TERM !== 'dumb') {
        this.#raw = process.stdin.isRaw
        this.#flowing = process.stdin.readableFlowing
        emitKeypressEvents(process.stdin)
        process.stdin.on('keypress', this.#key).once('end', this.#cancel)
        this.#signal.addEventListener('abort', this.#resume, {once: true})
        process.stdin.setRawMode(true).resume()
        this.#timer = setInterval(() => this.#draw(), 1000).unref()
      }
      this.#trial = event
      this.#started = performance.now()
      this.#events = []
      this.#waiting.clear()
      this.#record('Starting ' + this.#results!.name(event.caseIndex))
    } else {
      if (event.kind === 'waiting') this.#waiting.add(event.label)
      if (event.kind === 'done' || event.kind === 'failed') this.#waiting.delete(event.label)
      this.#record(event.kind === 'phase' ? event.label : event.kind + ' · ' + event.label)
    }
    this.#draw()
  }

  #record(label: string) {
    const text = terminalLine(label)
    if (!this.#timer) {console.error(text); return}
    this.#events.push({at: performance.now(), text})
    if (this.#events.length > 8) this.#events.shift()
  }

  #key = (_text: string, key: Key) => {
    if (key.ctrl && key.name === 'c') {this.#cancel(); return}
    if (key.ctrl || key.meta || this.#signal.aborted) return
    if (key.name === 'd') this.#details = !this.#details
    if (key.name === 'p') this.#pause ??= Promise.withResolvers<void>()
    if (key.name === 'r') this.#resume()
    this.#draw()
  }
  #resume = () => {this.#pause?.resolve(); this.#pause = undefined; this.#paused = 0}
  summary(report: Awaited<ReturnType<typeof evaluatePackage>>) {return this.#results!.summary(report)}
  async beforeTrial(remaining: number) {
    while (this.#pause) {
      this.#paused = remaining
      this.#draw()
      await this.#pause.promise
    }
  }

  #draw() {
    if (!this.interactive || !this.#timer) return
    const rows: string[] = [], trial = this.#trial, last = this.#events.at(-1), now = performance.now()
    if (trial) {
      rows.push('', `${trial.finished}/${this.#results!.total} finished · 1 running · ${trial.queued} queued`)
      const state = this.#waiting.size ? 'waiting for ' + [...this.#waiting].join(', ') : last?.text
      rows.push([this.#results!.name(trial.caseIndex), this.#results!.runLabel(trial.repetition), seconds(now - this.#started), state].filter(Boolean).join(' · '))
      if (this.#details) for (const event of this.#events.slice(-Math.max(1, Math.min(8, process.stderr.rows - 10))))
        rows.push('  +' + seconds(event.at - this.#started) + '  ' + event.text)
    }
    if (this.#signal.aborted) rows.push('Cancellation requested')
    else if (this.#paused) rows.push(`Paused between trials · ${this.#paused} queued · [r] resume · [Ctrl+C] cancel`)
    else if (this.#pause) rows.push('Pause requested · active trial will finish · [r] resume')
    else if (trial) rows.push(process.stderr.columns < 55 ? 'd details  p pause  Ctrl+C cancel' : '[d] details    [p] pause after trial    [Ctrl+C] cancel')
    this.#screen.draw(rows)
  }
  close() {
    this.#resume()
    if (!this.#timer) return
    clearInterval(this.#timer)
    this.#timer = undefined
    this.#screen.draw([])
    process.stdin.off('keypress', this.#key).off('end', this.#cancel)
    this.#signal.removeEventListener('abort', this.#resume)
    process.stdin.setRawMode(this.#raw)
    if (!this.#flowing) process.stdin.pause()
  }
}

export async function compareEvaluations(baseline: string, candidate: string, options: ReadonlyMap<string, string>, signal: AbortSignal) {
  printResult('eval compare', await compareReports(baseline, candidate, signal), options)
}

export async function evaluate(path: string, options: ReadonlyMap<string, string>, signal: AbortSignal, interrupt: () => void) {
  const cases = options.get('--cases')
  if (cases === '') {
    printResult('eval', await listPackageCases(path, signal), options)
    return
  }
  const display = options.has('--json') ? undefined : new EvaluationDisplay(signal, interrupt)
  const {evaluatePackage} = await import('../evals/package.ts')
  let report: Awaited<ReturnType<typeof evaluatePackage>>
  try {
    report = await evaluatePackage(path, signal, {
      ...(options.has('--output-dir') && {outputDirectory: options.get('--output-dir')!}),
      ...(cases && {cases: cases.split(',')}), repetitions: Number(options.get('--repetitions') ?? 1),
      async live() {
        let provider = options.get('--provider'), model = options.get('--model')
        if (!provider || !model) {
          const {RuntimeTarget} = await import('./runtime-target.ts')
          const {models} = await RuntimeTarget.local().modelSettings(signal, undefined, provider)
          const selected = models.find(row => row.kind === 'generation' && !row.unavailable)
          provider ??= selected?.provider
          model ??= selected?.model
        }
        if (!provider || !model) throw new UsageError('Choose the local generation model with berry runtime models generation or pass --provider and --model.')
        return {provider, model}
      },
      async credentials() {
        const {LocalModels} = await import('../host/local-models.ts')
        return (await LocalModels.operator(signal)).source
      },
      async budget() {
        let budgetUSD = options.get('--budget-usd')
        if (!budgetUSD) {
          if (!display?.interactive) throw new UsageError('Paid model calls require a total evaluation budget. Pass --budget-usd <amount> or start berry eval in a terminal.')
          budgetUSD = (await prompt('Total evaluation budget for agent and evaluator (USD)', signal)).trim()
        }
        if (display) console.error('Total evaluation budget: ' + terminalValue(displayUSD(budgetUSD), 'bold', process.stderr) + '\n')
        return budgetUSD
      },
      ...(display && {progress: event => display.progress(event), beforeTrial: remaining => display.beforeTrial(remaining)}),
    })
  } finally {display?.close()}
  if (display) console.log(display.summary(report))
  else printResult('eval', report, options)
  if (report.status !== 'pass') process.exitCode ||= 1
}
