import type {Evidence, EvidenceReader} from './evidence.ts'

// A step is one user-visible action of a journey and what a person sees after
// it: the screen, its accessibility tree, the elapsed time until the journey
// observed the expected result, and the platform errors raised meanwhile.
// Step names are stable across runs; review comments attach to scenario and
// step name, so one journey never repeats a name.
export type Step = Readonly<{
  index: number
  name: string
  started: number
  durationMs: number
  status: 'done' | 'failed'
  error?: string
  url?: string
  viewport?: Readonly<{width: number; height: number}> | null
  capture?: string
  errors: readonly unknown[]
}>

export type View = Readonly<{screenshot: Uint8Array; aria: string; url: string; viewport: Readonly<{width: number; height: number}> | null}>

// Console warnings and evaluator retries are not platform errors a user meets.
const platformErrors = new Set(['pageerror', 'error', 'requestfailed', 'http', 'desktop-process-exit', 'machine-transport'])

export class Steps {
  readonly #evidence: Pick<Evidence, 'json' | 'text' | 'save'>
  readonly #view: () => Promise<View>
  readonly #diagnostics: () => readonly unknown[]
  readonly #names = new Set<string>()
  constructor(evidence: Pick<Evidence, 'json' | 'text' | 'save'>, view: () => Promise<View>, diagnostics: () => readonly unknown[]) {
    this.#evidence = evidence; this.#view = view; this.#diagnostics = diagnostics
  }
  async run<T>(name: string, action: () => Promise<T>): Promise<T> {
    if (!name.trim() || name.length > 200 || this.#names.has(name)) throw new Error('A journey step needs a unique name: ' + name)
    this.#names.add(name)
    const index = this.#names.size, prefix = `steps/${String(index).padStart(3, '0')}/`
    const before = this.#diagnostics().length, started = Date.now(), clock = performance.now()
    let outcome: {value: T} | {error: unknown}
    try {outcome = {value: await action()}} catch (error) {outcome = {error}}
    const durationMs = Math.round(performance.now() - clock)
    const errors = this.#diagnostics().slice(before).filter(value => platformErrors.has((value as {type?: string}).type ?? ''))
    let view: View | undefined, capture: string | undefined
    // The step record is for review. A failed observation is retained in it
    // and never turns into an evidence gap of the functional verdict.
    try {view = await this.#view()} catch (error) {capture = error instanceof Error ? error.message : String(error)}
    if (view) {
      await this.#evidence.save(prefix + 'screenshot.png', view.screenshot, 'image/png')
      await this.#evidence.text(prefix + 'aria', view.aria)
    }
    // Written last: a live reader treats a step as complete once this exists.
    await this.#evidence.json(prefix + 'step', {index, name, started, durationMs, status: 'value' in outcome ? 'done' : 'failed',
      ...('error' in outcome ? {error: outcome.error instanceof Error ? outcome.error.message : String(outcome.error)} : {}),
      ...(view ? {url: view.url, viewport: view.viewport} : {capture}), errors})
    if ('error' in outcome) throw outcome.error
    return outcome.value
  }
}

export type RecordedStep = Step & Readonly<{record: string; screenshot?: string; aria?: string}>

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
