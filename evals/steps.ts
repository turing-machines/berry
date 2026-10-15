import type {Evidence, EvidenceReader} from './evidence.ts'

// A step is one user-visible action of a journey and what a person sees after
// it: the screen, its accessibility tree, the elapsed time until the journey
// observed the expected result, and the platform errors raised meanwhile.
// Step names are stable across runs; review comments attach to scenario and
// step name, so one journey never repeats a name.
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

// Console warnings and evaluator retries are not platform errors a user meets.
export const platformErrors = new Set(['pageerror', 'error', 'requestfailed', 'http', 'desktop-process-exit', 'machine-transport'])
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export class Steps {
  readonly #evidence: Pick<Evidence, 'json' | 'text' | 'save'>
  readonly #view: () => Promise<View>
  readonly #diagnostics: () => readonly unknown[]
  readonly #signal: AbortSignal | undefined
  readonly #names = new Set<string>()
  readonly #sections: Section[] = []
  #section: string | undefined
  #failure: {index: number; error: unknown} | undefined
  constructor(evidence: Pick<Evidence, 'json' | 'text' | 'save'>, view: () => Promise<View>, diagnostics: () => readonly unknown[], signal?: AbortSignal) {
    this.#evidence = evidence; this.#view = view; this.#diagnostics = diagnostics; this.#signal = signal
  }
  async run<T>(name: string, action: () => Promise<T>, view = this.#view): Promise<T> {
    if (!name.trim() || name.length > 200 || this.#names.has(name)) throw new Error('A journey step needs a unique name: ' + name)
    this.#names.add(name)
    const index = this.#names.size, prefix = `steps/${String(index).padStart(3, '0')}/`
    const before = this.#diagnostics().length, started = Date.now(), clock = performance.now()
    // A long step is visible while it runs: a reader shows the latest step that started without a record.
    await this.#evidence.json(prefix + 'started', {index, name, ...(this.#section !== undefined ? {section: this.#section} : {}), started})
    let outcome: {value: T} | {error: unknown}
    try {outcome = {value: await action()}} catch (error) {outcome = {error}}
    const durationMs = Math.round(performance.now() - clock)
    const errors = this.#diagnostics().slice(before).filter(value => platformErrors.has((value as {type?: string}).type ?? ''))
    let seen: View | undefined, capture: string | undefined
    // The step record is for review. A failed observation is retained in it
    // and never turns into an evidence gap of the functional verdict.
    try {seen = await view()} catch (error) {capture = error instanceof Error ? error.message : String(error)}
    if (seen) {
      await this.#evidence.save(prefix + 'screenshot.png', seen.screenshot, 'image/png')
      await this.#evidence.text(prefix + 'aria', seen.aria)
    }
    // Written last: a live reader treats a step as complete once this exists.
    await this.#evidence.json(prefix + 'step', {index, name, ...(this.#section !== undefined ? {section: this.#section} : {}),
      started, durationMs, status: 'value' in outcome ? 'done' : 'failed', ...('error' in outcome ? {error: message(outcome.error)} : {}),
      ...(seen ? {url: seen.url, viewport: seen.viewport} : {capture}), errors})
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
        if (index > 1) try {await start()} catch (error) {throw new Error('Could not return to the starting screen: ' + message(error), {cause: error})}
        await body()
      } catch (error) {failure = {error}} finally {this.#section = undefined}
      const steps = Array.from({length: this.#names.size - first + 1}, (_, offset) => first + offset)
      const step = failure && this.#failure && this.#failure.index >= first && this.#failure.error === failure.error ? this.#failure.index : undefined
      let capture: string | undefined
      if (failure && step === undefined) {
        try {await this.#evidence.save(prefix + 'screenshot.png', (await this.#view()).screenshot, 'image/png')}
        catch (error) {capture = message(error)}
      }
      const section: Section = {index, name, started, durationMs: Math.round(performance.now() - clock), status: failure ? 'failed' : 'passed', steps,
        ...(failure ? {error: message(failure.error)} : {}), ...(step !== undefined ? {step} : {}), ...(capture !== undefined ? {capture} : {})}
      this.#sections.push(section)
      await this.#evidence.json(prefix + 'section', section)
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
export type RecordedSection = Section & Readonly<{record: string; screenshot?: string}>
// Review comments on a failure outside a section's steps attach to the section under this name.
export const sectionComment = (section: string) => `Section: ${section}`
export type StartedStep = Readonly<{index: number; name: string; section?: string; started: number}>

// Steps of one trial in order, with the evidence names that hold them. A
// desktop trial keeps them under the collected `desktop/` prefix.
export async function readSteps(evidence: EvidenceReader): Promise<readonly RecordedStep[]> {
  const names = new Set(evidence.index.entries.map(entry => entry.name)), steps: RecordedStep[] = []
  for (const name of [...names].filter(name => /^(?:[a-z]+\/)*steps\/\d{3}\/step$/.test(name)).sort()) {
    const base = name.slice(0, -'step'.length)
    steps.push({...await evidence.json<Step>(name), record: name,
      ...(names.has(base + 'screenshot.png') ? {screenshot: base + 'screenshot.png'} : {}),
      ...(names.has(base + 'aria') ? {aria: base + 'aria'} : {})})
  }
  return steps
}

// Sections of one trial in order, with the evidence names that hold them.
export async function readSections(evidence: EvidenceReader): Promise<readonly RecordedSection[]> {
  const names = new Set(evidence.index.entries.map(entry => entry.name)), sections: RecordedSection[] = []
  for (const name of [...names].filter(name => /^(?:[a-z]+\/)*sections\/\d{2}\/section$/.test(name)).sort()) {
    const base = name.slice(0, -'section'.length)
    sections.push({...await evidence.json<Section>(name), record: name, ...(names.has(base + 'screenshot.png') ? {screenshot: base + 'screenshot.png'} : {})})
  }
  return sections
}

// The step in progress: the latest one that started and has no record yet.
export async function readStarted(evidence: EvidenceReader): Promise<StartedStep | undefined> {
  const names = new Set(evidence.index.entries.map(entry => entry.name))
  const latest = [...names].filter(name => /^(?:[a-z]+\/)*steps\/\d{3}\/started$/.test(name)).sort().at(-1)
  return latest && !names.has(latest.slice(0, -'started'.length) + 'step') ? evidence.json<StartedStep>(latest) : undefined
}
