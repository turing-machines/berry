import type {Evidence, EvidenceReader} from './evidence.ts'
import {errorText} from '../utils/error.ts'

// A step is one user-visible action of a journey and what a person sees after
// it: the screen, its accessibility tree, the elapsed time until the journey
// observed the expected result, and the platform errors raised meanwhile.
// Reports group timings by step name across runs. Names are unique within a journey.
export type Step = Readonly<{
  index: number
  name: string
  section?: string
  started: number
  durationMs: number
  status: 'done' | 'failed'
  error?: string
  url?: string
  viewport?: Readonly<{width: number; height: number}> | null
  capture?: string
  errors: readonly unknown[]
}>

// A section is one independent part of a journey. Before every section but the
// first, the journey returns the application to its starting screen, so a
// section behaves the same whether the one before it passed or failed. A
// failure ends only its section: it is recorded, the next section runs, and the
// journey fails when it ends. One run thus shows every part of the journey for
// review, not only the part before its first failure. A failure outside a step
// keeps the screen at that moment.
export type Section = Readonly<{
  index: number
  name: string
  started: number
  durationMs: number
  status: 'passed' | 'failed'
  steps: readonly number[]
  error?: string
  step?: number
  capture?: string
}>

export type View = Readonly<{screenshot: Uint8Array; aria: string; url: string; viewport: Readonly<{width: number; height: number}> | null}>

const failureTypes = new Set(['pageerror', 'error', 'requestfailed', 'http', 'runtime-transport'])
// Cancellation is a transport outcome, not evidence of either successful or
// failed user work. Keep it in diagnostics; the journey still proves its goal.
// Recording and reviewing use this same projection without rewriting evidence.
function platformError(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const item = value as {type?: unknown; error?: unknown; aborted?: unknown}
  return failureTypes.has(String(item.type)) && !(item.type === 'requestfailed' && item.error === 'net::ERR_ABORTED'
    || item.type === 'runtime-transport' && item.aborted === true)
}
export class Steps {
  readonly #evidence: Pick<Evidence, 'json' | 'text' | 'save'>
  readonly #view: (() => Promise<View>) | undefined
  readonly #diagnostics: () => readonly unknown[]
  readonly #signal: AbortSignal | undefined
  readonly #observe: ((status: 'waiting' | 'done' | 'failed', name: string) => void) | undefined
  readonly #names = new Set<string>()
  readonly #sections: Section[] = []
  #section: string | undefined
  #failure: {index: number; error: unknown} | undefined
  constructor(evidence: Pick<Evidence, 'json' | 'text' | 'save'>, view?: () => Promise<View>, diagnostics: () => readonly unknown[] = () => [], signal?: AbortSignal,
    observe?: (status: 'waiting' | 'done' | 'failed', name: string) => void) {
    this.#evidence = evidence; this.#view = view; this.#diagnostics = diagnostics; this.#signal = signal
    this.#observe = observe
  }
  async run<T>(name: string, action: () => Promise<T>, view = this.#view): Promise<T> {
    if (!name.trim() || name.length > 200 || this.#names.has(name)) throw new Error('A journey step needs a unique name: ' + name)
    this.#names.add(name)
    const index = this.#names.size, prefix = `steps/${String(index).padStart(3, '0')}/`
    const before = this.#diagnostics().length, started = Date.now()
    // A long step is visible while it runs: a reader shows the latest step that started without a record.
    await this.#evidence.json(prefix + 'started', {index, name, ...(this.#section !== undefined ? {section: this.#section} : {}), started})
    this.#observe?.('waiting', name)
    let outcome: {value: T} | {error: unknown}
    // Exclude the harness's durable start record and subsequent evidence capture.
    const clock = performance.now()
    try {outcome = {value: await action()}} catch (error) {outcome = {error}}
    const durationMs = Math.round(performance.now() - clock)
    const errors = this.#diagnostics().slice(before).filter(platformError)
    let seen: View | undefined, capture: string | undefined
    // The step record is for review. A failed observation is retained in it
    // and never turns into an evidence gap of the functional verdict.
    try {seen = await view?.()} catch (error) {capture = errorText(error)}
    const retention: unknown[] = []
    if (seen) {
      const observed = seen
      for (const save of [
        () => this.#evidence.save(prefix + 'screenshot.png', observed.screenshot, 'image/png'),
        () => this.#evidence.text(prefix + 'aria', observed.aria),
      ]) try {await save()} catch (error) {retention.push(error)}
      if (retention.length) capture = errorText(new AggregateError(retention, 'Step evidence could not be retained'))
    }
    // Written last: a live reader treats a step as complete once this exists.
    try {await this.#evidence.json(prefix + 'step', {index, name, ...(this.#section !== undefined ? {section: this.#section} : {}),
      started, durationMs, status: 'value' in outcome ? 'done' : 'failed', ...('error' in outcome ? {error: errorText(outcome.error)} : {}),
      ...(seen ? {url: seen.url, viewport: seen.viewport} : {}), ...(capture === undefined ? {} : {capture}), errors})}
    catch (error) {retention.push(error)}
    if (retention.length) outcome = {error: new AggregateError([...('error' in outcome ? [outcome.error] : []), ...retention], 'Journey step evidence retention failed')}
    this.#observe?.('value' in outcome ? 'done' : 'failed', name)
    if ('error' in outcome) {this.#failure = {index, error: outcome.error}; throw outcome.error}
    return outcome.value
  }
  // The journey's section runner; `start` returns the application to the
  // journey's starting screen. A section resolves whether it passed.
  // Cancellation still ends the journey.
  sections(start: () => Promise<void>) {
    return async (name: string, body: () => Promise<void>): Promise<boolean> => {
      if (this.#section !== undefined) throw new Error('Journey sections do not nest: ' + name)
      if (!name.trim() || name.length > 200 || this.#sections.some(section => section.name === name)) throw new Error('A journey section needs a unique name: ' + name)
      const index = this.#sections.length + 1, prefix = `sections/${String(index).padStart(2, '0')}/`, first = this.#names.size + 1
      const started = Date.now(), clock = performance.now()
      let failure: {error: unknown} | undefined
      this.#section = name
      try {
        if (index > 1) try {await start()} catch (error) {throw new Error('Could not return to the starting screen', {cause: error})}
        await body()
      } catch (error) {failure = {error}} finally {this.#section = undefined}
      const steps = Array.from({length: this.#names.size - first + 1}, (_, offset) => first + offset)
      const step = failure && this.#failure && this.#failure.index >= first && this.#failure.error === failure.error ? this.#failure.index : undefined
      let capture: string | undefined
      if (failure && step === undefined && this.#view) {
        try {await this.#evidence.save(prefix + 'screenshot.png', (await this.#view()).screenshot, 'image/png')}
        catch (error) {capture = errorText(error)}
      }
      const section: Section = {index, name, started, durationMs: Math.round(performance.now() - clock), status: failure ? 'failed' : 'passed', steps,
        ...(failure ? {error: errorText(failure.error)} : {}), ...(step !== undefined ? {step} : {}), ...(capture !== undefined ? {capture} : {})}
      this.#sections.push(section)
      try {await this.#evidence.json(prefix + 'section', section)}
      catch (error) {
        throw failure ? new AggregateError([failure.error, error], 'Journey section evidence retention failed') : error
      }
      if (failure && this.#signal?.aborted) throw failure.error
      return !failure
    }
  }
  // A journey with a failed section fails when it ends.
  throwIfFailed() {
    const failed = this.#sections.filter(section => section.status === 'failed')
    if (failed.length) throw new Error(`${failed.length} of ${this.#sections.length} journey sections failed: ${failed.map(section =>
      `${section.name} (${section.step !== undefined ? `step ${section.step}: ` : ''}${section.error!.split('\n')[0]!.slice(0, 300)})`).join('; ')}`)
  }
}

export type RecordedStep = Step & Readonly<{record: string; screenshot?: string; aria?: string}>
export type ObservedLatency = Pick<RecordedStep, 'name' | 'record' | 'status' | 'durationMs'>
export type RecordedSection = Section & Readonly<{record: string; screenshot?: string}>

// Steps of one trial in order, including evidence collected under a nested prefix.
export async function readSteps(evidence: EvidenceReader): Promise<readonly RecordedStep[]> {
  const steps: RecordedStep[] = []
  for (const {name} of evidence.index.entries) {
    if (!/^(?:[a-z]+\/)*steps\/\d{3,}\/step$/.test(name)) continue
    const base = name.slice(0, -'step'.length)
    const step = await evidence.json<Step>(name)
    steps.push({...step, errors: step.errors.filter(platformError), record: name,
      ...(evidence.entry(base + 'screenshot.png') ? {screenshot: base + 'screenshot.png'} : {}),
      ...(evidence.entry(base + 'aria') ? {aria: base + 'aria'} : {})})
  }
  return steps.sort((a, b) => a.index - b.index)
}

// Sections of one trial in order, with the evidence names that hold them.
export async function readSections(evidence: EvidenceReader): Promise<readonly RecordedSection[]> {
  const sections: RecordedSection[] = []
  for (const {name} of evidence.index.entries) {
    if (!/^(?:[a-z]+\/)*sections\/\d{2,}\/section$/.test(name)) continue
    const base = name.slice(0, -'section'.length)
    sections.push({...await evidence.json<Section>(name), record: name, ...(evidence.entry(base + 'screenshot.png') ? {screenshot: base + 'screenshot.png'} : {})})
  }
  return sections.sort((a, b) => a.index - b.index)
}
