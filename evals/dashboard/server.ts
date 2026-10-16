import {createServer, type IncomingMessage, type ServerResponse} from 'node:http'
import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {appendFile, mkdir, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {EvidenceReader, replace} from '../evidence.ts'
import {alive, type ProcessIdentity} from '../nightly/process.ts'
import {inProgress} from '../runner.ts'
import {readSections, readStarted, readSteps, sectionComment, type RecordedStep} from '../steps.ts'
import type {Assessment} from '../report.ts'
import {Iterations} from './iteration.ts'
import {Scenarios} from './scenarios.ts'
import {Reviews} from './reviews.ts'
import {Triage, rejectedSuggestion} from './triage.ts'

// A local review page over a directory of evaluation runs. It shows each
// trial's recorded steps, the graders' findings on them and the reviewers'
// comments. Comments live in `<root>/comments.jsonl`, one appended entry per
// line, and attach to scenario and step name so they follow the step into
// later runs. A comment may mark areas of the step's screen in the run where it
// was written; the page then retains that screen with the areas drawn on it as
// `<root>/marks/<comment id>.png`. The page is served on loopback only:
// evidence is private.

// Fractions of the screen, so an area does not depend on the displayed size.
export type Region = Readonly<{x: number; y: number; width: number; height: number}>
// An agent's reply says how it left the item: fixed in the product, or
// blocked on what only the person can change.
export type Resolution = 'fixed' | 'blocked'
export type CommentEntry = Readonly<{
  id: string; at: string; author: 'user' | 'agent'
  ref?: string
  scenario?: string; step?: string; run?: string; trial?: string
  text?: string; origin?: 'model'; regions?: readonly Region[]
  status?: 'open' | 'resolved' | 'rejected'; resolution?: Resolution
  // The task this comment repeats: the problem was seen again here and stays with that task.
  duplicate?: string
}>
export type Reply = Readonly<{at: string; author: 'user' | 'agent'; text: string; resolution?: Resolution}>
export type Comment = Readonly<{
  id: string; at: string; author: 'user' | 'agent'; scenario: string; step: string; run?: string; trial?: string
  text: string; origin?: 'model'; regions?: readonly Region[]; status: 'open' | 'resolved' | 'rejected'
  replies: readonly Reply[]; duplicate?: string
}>

// A comment is an entry without `ref`; later entries with `ref` add a reply,
// a status change or both.
export function foldComments(entries: readonly CommentEntry[]): Comment[] {
  const comments = new Map<string, Comment & {replies: Reply[]}>()
  for (const entry of entries) {
    if (!entry.ref) {
      comments.set(entry.id, {id: entry.id, at: entry.at, author: entry.author, scenario: entry.scenario!, step: entry.step!,
        ...(entry.run ? {run: entry.run} : {}), ...(entry.trial ? {trial: entry.trial} : {}), text: entry.text!,
        ...(entry.origin ? {origin: entry.origin} : {}), ...(entry.regions ? {regions: entry.regions} : {}), status: entry.status ?? 'open', replies: [],
        ...(entry.duplicate ? {duplicate: entry.duplicate} : {})})
      continue
    }
    const comment = comments.get(entry.ref)
    if (!comment) continue
    if (entry.text) comment.replies.push({at: entry.at, author: entry.author, text: entry.text, ...(entry.resolution ? {resolution: entry.resolution} : {})})
    if (entry.status) comments.set(comment.id, {...comment, status: entry.status})
  }
  return [...comments.values()]
}

const name = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/
const json = async <T>(path: string): Promise<T | undefined> =>
  readFile(path, 'utf8').then(text => JSON.parse(text) as T).catch(error => {if (error.code === 'ENOENT') return undefined; throw error})

export type Run = Readonly<{id: string; directory: string; started: string; status: string}>
export type Trial = Readonly<{run: string; id: string; directory: string; scenario: string; started: string; status: string}>

export class Dashboard {
  readonly root: string
  readonly #comments: string
  #writes: Promise<unknown> = Promise.resolve()
  constructor(root: string) {this.root = root; this.#comments = join(root, 'comments.jsonl')}

  // A run is an experiment directory, or a qualification holding one.
  async runs(): Promise<Run[]> {
    const runs: Run[] = []
    for (const entry of await readdir(this.root, {withFileTypes: true})) {
      if (!entry.isDirectory() || !name.test(entry.name)) continue
      for (const directory of [join(this.root, entry.name), join(this.root, entry.name, 'experiment')]) {
        const experiment = await json<{started?: string; status?: string; owner?: ProcessIdentity}>(join(directory, 'experiment.json'))
        // A run that is still preparing its desktop records no start yet. A run
        // whose owner is gone was interrupted, whatever it last recorded.
        if (experiment) {
          const recorded = experiment.status ?? 'unknown'
          runs.push({id: entry.name, directory, status: inProgress(recorded) && experiment.owner && !await alive(experiment.owner) ? 'interrupted' : recorded,
            started: experiment.started ?? (await stat(join(directory, 'experiment.json'))).mtime.toISOString()})
          break
        }
      }
    }
    return runs.sort((a, b) => b.started.localeCompare(a.started))
  }
  async trials(run: Run): Promise<Trial[]> {
    const ids = await readdir(join(run.directory, 'trials')).catch(error => {if (error.code === 'ENOENT') return [] as string[]; throw error})
    const trials: Trial[] = []
    for (const id of ids.filter(id => name.test(id)).sort()) {
      const directory = join(run.directory, 'trials', id)
      const manifest = await json<{scenario: string; started: string}>(join(directory, 'manifest.json'))
      if (!manifest) continue
      const report = await json<{status: string}>(join(directory, 'report.json'))
      trials.push({run: run.id, id, directory, scenario: manifest.scenario, started: manifest.started, status: report?.status ?? (run.status === 'interrupted' ? 'interrupted' : 'running')})
    }
    return trials
  }
  async locate(run: string, id: string): Promise<Trial> {
    if (!name.test(run) || !name.test(id)) throw new Error('Unknown trial')
    const selected = (await this.runs()).find(item => item.id === run)
    const trial = selected && (await this.trials(selected)).find(item => item.id === id)
    if (!trial) throw new Error('Unknown trial')
    return trial
  }
  // A finished desktop trial holds its collected steps. While its journey runs,
  // they are read from the native session's own evidence as each step completes.
  // Once the trial collects, that replica is moved and removed: reading it then
  // could hold a file Windows must delete, so the page waits for the collection.
  async #evidence(trial: Trial): Promise<{reader: EvidenceReader | undefined; steps: readonly RecordedStep[]; live: boolean; phase: string | undefined}> {
    const reader = await EvidenceReader.open(join(trial.directory, 'evidence')).catch(() => undefined)
    const steps = reader ? await readSteps(reader) : []
    const phases = await readFile(join(trial.directory, 'lifecycle.jsonl'), 'utf8').catch(() => '')
    const phase = (JSON.parse(phases.trim().split('\n').at(-1) || '{}') as {phase?: string}).phase
    if (steps.length || trial.status !== 'running' || phase !== 'running' || !reader?.index.entries.some(entry => entry.name === 'desktop/location')) return {reader, steps, live: false, phase}
    const location = await reader.json<{directory: string}>('desktop/location')
    const live = await EvidenceReader.open(join(location.directory, 'evidence')).catch(() => undefined)
    return {reader: live, steps: live ? await readSteps(live).catch(() => []) : [], live: true, phase}
  }
  // The trial's latest assessment.
  async assessment(trial: Trial): Promise<Assessment | undefined> {
    const assessments = await readdir(join(trial.directory, 'assessments')).catch(() => [] as string[])
    return (await Promise.all(assessments.filter(file => file.endsWith('.json')).map(file => json<Assessment>(join(trial.directory, 'assessments', file)))))
      .filter(item => item !== undefined).sort((a, b) => b.at.localeCompare(a.at))[0]
  }
  async trial(run: string, id: string) {
    const trial = await this.locate(run, id)
    const {reader, steps, live, phase} = await this.#evidence(trial)
    // The commit the run took its source from, and the files that differed from it.
    const source = (await json<{source?: {commit?: string; uncommitted?: string[]}}>(join(trial.directory, 'manifest.json')))?.source
    const sections = reader ? await readSections(reader).catch(() => []) : []
    const started = reader && trial.status === 'running' ? await readStarted(reader).catch(() => undefined) : undefined
    const own = await EvidenceReader.open(join(trial.directory, 'evidence')).catch(() => undefined)
    const scenario = own?.index.entries.some(entry => entry.name === 'scenario') ? await own.json<{description: string}>('scenario') : undefined
    const latest = await this.assessment(trial)
    const previous = await this.#previous(trial, steps.map(step => step.name))
    const url = (evidence: string) => `/api/evidence?run=${encodeURIComponent(run)}&trial=${encodeURIComponent(id)}&name=${encodeURIComponent(evidence)}${live ? '&live=1' : ''}`
    // A finding seen on several steps is shown on the first and lists the rest.
    const findings = (latest?.grades ?? []).flatMap(grade => (grade.findings ?? []).map(finding => {
      const seen = steps.filter(step => finding.evidence.includes(step.record))
      return {grader: grade.id, summary: finding.summary, step: seen[0]?.name ?? null, steps: seen.map(step => step.index), also: seen.slice(1).map(step => step.index)}
    }))
    return {run, trial: id, scenario: trial.scenario, description: scenario?.description ?? '', status: trial.status, started: trial.started, live, phase: phase ?? null,
      grades: (latest?.grades ?? []).map(grade => ({id: grade.id, version: grade.version, status: grade.status, required: grade.required, explanation: grade.explanation, metrics: grade.metrics ?? {}})),
      findings,
      source: source?.commit ? {commit: source.commit, uncommitted: source.uncommitted ?? null} : null,
      current: started ? {index: started.index, name: started.name, section: started.section ?? null, started: started.started} : null,
      sections: sections.map(section => ({index: section.index, name: section.name, comment: sectionComment(section.name), status: section.status, durationMs: section.durationMs,
        error: section.error ?? null, step: section.step ?? null, capture: section.capture ?? null, screenshot: section.screenshot ? url(section.screenshot) : null})),
      steps: steps.map(step => ({index: step.index, name: step.name, section: step.section ?? null, durationMs: step.durationMs, status: step.status, error: step.error ?? null,
        capture: step.capture ?? null, errors: step.errors, url: step.url ?? null,
        screenshot: step.screenshot ? url(step.screenshot) : null, previous: previous.get(step.name) ?? null}))}
  }
  // Each step's prior screen comes from the same scenario's latest earlier trial
  // that reached that step; a trial that stopped early supplies only its steps.
  async #previous(trial: Trial, names: readonly string[]) {
    const screens = new Map<string, {screenshot: string; run: string; trial: string}>(), earlier: Trial[] = []
    for (const run of await this.runs()) for (const item of await this.trials(run))
      if (item.scenario === trial.scenario && item.started < trial.started) earlier.push(item)
    for (const item of earlier.sort((a, b) => b.started.localeCompare(a.started))) {
      if (names.every(name => screens.has(name))) break
      for (const step of (await this.#evidence(item)).steps) if (step.screenshot && names.includes(step.name) && !screens.has(step.name))
        screens.set(step.name, {run: item.run, trial: item.id, screenshot: `/api/evidence?run=${encodeURIComponent(item.run)}&trial=${encodeURIComponent(item.id)}&name=${encodeURIComponent(step.screenshot)}`})
    }
    return screens
  }
  // A live name keeps working once the trial has collected that item under `desktop/`.
  async evidence(run: string, id: string, evidence: string, live: boolean) {
    const trial = await this.locate(run, id), source = live ? await this.#evidence(trial) : undefined
    const [reader, name] = source?.live ? [source.reader, evidence]
      : [await EvidenceReader.open(join(trial.directory, 'evidence')), live ? 'desktop/' + evidence : evidence] as const
    const entry = reader?.index.entries.find(item => item.name === name)
    if (!reader || !entry) throw new Error('Unknown evidence')
    return {mediaType: entry.mediaType, bytes: await reader.bytes(name)}
  }
  mark(id: string): string {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Unknown comment')
    return join(this.root, 'marks', id + '.png')
  }
  async comments(): Promise<Comment[]> {
    const text = await readFile(this.#comments, 'utf8').catch(error => {if (error.code === 'ENOENT') return ''; throw error})
    return foldComments(text.split('\n').filter(Boolean).map(line => JSON.parse(line) as CommentEntry))
  }
  // Rewrites of the comment log are serialized with its appends.
  #rewrite(keep: (entry: CommentEntry) => boolean): Promise<void> {
    const write = this.#writes.then(async () => {
      const text = await readFile(this.#comments, 'utf8').catch(error => {if (error.code === 'ENOENT') return ''; throw error})
      const lines = text.split('\n').filter(Boolean).filter(line => keep(JSON.parse(line) as CommentEntry))
      await writeFile(this.#comments + '.next', lines.map(line => line + '\n').join(''), {mode: 0o600})
      await replace(this.#comments + '.next', this.#comments)
    })
    this.#writes = write.catch(() => {})
    return write
  }
  // Deleting a comment removes its replies, status changes and marked screen.
  async deleteComment(id: string): Promise<Comment[]> {
    if (!(await this.comments()).some(comment => comment.id === id)) throw new Error('Unknown comment')
    await this.#rewrite(entry => entry.id !== id && entry.ref !== id)
    await rm(this.mark(id), {force: true})
    return this.comments()
  }
  async #owner(run: Run) {
    return (await json<{owner?: ProcessIdentity}>(join(run.directory, 'experiment.json')))?.owner
  }
  async stopRun(id: string): Promise<void> {
    const run = (await this.runs()).find(item => item.id === id), owner = run && await this.#owner(run)
    if (!owner || !await alive(owner)) throw new Error('The run is not running')
    process.kill(owner.pid, 'SIGTERM')
  }
  // Deleting a finished run removes its directory, its comments and their marked screens.
  async deleteRun(id: string): Promise<void> {
    const run = (await this.runs()).find(item => item.id === id)
    if (!run || !name.test(id)) throw new Error('Unknown run')
    const owner = await this.#owner(run)
    if (owner && await alive(owner)) throw new Error('Stop the run before deleting it')
    const removed = (await this.comments()).filter(comment => comment.run === id).map(comment => comment.id)
    await this.#rewrite(entry => entry.run !== id && !removed.includes(entry.ref ?? ''))
    for (const comment of removed) await rm(this.mark(comment), {force: true})
    await rm(join(this.root, id), {recursive: true, force: true})
  }
  // Appends are serialized so a reference always names an earlier line.
  comment(input: unknown): Promise<Comment[]> {
    const write = this.#writes.then(async () => {
      const value = input as Record<string, unknown>, text = (key: string, limit: number) => {
        const field = value[key]
        if (field === undefined) return undefined
        if (typeof field !== 'string' || !field.trim() || field.length > limit) throw new Error('Invalid comment field: ' + key)
        return field.trim()
      }
      if (!value || typeof value !== 'object' || !['user', 'agent'].includes(value.author as string)) throw new Error('A comment needs an author: user or agent')
      const status = value.status
      if (status !== undefined && !['open', 'resolved', 'rejected'].includes(status as string)) throw new Error('Invalid comment status')
      if (value.origin !== undefined && value.origin !== 'model') throw new Error('Invalid comment origin')
      const ref = text('ref', 64), scenario = text('scenario', 300), step = text('step', 300), body = text('text', 10000)
      const settled = value.resolution
      if (settled !== undefined && (!['fixed', 'blocked'].includes(settled as string) || !ref || value.author !== 'agent' || !body))
        throw new Error('Only an agent reply with text has a resolution: fixed or blocked')
      if (ref && body && value.author === 'agent' && settled === undefined)
        throw new Error('An agent reply says how it left the item: "resolution": "fixed" when the product is fixed, or "blocked" when only the person can change what remains')
      // A duplicate is resolved where it was seen; its task stays open where it is.
      const duplicate = text('duplicate', 64)
      if (duplicate !== undefined) {
        const task = (await this.comments()).find(comment => comment.id === duplicate)
        if (ref || !task || task.duplicate || status !== undefined && status !== 'resolved') throw new Error('A duplicate is a new comment that names an existing task')
      }
      const comments = await this.comments()
      if (ref ? !comments.some(comment => comment.id === ref) || !body && !status : !scenario || !step || !body)
        throw new Error(ref ? 'A reply names an existing comment and carries text or a status' : 'A comment needs a scenario, a step and text')
      const regions = value.regions
      if (regions !== undefined && (ref || !Array.isArray(regions) || !regions.length || regions.length > 20 || regions.some(region => {
        const {x, y, width, height} = (region ?? {}) as Record<string, unknown>
        return [x, y, width, height].some(number => typeof number !== 'number' || !Number.isFinite(number) || number < 0 || number > 1)
          || (width as number) <= 0 || (height as number) <= 0 || (x as number) + (width as number) > 1.001 || (y as number) + (height as number) > 1.001
      }))) throw new Error('Marked areas are fractions of the screen on a new comment')
      const image = value.image === undefined ? undefined : typeof value.image === 'string' && regions ? Buffer.from(value.image.replace(/^data:image\/png;base64,/, ''), 'base64') : null
      if (image === null || image && (image.length > 6291456 || !image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))))
        throw new Error('A marked screen is one PNG image of the marked areas')
      const entry = {id: randomUUID(), at: new Date().toISOString(), author: value.author as 'user' | 'agent',
        ...(ref ? {ref} : {scenario, step, run: text('run', 128), trial: text('trial', 128)}),
        text: body, ...(value.origin ? {origin: 'model' as const} : {}), ...(status ? {status: status as CommentEntry['status']} : {}),
        ...(settled ? {resolution: settled as Resolution} : {}), ...(duplicate ? {duplicate, status: 'resolved' as const} : {}),
        ...(regions ? {regions: (regions as Region[]).map(({x, y, width, height}) => ({x, y, width, height}))} : {})}
      if (image) {
        await mkdir(join(this.root, 'marks'), {recursive: true})
        await writeFile(this.mark(entry.id), image, {mode: 0o600})
      }
      await appendFile(this.#comments, JSON.stringify(Object.fromEntries(Object.entries(entry).filter(([, field]) => field !== undefined))) + '\n', {mode: 0o600})
      return this.comments()
    })
    this.#writes = write.catch(() => {})
    return write
  }
}

const page = new URL('./index.html', import.meta.url)
const body = (request: IncomingMessage) => new Promise<unknown>((resolve, reject) => {
  let text = ''
  request.setEncoding('utf8')
  // A comment may carry its marked screen as a PNG data URL.
  request.on('data', chunk => {text += chunk; if (text.length > 8388608) reject(new Error('Comment is too large'))})
  request.on('end', () => {try {resolve(JSON.parse(text))} catch (error) {reject(error)}})
  request.on('error', reject)
})

// Chrome on the Windows desktop, reached from WSL or from Windows itself.
const chrome = process.platform === 'win32'
  ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].flatMap(base => base ? [base + '\\Google\\Chrome\\Application\\chrome.exe'] : [])
  : process.env.WSL_DISTRO_NAME ? ['/mnt/c/Program Files/Google/Chrome/Application/chrome.exe', '/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe'] : []

export function openChrome(url: string): void {
  const executable = chrome.find(path => existsSync(path))
  if (!executable) return console.log(JSON.stringify({dashboard: url, chrome: 'not found'}))
  spawn(executable, [url], {detached: true, stdio: 'ignore', ...(process.platform === 'win32' ? {} : {cwd: '/mnt/c/'})})
    .on('error', error => console.log(JSON.stringify({dashboard: url, chrome: error.message}))).unref()
}

// A page polls the run list every three seconds and follows a new run itself.
// When no page has polled for ten seconds, a new run opens the page in Chrome.
export async function serveDashboard(root: string, port: number, options: Readonly<{open?: (url: string) => void; scanMs?: number; repository?: string
  iterations?: ConstructorParameters<typeof Iterations>[6]; scenarios?: ConstructorParameters<typeof Scenarios>[2]; triage?: ConstructorParameters<typeof Triage>[1]}> = {}): Promise<{url: string; close(): Promise<void>}> {
  const dashboard = new Dashboard(root), open = options.open ?? openChrome, repository = options.repository ?? process.cwd()
  const scenarios = new Scenarios(dashboard, repository, options.scenarios)
  const reviews = new Reviews(dashboard, repository, options.iterations)
  const triage = new Triage(dashboard, options.triage)
  let iterations: Iterations | undefined
  const known = new Set((await dashboard.runs()).map(run => run.id))
  let watched = 0
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const send = (status: number, value: unknown, type = 'application/json') => {
      response.writeHead(status, {'content-type': type, 'cache-control': 'no-store'})
      // Evidence bytes are sent as they are, whatever their media type.
      response.end(value instanceof Uint8Array || typeof value === 'string' ? value : JSON.stringify(value))
    }
    try {
      // Only this loopback origin may read or write: no rebinding, no cross-site form posts.
      const address = server.address(), listening = typeof address === 'object' && address ? address.port : port
      if (![`127.0.0.1:${listening}`, `localhost:${listening}`].includes(request.headers.host ?? '')) return send(403, {error: 'Unexpected host'})
      const url = new URL(request.url ?? '/', 'http://127.0.0.1'), query = (key: string) => url.searchParams.get(key) ?? ''
      if (request.method === 'GET' && url.pathname === '/') return send(200, await readFile(page), 'text/html; charset=utf-8')
      if (url.pathname === '/favicon.ico') {response.writeHead(204); return response.end()}
      if (request.method === 'GET' && url.pathname === '/api/runs') watched = Date.now()
      if (request.method === 'GET' && url.pathname === '/api/runs')
        return send(200, await Promise.all((await dashboard.runs()).map(async run => ({id: run.id, started: run.started, status: run.status, active: inProgress(run.status),
          trials: (await dashboard.trials(run)).map(trial => ({id: trial.id, scenario: trial.scenario, status: trial.status}))}))))
      // `tested` says where the run's commit stands against main, so a run of an older product reads as one.
      // A finding that duplicates an open task names it and where it stands; one
      // that repeats a rejected suggestion names that rejection and is not
      // proposed. A view after new decisions appeared triages the trial again in the background.
      if (request.method === 'GET' && url.pathname === '/api/trial') {
        const view = await dashboard.trial(query('run'), query('trial')), trial = await dashboard.locate(query('run'), query('trial'))
        const duplicates = await triage.duplicates(trial), comments = await dashboard.comments()
        void triage.ensure(trial)
        const findings = await Promise.all(view.findings.map(async finding => {
          const decision = comments.find(comment => comment.id === duplicates.get(finding.summary))
          const place = (comment: Comment) => ({id: comment.id, scenario: comment.scenario, run: comment.run ?? null, trial: comment.trial ?? null, step: comment.step, text: comment.text})
          return {...finding, task: decision && !rejectedSuggestion(decision) ? {...place(decision), state: iterations ? await iterations.standing(decision) : 'accepted'} : null,
            rejected: decision && rejectedSuggestion(decision) ? place(decision) : null}
        }))
        return send(200, {...view, findings, tested: view.source ? await scenarios.revision(view.source.commit) : null, review: await reviews.state(trial)})
      }
      if (request.method === 'GET' && url.pathname === '/api/evidence') {
        const {mediaType, bytes} = await dashboard.evidence(query('run'), query('trial'), query('name'), query('live') === '1')
        return send(200, bytes, mediaType)
      }
      if (iterations && request.method === 'GET' && url.pathname === '/api/lanes') return send(200, await iterations.lanes())
      if (iterations && request.method === 'POST' && url.pathname === '/api/control') {
        if (!request.headers['content-type']?.startsWith('application/json')) return send(415, {error: 'Send JSON'})
        const {id, action} = await body(request) as {id?: unknown; action?: unknown}
        return send(200, await iterations.control(String(id), action))
      }
      if (request.method === 'GET' && url.pathname === '/api/scenarios') return send(200, {scenarios: await scenarios.list()})
      if (request.method === 'GET' && url.pathname === '/api/launch-log') return send(200, await scenarios.log(query('run')), 'text/plain; charset=utf-8')
      if (request.method === 'GET' && url.pathname === '/api/launch') return send(200, await scenarios.state(query('run')))
      if (request.method === 'POST' && url.pathname === '/api/reviews') {
        const {run, trial} = (await body(request)) as {run?: unknown; trial?: unknown}
        await reviews.start(await dashboard.locate(String(run), String(trial)))
        return send(200, await reviews.state(await dashboard.locate(String(run), String(trial))))
      }
      if (request.method === 'POST' && url.pathname === '/api/scenarios') {
        if (!request.headers['content-type']?.startsWith('application/json')) return send(415, {error: 'Send JSON'})
        // `checkout` is a review session's worktree; the main checkout otherwise.
        const value = await body(request) as {scenario?: unknown; checkout?: unknown}
        return send(200, await scenarios.run(value.scenario, value.checkout ?? undefined))
      }
      // `{action: 'stop', run}` stops a running run; `{action: 'delete', runs}` deletes finished runs.
      if (request.method === 'POST' && url.pathname === '/api/runs') {
        if (!request.headers['content-type']?.startsWith('application/json')) return send(415, {error: 'Send JSON'})
        const value = await body(request) as {action?: unknown; run?: unknown; runs?: unknown}
        if (value.action === 'stop') {await dashboard.stopRun(String(value.run)); return send(200, {stopped: value.run})}
        if (value.action !== 'delete' || !Array.isArray(value.runs)) return send(400, {error: 'Unknown action'})
        const busy = new Set(iterations ? (await iterations.handoffs()).filter(item => ['assessing', 'queued', 'working', 'paused'].includes(item.status))
          .flatMap(item => item.trials.map(trial => trial.run)) : [])
        const deleted: string[] = [], refused: {run: string; error: string}[] = []
        for (const run of value.runs.map(String)) {
          if (busy.has(run)) {refused.push({run, error: 'Stop its handoff first'}); continue}
          try {await dashboard.deleteRun(run); deleted.push(run)}
          catch (error) {refused.push({run, error: error instanceof Error ? error.message : String(error)})}
        }
        return send(200, {deleted, refused})
      }
      if (iterations && url.pathname === '/api/handoffs') {
        if (request.method === 'GET') return send(200, await iterations.handoffs())
        if (request.method === 'POST') {
          if (!request.headers['content-type']?.startsWith('application/json')) return send(415, {error: 'Send JSON'})
          // `{all: true}` hands off the newest finished trial of every scenario at once;
          // `{follow, text}` sends a message to the session of an earlier handoff;
          // `note` is the reviewer's message about the whole run.
          const value = await body(request) as {all?: unknown; trials?: unknown; follow?: unknown; text?: unknown; note?: unknown}
          if (value.follow !== undefined) return send(200, await iterations.follow(String(value.follow), value.text))
          const selection = value.all === true ? await iterations.latest() : Array.isArray(value.trials)
            ? (value.trials as {run?: unknown; trial?: unknown}[]).map(item => ({run: String(item?.run), trial: String(item?.trial)})) : []
          return send(200, await iterations.submit(selection, 'review', value.note))
        }
      }
      if (iterations && url.pathname === '/api/settings') {
        if (request.method === 'GET') return send(200, await iterations.settings())
        if (request.method === 'POST') {
          if (!request.headers['content-type']?.startsWith('application/json')) return send(415, {error: 'Send JSON'})
          return send(200, await iterations.configure(await body(request)))
        }
      }
      if (iterations && request.method === 'GET' && url.pathname === '/api/report') {
        const handoff = (await iterations.handoffs()).find(item => item.id === query('id'))
        if (!handoff?.report) return send(404, {error: 'No report'})
        return send(200, await readFile(handoff.report), 'text/markdown; charset=utf-8')
      }
      if (request.method === 'GET' && url.pathname === '/api/mark') return send(200, await readFile(dashboard.mark(query('id'))), 'image/png')
      if (url.pathname === '/api/comments') {
        if (request.method === 'GET') return send(200, await dashboard.comments())
        if (request.method === 'DELETE') return send(200, await dashboard.deleteComment(query('id')))
        if (request.method === 'POST') {
          if (!request.headers['content-type']?.startsWith('application/json')) return send(415, {error: 'Send JSON'})
          return send(200, await dashboard.comment(await body(request)))
        }
      }
      send(404, {error: 'Not found'})
    } catch (error) {send(400, {error: error instanceof Error ? error.message : String(error)})}
  })
  await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(port, '127.0.0.1', resolve)})
  const address = server.address(), listening = typeof address === 'object' && address ? address.port : port
  const url = `http://localhost:${listening}/`
  iterations = new Iterations(dashboard, repository, url, reviews, scenarios, triage, options.iterations)
  let scanning = false
  const scan = setInterval(async () => {
    if (scanning) return
    scanning = true
    try {
      const added = (await dashboard.runs()).filter(run => !known.has(run.id))
      for (const run of added) known.add(run.id)
      if (added.length && Date.now() - watched > 10000) {watched = Date.now(); open(url)}
      await scenarios.tick()
      await reviews.tick()
      await triage.tick()
      await iterations.tick()
    } catch (error) {console.log(JSON.stringify({dashboard: url, scan: error instanceof Error ? error.message : String(error)}))}
    finally {scanning = false}
  }, options.scanMs ?? 2000)
  return {url, close: () => new Promise(resolve => {clearInterval(scan); server.close(() => resolve()); server.closeAllConnections()})}
}
