import {createRequire} from 'node:module'
import {readFile, mkdir, writeFile, realpath} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import type {ElectronApplication, Page, Request} from '../../clients/app/node_modules/playwright-core/index.js'
import {Api, TransportError, type HistoryPage} from '../../clients/shared/api.ts'
import {Evidence, Redactor, writeJson} from '../evidence.ts'
import {Steps} from '../steps.ts'
import {closedUsage} from '../accounting.ts'
import {deployDesktop} from '../../scripts/desktop-deploy.ts'
import {Observation} from '../observation.ts'
import {profileAssembly, type EvaluationProfile} from '../profile.ts'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopRuntime} from './platform.ts'
import type {Json} from '../../machine/memory/value.ts'
import {randomUUID} from 'node:crypto'
import {linkSync} from 'node:fs'
import {accountService} from '../fixtures/account-service.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {Diagnostics} from '../diagnostics.ts'
import type {Logger} from '../../utils/log.ts'
import {cleanTrialCaches} from '../host/storage-files.ts'

export async function desktopScreenshot(page: Pick<Page, 'screenshot' | 'isClosed'>, signal: AbortSignal, deadline: number,
  retry: (error: Error) => void): Promise<Buffer> {
  try {return await page.screenshot({timeout: 5000})}
  catch (error) {
    signal.throwIfAborted()
    if (!(error instanceof Error) || error.name !== 'TimeoutError' || page.isClosed() || deadline <= Date.now()) throw error
    // An inert observation may retry once; preserve its first failure and the
    // original deadline. Never focus the window or repeat a journey operation.
    retry(error)
    return page.screenshot({timeout: Math.max(1, Math.min(20000, deadline - Date.now()))})
  }
}

// Windows draws a frameless window's caption buttons over the page (Window
// Controls Overlay), where the page leaves their area free; a page screenshot
// lacks them. A recorded screen shows them as the person sees them, in the
// colors the window gave the overlay, and the depiction leaves before anything else reads the page.
export async function withWindowControls<T>(page: Pick<Page, 'evaluate'>, capture: () => Promise<T>): Promise<T> {
  const shown = await page.evaluate(() => {
    const overlay = (navigator as Navigator & {windowControlsOverlay?: {visible: boolean; getTitlebarAreaRect(): DOMRect}}).windowControlsOverlay
    const area = overlay?.visible ? overlay.getTitlebarAreaRect() : undefined, left = area ? area.x + area.width : innerWidth
    if (!area?.height || left >= innerWidth) return false
    const bar = document.getElementById('window-bar'), style = bar && getComputedStyle(bar), controls = document.createElement('div')
    controls.id = 'evaluation-window-controls'
    Object.assign(controls.style, {position: 'fixed', top: '0', left: left + 'px', width: innerWidth - left + 'px', height: area.height + 'px',
      display: 'flex', zIndex: '2147483647', pointerEvents: 'none', background: style?.backgroundColor ?? 'transparent',
      color: style?.color ?? 'black', font: '10px "Segoe Fluent Icons", "Segoe MDL2 Assets"'})
    for (const glyph of ['\uE921', '\uE922', '\uE8BB']) Object.assign(controls.appendChild(document.createElement('span')), {textContent: glyph}).style.cssText = 'flex: 1; display: grid; place-items: center'
    document.body.append(controls)
    return true
  })
  try {return await capture()}
  finally {if (shown) await page.evaluate(() => document.getElementById('evaluation-window-controls')?.remove())}
}

export type DesktopConfiguration = {
  runtime: DesktopRuntime; directory: string; source: string; dependencies: string; deadline: number;
  environment: Record<string, string>; evidenceBytes: number
  logLevel?: string
  observerEnvironment?: Record<string, string>
  executionProfile?: EvaluationProfile
  assembly?: {path: string; budgetUSD: string}
  account?: 'external'
  previous?: DesktopRuntime
  nativeHome?: string
}
export class DesktopSession {
  readonly evidence: Evidence
  readonly log: Logger
  readonly #logging: Diagnostics
  readonly profile: string
  readonly workspace: string
  readonly signal: AbortSignal
  readonly deadline: number
  readonly expect: typeof import('../../clients/app/node_modules/@playwright/test/index.js').expect
  readonly #config: DesktopConfiguration
  #runtime: DesktopRuntime
  readonly #redactor: Redactor
  readonly #steps: Steps
  #application: ElectronApplication | undefined
  #process: ReturnType<ElectronApplication['process']> | undefined
  #page: Page | undefined
  #api: Api | undefined
  #accountedApi: Api | undefined
  #machineId: string | undefined
  #launches = 0
  #connections = 0
  #clientPort = 0
  #diagnostics: unknown[] = []
  #overflow = false
  #captured = false
  #hostConfiguration: string | undefined
  #usageObservation: Observation | undefined
  #account: Awaited<ReturnType<typeof accountService>> | undefined
  readonly #cancellation = new AbortController()
  readonly #request: typeof fetch = async (input, init) => {
    try { return await fetch(input, init) }
    catch (error) {
      const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname
      this.#diagnose({type: 'machine-transport', at: Date.now(),
        message: new TransportError(init?.method ?? 'GET', path, error).message,
        aborted: init?.signal?.aborted ?? false})
      throw error
    }
  }
  #diagnose(value: unknown) {
    if (this.#diagnostics.length < 4096) this.#diagnostics.push(value)
    else this.#overflow = true
  }
  get app() {if (!this.#application) throw new Error('Desktop is closed'); return this.#application}
  get page() {if (!this.#page) throw new Error('Desktop has no page'); return this.#page}
  get api() {if (!this.#api) throw new Error('Desktop machine is not connected'); return this.#api}
  get account() {if (!this.#account) throw new Error('The isolated account peer has not started'); return this.#account}
  constructor(config: DesktopConfiguration) {
    this.#runtime = config.previous ?? config.runtime
    this.#config = config; this.deadline = config.deadline
    this.signal = AbortSignal.any([this.#cancellation.signal, AbortSignal.timeout(Math.max(1, config.deadline - Date.now()))])
    this.profile = join(config.directory, 'profile'); this.workspace = join(this.profile, 'machine/workspace')
    this.#logging = new Diagnostics(join(this.profile, 'logs/observer.jsonl'), config.logLevel ?? 'debug', 'desktop-evaluation')
    this.log = this.#logging.log
    this.#redactor = new Redactor([...Object.values(config.environment), ...Object.values(config.observerEnvironment ?? {})])
    this.evidence = new Evidence(join(config.directory, 'evidence'), config.evidenceBytes, this.#redactor)
    this.expect = createRequire(config.runtime.playwright)(config.runtime.playwright).expect
    this.#steps = new Steps(this.evidence, () => this.#view(this.page), () => this.#diagnostics, this.signal)
  }
  async #view(page: Page) {
    const screenshot = await withWindowControls(page, () => desktopScreenshot(page, this.signal, this.deadline,
      error => this.#diagnose({type: 'screenshot-retry', at: Date.now(), error: this.#redactor.error(error)})))
    return {screenshot, aria: await page.ariaSnapshot({mode: 'ai', timeout: 5000}), url: page.url(), viewport: page.viewportSize()}
  }
  // One user-visible action of a journey, recorded for review, and independent
  // parts of a journey. See evals/steps.ts. A step on another window, such as a
  // page the conversation produced, records that window's screen.
  step<T>(name: string, action: () => Promise<T>, page?: Page): Promise<T> {
    return this.#steps.run(name, action, page ? () => this.#view(page) : undefined)
  }
  sections(start: () => Promise<void>) {return this.#steps.sections(start)}
  throwIfFailed() {this.#steps.throwIfFailed()}
  cancel() {this.#cancellation.abort(new Error('Desktop evaluation interrupted'))}
  // Both artifacts were pinned by prepareDesktop. A release-pair trial deploys
  // them to one isolated installation path; cached artifacts stay immutable.
  selectCandidate() {
    if (this.#application) throw new Error('Close the isolated desktop before selecting the candidate')
    this.#runtime = this.#config.runtime
  }
  credential(name: string): string {
    const value = this.#config.observerEnvironment?.[name] ?? this.#config.environment[name]
    if (!value) throw new Error('Missing evaluation credential: ' + name)
    return value
  }
  async launch(hostConfiguration?: Json, options: {credentials?: boolean; audio?: 'synthetic'} = {}) {
    this.signal.throwIfAborted()
    if (this.#application) throw new Error('Desktop is already running')
    if (this.#captured) throw new Error('Final desktop evidence is already captured')
    const home = this.#config.nativeHome === undefined ? this.profile : await realpath(this.#config.nativeHome)
    let executable = this.#runtime.executable
    if (this.#config.previous) {
      const installation = join(this.#config.directory, 'installation')
      const started = performance.now()
      // The trial retains both verified immutable cache artifacts. Hard links
      // avoid copying their payload; deployment still verifies each changed
      // file and publishes a new inode by rename, preserving both cache inputs.
      deployDesktop(dirname(executable), installation, false, 'sha256:' + this.#runtime.identity, linkSync)
      this.log.emit('info', 'desktop.installation', {durationMs: performance.now() - started, artifact: this.#runtime.identity})
      executable = join(installation, 'Berry.exe')
    }
    await mkdir(this.workspace, {recursive: true})
    if (this.#config.account !== 'external' && !this.#account) {
      this.#account = await accountService()
      // Configure the trial before its first backend starts, through State's
      // ordinary owner. Sign-in still traverses the real account channel.
      const history = await History.open(new FileStore(join(this.profile, 'machine/machine.sqlite')), randomUUID, {log: this.log})
      try {
        const state = new State(history), saved = await state.get('machine.cloud-account', 'configuration')
        if (saved.value !== null) throw new Error('Expected an unconfigured trial account')
        await state.set('machine.cloud-account', 'configuration', saved.version, {id: 'berry-cloud', origin: this.#account.origin,
          secret: 'BERRY_CLOUD', namespace: 'machine.cloud-account', predecessor: null})
      } finally {await history.close()}
    }
    if (hostConfiguration !== undefined) {
      this.#hostConfiguration = join(this.profile, 'host-configuration.json')
      await writeFile(this.#hostConfiguration, JSON.stringify(hostConfiguration), {mode: 0o600})
      await this.evidence.json(`host-configuration/${this.#launches + 1}`, hostConfiguration)
    }
    const {_electron} = createRequire(this.#config.runtime.playwright)(this.#config.runtime.playwright) as typeof import('../../clients/app/node_modules/playwright-core/index.js')
    const environment = Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT', 'COMSPEC']
      .flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
    const evaluation = this.#config.executionProfile
    if (evaluation) {
      const prior = await readFile(join(this.#config.directory, 'usage.json'), 'utf8').then(JSON.parse).catch(error => {if (error.code !== 'ENOENT') throw error})
      if (prior) await writeJson(join(this.#config.directory, 'usage.json'), {...prior, at: new Date().toISOString(), finalized: false})
    }
    const explicit = this.#config.assembly
    if (explicit && (evaluation || !/^(?:assemblies|examples\/machines)\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.yaml$/.test(explicit.path) || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(explicit.budgetUSD)))
      throw new Error('An isolated desktop requires one captured packaged assembly and an explicit estimated budget')
    let assembly = evaluation ? await profileAssembly(join(this.#config.source, 'assemblies/assistant/machine.yaml'), this.profile, evaluation) : undefined
    if (explicit) {
      assembly = join(dirname(executable), 'resources/runtime/host', explicit.path)
      const captured = await readFile(join(this.#config.source, explicit.path)), packaged = await readFile(assembly)
      if (!captured.equals(packaged)) throw new Error('Selected evaluation assembly differs from the pinned desktop artifact')
    }
    if (assembly) await this.evidence.text(`evaluation-assembly/${this.#launches + 1}`, await readFile(assembly, 'utf8'))
    this.#application = await _electron.launch({executablePath: executable,
      acceptDownloads: true,
      args: [`--user-data-dir=${this.profile}`, `--client-port=${this.#clientPort}`,
        ...(options.audio === 'synthetic' ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'] : [])],
      // A native-account witness explicitly borrows that profile. Electron's
      // user-data directory, machine, workspace and other app data stay isolated.
      env: {...environment, ...(options.credentials === false ? {} : this.#config.environment), USERPROFILE: home, HOME: home, APPDATA: join(this.profile, 'roaming'),
        LOCALAPPDATA: join(this.profile, 'local'), BERRY_SERVER_PORT: '0', BERRY_LOG: this.#config.logLevel ?? 'debug', ...(this.#hostConfiguration ? {BERRY_HOST_CONFIG: this.#hostConfiguration} : {}),
        ...(assembly ? {BERRY_MACHINE_CONFIG: assembly, BERRY_BUDGET_USD: explicit?.budgetUSD ?? evaluation!.budgetUSD} : {})}, timeout: Math.min(60000, this.deadline - Date.now())})
    this.#launches++
    // Playwright removes its application dispatcher after an external close.
    // Retain the original child handle while it is live, including its exit.
    const launchedProcess = this.#process = this.app.process(), launch = this.#launches
    launchedProcess.once('exit', (code, signal) => {
      if (this.#process === launchedProcess) this.#diagnose({type: 'desktop-process-exit', at: Date.now(),
        launch, pid: launchedProcess.pid, code, signal})
    })
    // Guest dialogs belong to Berry's browser owner. An observer must not dismiss them.
    this.app.context().on('dialog', () => {})
    const add = (value: unknown) => this.#diagnose(value)
    this.app.context().on('page', page => this.#observe(page, add))
    for (const page of this.app.context().pages()) this.#observe(page, add)
    this.#page = await this.app.firstWindow()
    await this.page.waitForURL(url => url.protocol === 'http:', {timeout: Math.min(60000, this.deadline - Date.now())})
    // A trial owns one renderer origin across restarts, just like the installed
    // desktop. Changing it would select a different browser storage partition.
    this.#clientPort = Number(new URL(this.page.url()).port)
    await this.evidence.json(`launch/${this.#launches}`, {at: Date.now(), url: this.page.url(), profile: this.profile, pid: launchedProcess.pid,
      artifact: this.#runtime.identity, logLevel: this.#config.logLevel ?? 'debug', ...(this.#config.nativeHome ? {nativeHome: home} : {}), ...(options.audio ? {capture: options.audio} : {})})
  }
  #observe(page: Page, add: (value: unknown) => void) {
    page.setDefaultTimeout(30000)
    // Platform errors are those a person meets in Berry's or a journey's
    // windows, which use the default session. The agent's shared browser keeps
    // its own: its pages are the agent's work under test, read by its tools.
    let seen = true
    void this.#agentBrowser(page).then(agent => {seen = !agent}, () => {})
    // Each record names the page it happened on, so a failure is attributed.
    const record = (value: object) => {if (seen) add({...value, page: page.url()})}
    page.on('pageerror', error => record({type: 'pageerror', at: Date.now(), message: error.message}))
    page.on('console', message => {if (['error', 'warning'].includes(message.type())) record({type: message.type(), at: Date.now(), message: message.text(), url: message.location().url})})
    // A request is abandoned, not failed, when what started it ends first: an
    // event stream its reader closed after it answered delivered what it held,
    // and a document that a reload or navigation replaced, a section's start
    // included, abandons what it and its frames were still loading.
    let document: Request | undefined
    page.on('request', request => {if (request.isNavigationRequest() && request.frame() === page.mainFrame()) document = request})
    page.on('requestfailed', request => {
      const failure = {type: 'requestfailed', at: Date.now(), url: request.url(), method: request.method(), error: request.failure()?.errorText}
      if (failure.error !== 'net::ERR_ABORTED') {record(failure); return}
      if (document && document !== request && request.timing().startTime < document.timing().startTime) return
      void request.response().then(response => response?.headers()['content-type']?.startsWith('text/event-stream'),
        () => false).then(closed => {if (!closed) record(failure)})
    })
    page.on('response', response => {if (response.status() >= 400) record({type: 'http', at: Date.now(), url: response.url(), status: response.status()})})
  }
  async #agentBrowser(page: Page): Promise<boolean> {
    const cdp = await this.app.context().newCDPSession(page)
    try {
      const {targetInfo} = await cdp.send('Target.getTargetInfo') as {targetInfo: {targetId: string}}
      return await this.app.evaluate(({webContents, session}, id) => {
        const contents = webContents.fromDevToolsTargetId(id)
        return !!contents && contents.session !== session.defaultSession
      }, targetInfo.targetId)
    } finally {await cdp.detach().catch(() => {})}
  }
  async connectRemote(connection: {url: string; token: string; sameHost?: boolean}) {
    const transition = `${this.#launches}/${++this.#connections}`
    let disconnect: {at: number; machineUrl: string} | undefined
    await this.page.getByTestId('account-gate').or(this.page.getByRole('button', {name: 'Home', exact: true})).or(this.page.getByRole('button', {name: 'Connect to a remote machine', exact: true})).first().waitFor()
    if (await this.page.getByTestId('account-gate').isVisible()) {
      await this.attachLocal()
    }
    if (await this.page.getByRole('button', {name: 'Home', exact: true}).isVisible()) {
      await this.page.getByRole('button', {name: 'Account menu', exact: true}).click()
      await this.page.getByRole('menuitem', {name: 'Settings', exact: true}).click()
      await this.page.getByRole('button', {name: 'General', exact: true}).click()
      await this.page.getByRole('button', {name: 'Advanced settings', exact: true}).click()
      disconnect = {at: Date.now(), machineUrl: this.#api?.url
        ?? JSON.parse(await readFile(join(this.profile, 'machine/connection.json'), 'utf8')).url}
      await this.evidence.json(`disconnect/${transition}`, disconnect)
      await this.page.getByRole('button', {name: 'Disconnect', exact: true}).click()
    }
    const remote = this.page.getByRole('button', {name: 'Connect to a remote machine', exact: true})
    const address = this.page.getByRole('textbox', {name: 'Machine address', exact: true})
    await this.expect(remote.or(address)).toBeVisible()
    if (disconnect) await this.evidence.json(`disconnected/${transition}`, {...disconnect, at: Date.now()})
    if (await remote.isVisible()) await remote.click()
    await this.page.getByRole('textbox', {name: 'Machine address', exact: true}).fill(connection.url)
    await this.page.getByRole('textbox', {name: 'Access token', exact: true}).fill(connection.token)
    await this.page.getByRole('switch', {name: 'Machine runs on this device', exact: true}).setChecked(connection.sameHost === true)
    await this.page.getByRole('button', {name: 'Connect', exact: true}).click()
    this.#api = new Api(connection, this.#request, this.log)
    if (!(await this.#api.info(this.signal)).resources?.includes('account')) throw new Error('Remote client journeys require an account channel and a verified fixture session')
    await this.expect(this.page.getByRole('button', {name: 'Home', exact: true})).toBeVisible()
  }
  async connectLocal(signIn = true) {
    await this.attachLocal(signIn)
  }
  // Transport availability and completed initialization are separate facts.
  // A signed-in attachment joins the latter; other journeys join it explicitly.
  async ready() {
    for (;;) {
      this.signal.throwIfAborted()
      const info = await this.api.info(this.signal)
      this.signal.throwIfAborted()
      if (!info.initializing) return info
      await delay(50, undefined, {signal: this.signal})
    }
  }
  async attachLocal(signIn = true) {
    await this.expect(this.page.getByTestId('account-gate').or(this.page.getByRole('button', {name: 'Home', exact: true})).first()).toBeVisible({timeout: Math.max(1, this.deadline - Date.now())})
    // Join the desktop's existing startup. A retained connection.json belongs
    // to the previous runtime until the new owner publishes its ready receipt.
    let api: Api, info: Awaited<ReturnType<Api['info']>>
    for (;;) {
      this.signal.throwIfAborted()
      const connection = await this.page.evaluate(() => (window as unknown as {
        berry: {connection(): Promise<{url: string; token: string; sameHost: boolean}>}
      }).berry.connection())
      api = new Api(connection, this.#request, this.log)
      try {info = await api.info(this.signal); break}
      catch (error) {
        // Account setup can reopen the original owner between IPC and this
        // read. Join its current connection; never replay an account action.
        if (!(error instanceof Error) || !error.message.includes('transport failed (ECONNREFUSED)')) throw error
        await delay(50, undefined, {signal: this.signal})
      }
    }
    if (this.#machineId && info.machineId !== this.#machineId) throw new Error('Restart changed the retained machine identity')
    this.#machineId = info.machineId; this.#api = api; this.#accountedApi = api
    if (signIn) {
      const account = await api.resource('account', this.signal) as {phase: string}
      if (account.phase === 'signed-out') {
        if (this.#config.account === 'external') throw new Error('An external account journey must sign in through the client before requesting an authenticated connection')
        const peer = this.account
        peer.state.registered = true; peer.state.verified = true; peer.state.name = 'Evaluation account'; peer.state.password = 'controlled-evaluation-password'
        const accepted = await api.resource('account', this.signal, {action: 'signin', email: peer.email, password: peer.state.password}) as {access: unknown}
        if (!accepted.access) throw new Error('The controlled evaluation account could not sign in')
      }
      // The account gate keeps the navigation, so Home alone does not show
      // that the client has observed the sign-in. A first launch installs its
      // agents after sign-in; journeys begin on the initialized machine.
      await this.expect(this.page.getByTestId('account-gate')).toHaveCount(0, {timeout: Math.max(1, this.deadline - Date.now())})
      await this.ready()
      await this.expect(this.page.getByRole('button', {name: 'Home', exact: true})).toBeVisible({timeout: Math.max(1, this.deadline - Date.now())})
    }
    if (this.#config.executionProfile && !this.#usageObservation) {
      this.#usageObservation = new Observation(async () => {
        const usage = await this.#accountedApi!.resource('usage', AbortSignal.timeout(5000))
        await writeJson(join(this.#config.directory, 'usage.json'), {at: new Date().toISOString(), finalized: false, usage})
      }, error => this.#diagnose({type: 'usage-observation', at: Date.now(), message: this.#redactor.error(error)}))
      await this.#usageObservation.start()
    }
  }
  async close() {
    await this.#usageObservation?.close(); this.#usageObservation = undefined
    let usage = this.#accountedApi && this.#config.executionProfile ? await this.#accountedApi.resource('usage', AbortSignal.timeout(5000)).catch(() => undefined) : undefined
    const app = this.#application; this.#application = undefined; this.#page = undefined
    const closedProcess = this.#process; this.#process = undefined
    if (app) {
      const pid = closedProcess?.pid
      await this.evidence.json(`close/${this.#launches}`, {at: Date.now(), pid, machineUrl: this.#api?.url})
      if (!closedProcess || closedProcess.exitCode === null && closedProcess.signalCode === null) await app.close()
      await this.evidence.json(`closed/${this.#launches}`, {at: Date.now(), pid,
        code: closedProcess?.exitCode ?? null, signal: closedProcess?.signalCode ?? null})
    }
    if (usage && app) usage = await closedUsage(join(this.profile, 'machine/machine.sqlite'), (usage as {since: number}).since, this.#config.executionProfile!.budgetUSD)
    if (usage) await writeJson(join(this.#config.directory, 'usage.json'), {at: new Date().toISOString(), finalized: true, usage})
  }
  async wait<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
    for (;;) {this.signal.throwIfAborted(); const value = await read(); if (done(value)) return value; await delay(250, undefined, {signal: this.signal})}
  }
  async historyRecords(instance: string): Promise<HistoryPage['records']> {
    let page = await this.api.history(instance, this.signal, {after: 0})
    const end = page.end, records = [...page.records]
    if (end > 4096) throw new Error('The desktop witness exceeded its 4096-record conversation allowance')
    while (page.more) {
      const after = page.cursor
      page = await this.api.history(instance, this.signal, {after, before: end})
      if (page.start !== after || page.end !== end || page.cursor <= after) throw new Error('The original history snapshot did not advance')
      records.push(...page.records)
    }
    if (records.length !== end) throw new Error('The original history snapshot is incomplete')
    return records
  }
  async capture() {
    if (this.#captured && !this.#application) return
    if (this.#captured) throw new Error('Final desktop evidence was already captured')
    this.#captured = true
    // Large retained media belongs to the ordinary scenario lifetime. Observe
    // for at most two minutes while its original deadline/cancellation remains
    // authoritative. Only an already cancelled session uses cleanup's bounded
    // twenty-second allowance; collection never restarts or extends work.
    const signal = this.signal.aborted ? AbortSignal.timeout(20000)
      : AbortSignal.any([this.signal, AbortSignal.timeout(120000)])
    const capture = async (name: string, action: () => Promise<void>) => {
      try {await action()} catch (error) {await this.evidence.gap(name + ': ' + this.#redactor.error(error))}
    }
    if (this.#api) {
      if (this.#config.executionProfile && this.#accountedApi) await capture('usage', async () => this.evidence.json('usage', await this.#accountedApi!.resource('usage', signal)))
      await capture('history', () => this.evidence.save('history.bundle', this.api.export(undefined, signal,
        {bytes: this.evidence.remainingBytes, values: 200000}), 'application/json'))
      await capture('machine', async () => this.evidence.json('machine', await this.api.info(AbortSignal.timeout(5000))))
      await capture('instances', async () => this.evidence.json('instances', await this.api.instances(AbortSignal.timeout(5000))))
      await capture('account', async () => {
        const account = await this.api.resource('account', AbortSignal.timeout(5000)) as Record<string, unknown>
        await this.evidence.json('account', Object.fromEntries(['phase', 'busy', 'access', 'feedback', 'message', 'origin',
          'machineId', 'accountId', 'enrollmentId', 'revision', 'connectionFailure'].map(key => [key, account[key] ?? null])))
      })
    }
    for (const [index, page] of (this.#application?.windows() ?? []).entries()) {
      await capture('page', async () => this.evidence.text(`pages/${index}/text`, await page.locator('body').innerText({timeout: 5000})))
      // Native guest capture cannot run while hidden; do not alter focus to capture it.
      await capture('screenshot', async () => {
        const bytes = await desktopScreenshot(page, this.signal, this.deadline,
          error => this.#diagnose({type: 'screenshot-retry', at: Date.now(), page: index, error: this.#redactor.error(error)}))
        await this.evidence.save(`pages/${index}/screenshot.png`, bytes, 'image/png')
      })
    }
    await this.evidence.json('diagnostics', this.#diagnostics)
    if (this.#overflow) await this.evidence.gap('Desktop diagnostic allowance exceeded')
  }
  async finish(error?: unknown) {
    let closed = false
    try {
      if (error !== undefined) await this.evidence.json('failure', {message: this.#redactor.error(error)})
      await this.capture()
    } finally {
      try {await this.close(); closed = true}
      finally {
        try {await this.#account?.close()}
        finally {
          if (!await this.#logging.close()) await this.evidence.gap('Desktop observer diagnostic output was incomplete')
          await this.evidence.seal(); await writeFile(join(this.#config.directory, 'finished'), closed ? 'closed' : 'close-failed', {mode: 0o600})
          // The isolated application is closed. Shader/HTTP caches are derived;
          // History and all original evidence remain available for regrading.
          try {await writeJson(join(this.#config.directory, 'cache-cleanup.json'), {removed: await cleanTrialCaches(this.#config.directory)})}
          catch (error) {await writeJson(join(this.#config.directory, 'cache-cleanup.json'), {error: this.#redactor.error(error)})}
        }
      }
    }
  }
}
