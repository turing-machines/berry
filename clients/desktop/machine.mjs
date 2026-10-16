import { fork } from 'node:child_process'
import { readFile, mkdir, writeFile, link, unlink } from 'node:fs/promises'
import { join, delimiter } from 'node:path'
import { randomUUID } from 'node:crypto'

const environmentKeys = ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'PATHEXT', 'LANG', 'LC_ALL', 'LC_CTYPE']
// Host configuration reaches only the backend. It is never added to the
// persistent environment inherited by authored programs.
export const backendEnvironmentKeys = Object.freeze(['BERRY_SERVER_PORT', 'BERRY_HOST_CONFIG', 'BERRY_MACHINE_CONFIG', 'BERRY_BUDGET_USD', 'BERRY_LOG',
  'HOME', 'USERPROFILE', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH'])

async function hostEnvironment(directory, supplied) {
  const file = join(directory, 'host.json')
  const defaults = Object.fromEntries(environmentKeys.flatMap(key => supplied[key] === undefined ? [] : [[key, supplied[key]]]))
  try { await readFile(file) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(defaults), { flag: 'wx', mode: 0o600 })
      try { await link(temporary, file) }
      catch (error) { if (error.code !== 'EEXIST') throw error }
    } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error }) }
  }
  const stored = JSON.parse(await readFile(file, 'utf8'))
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)
    || Object.entries(stored).some(([key, value]) => !environmentKeys.includes(key) || typeof value !== 'string')) {
    throw new Error('Invalid local host environment')
  }
  return stored
}

function connection(value) {
  const url = new URL(value.url)
  if (url.origin !== value.url || url.hostname !== '127.0.0.1' || url.protocol !== 'http:'
    || !/^[\x21-\x7e]{32,256}$/.test(value.token) || typeof value.machineId !== 'string'
    || !Number.isSafeInteger(value.pid) || value.pid < 1) throw new Error('Invalid local machine endpoint')
  return value
}

export class DesktopMachine {
  #options
  #child
  #starting
  #stopping
  #exited
  #connection
  #workspace
  #status = 'Stopped'
  #phase = 'connecting'
  #startedAt
  #failure
  #epoch = 0
  #runningSince
  #restarts = 0
  #restartTimer

  constructor(options) { this.#options = options }
  get status() { return this.#status }
  get startup() { return { status: this.#status, phase: this.#phase, startedAt: this.#startedAt, ...(this.#failure ? {error: this.#failure} : {}) } }

  // A window's held event streams are carried by this process's own sockets.
  // A renderer has six connections per host: a few open conversations held
  // them all, and every ordinary request then waited. Only event streams pass;
  // the window supplies its own credentials and the machine admits them.
  // Chromium hands this handler no Origin for a window's own fetch, so only a
  // foreign one is refused.
  async relay(request, origin) {
    const cors = {'access-control-allow-origin': origin, vary: 'Origin'}, url = new URL(request.url)
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: {...cors,
      'access-control-allow-methods': 'GET', 'access-control-allow-headers': 'Authorization, Last-Event-ID'}})
    const endpoint = this.#status === 'Running' ? this.#connection?.url : undefined
    const supplied = request.headers.get('origin')
    if (request.method !== 'GET' || url.host !== 'local' || !endpoint || supplied !== null && supplied !== origin
      || !/^\/(?:observations|machine\/events|resources\/[a-z][a-z0-9-]{0,63}\/events|ports\/[^/]+\/events)$/.test(url.pathname)) {
      return new Response(null, {status: 404, headers: cors})
    }
    const upstream = new AbortController(), headers = {}
    for (const name of ['authorization', 'last-event-id', 'accept']) if (request.headers.has(name)) headers[name] = request.headers.get(name)
    let response
    try { response = await fetch(endpoint + url.pathname + url.search, {headers, signal: upstream.signal}) }
    catch { return new Response(null, {status: 502, headers: cors}) }
    const reader = response.body?.getReader()
    const body = reader && new ReadableStream({
      async pull(controller) {
        try { const chunk = await reader.read(); if (chunk.done) controller.close(); else controller.enqueue(chunk.value) }
        catch (error) { controller.error(error) }
      },
      cancel(reason) { upstream.abort(reason); return reader.cancel(reason).catch(() => {}) },
    })
    return new Response(body ?? null, {status: response.status, headers: {...cors, 'cache-control': 'no-store',
      'content-type': response.headers.get('content-type') ?? 'application/octet-stream'}})
  }
  /** The running machine's working folder, where its agents keep the person's files. */
  get workspace() {return this.#status === 'Running' ? this.#workspace : undefined}
  owns(connection, machineId) {
    return this.#status === 'Running' && !!this.#connection && this.#connection.machineId === machineId
      && this.#connection.url === connection?.url && this.#connection.token === connection?.token
  }
  #change(status, phase = this.#phase) {
    if (status === 'Running' && this.#status !== 'Running') this.#runningSince = Date.now()
    this.#status = status
    this.#phase = phase
    this.#options.changed?.(status)
  }

  // The shell supervises the machine like a service manager: a machine that was
  // running and exits unexpectedly is started again, without waiting for a
  // window. The delay doubles from ten seconds to five minutes; ten minutes of
  // healthy running resets it. A failed startup is reported, not retried.
  #restart(ranFor) {
    const {initialMs = 10000, maximumMs = 300000, resetMs = 600000} = this.#options.restart ?? {}
    if (ranFor >= resetMs) this.#restarts = 0
    const delay = Math.min(initialMs * 2 ** this.#restarts++, maximumMs), epoch = this.#epoch
    clearTimeout(this.#restartTimer)
    this.#restartTimer = setTimeout(() => {
      if (epoch === this.#epoch && !this.#child && !this.#stopping) void this.ensure().catch(() => {})
    }, delay)
  }

  async reopen(machineId) {
    if (!this.#connection || this.#connection.machineId !== machineId) throw new Error('Only the connected local machine can be reopened here')
    if (!this.#child || this.#child.pid !== this.#connection.pid) throw new Error('This window does not own the attached machine process. Reopen it through its original owner.')
    await this.stop()
    return this.ensure()
  }

  ensure() {
    if (this.#stopping) return Promise.reject(new Error('The local machine is stopping'))
    // The owned child's lifetime already proves this connection. Another window
    // reading it must not publish Starting and temporarily revoke reopen rights.
    if (this.#status === 'Running' && this.#connection && this.#child?.pid === this.#connection.pid && this.#child.exitCode === null) {
      return Promise.resolve({url: this.#connection.url, token: this.#connection.token, sameHost: true})
    }
    // An in-process reopen retains this exact child. Join its next readiness
    // message rather than probing its retiring endpoint or admitting a writer.
    const child = this.#child
    if (child && child.pid === this.#connection?.pid && child.exitCode === null) {
      if (this.#failure) return Promise.reject(new Error(this.#failure))
      this.#starting ??= new Promise((resolve, reject) => {
        const finish = (error, value) => {
          child.off('message', ready); child.off('error', failed); child.off('exit', failed)
          if (error) reject(error); else resolve(value)
        }
        const failed = () => finish(new Error(this.#failure ?? 'The original local machine stopped before readiness'))
        const ready = message => {
          if (message?.type === 'failed') {failed(); return}
          if (message?.type !== 'ready') return
          try {
            const observed = connection(message.connection)
            if (this.#child !== child || this.#stopping || observed.pid !== child.pid) throw new Error('Local machine ownership changed before readiness')
            finish(undefined, {url: observed.url, token: observed.token, sameHost: true})
          } catch (error) {finish(error)}
        }
        child.on('message', ready); child.once('error', failed); child.once('exit', failed)
      }).finally(() => {this.#starting = undefined})
      return this.#starting
    }
    this.#starting ??= this.#start(this.#epoch).catch(error => { this.#change('Failed'); throw error }).finally(() => { this.#starting = undefined })
    return this.#starting
  }

  async #start(epoch) {
    const options = this.#options
    this.#startedAt = Date.now()
    this.#failure = undefined
    this.#change('Starting', 'connecting')
    const active = () => { if (epoch !== this.#epoch) throw new Error('Local machine startup was cancelled') }
    let saved
    try { saved = connection(JSON.parse(await readFile(join(options.directory, 'connection.json'), 'utf8'))) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    if (saved) {
      try {
        const response = await fetch(saved.url + '/machine', { headers: { authorization: `Bearer ${saved.token}` }, signal: AbortSignal.timeout(2500) })
        if (response.ok && (await response.json()).machineId === saved.machineId) {
          active()
          this.#connection = saved
          this.#change('Running')
          return { url: saved.url, token: saved.token, sameHost: true }
        }
      } catch { /* An unanswered endpoint is stale evidence, not an owner. */ }
      // A recorded PID is reused after a reboot or crash. History's own writer
      // guard, released only by its process's exit, excludes a live owner.
      // Windows can confirm OS exit just before Node delivers the child's exit
      // event. Join that exact child before admitting the next history writer.
      if (this.#child?.pid === saved.pid) {
        let timer
        try {await Promise.race([this.#exited, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('The previous local machine exit is not yet observed')), 2500)
        })])} finally {clearTimeout(timer)}
        active()
      }
    }
    if (this.#child) throw new Error('The previous local machine has not exited')
    const configuredCredentials = await options.credentials()
    active()
    const credentials = configuredCredentials ?? {}
    this.#change('Starting', 'launching')
    await mkdir(options.directory, { recursive: true, mode: 0o700 })
    // Launchers can supply different PATH/TEMP spellings. The installation's
    // execution environment is configuration, not ambient state on every boot.
    const environment = await hostEnvironment(options.directory, options.environment)
    active()
    const nodeDirectory = join(options.runtime, 'node', ...(process.platform === 'win32' ? [] : ['bin']))
    const child = fork(join(options.runtime, 'host/composition/desktop-host.ts'), [options.directory, options.origin], {
      execPath: join(nodeDirectory, process.platform === 'win32' ? 'node.exe' : 'node'), execArgv: [],
      cwd: join(options.runtime, 'host'), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: { ...environment, PATH: nodeDirectory + delimiter + (environment.PATH ?? ''),
        ...(options.artifactId ? {BERRY_ARTIFACT_ID: options.artifactId} : {}),
        ...Object.fromEntries(backendEnvironmentKeys.flatMap(key => options.environment[key] === undefined ? [] : [[key, options.environment[key]]])) },
    })
    this.#child = child
    let diagnostics = ''
    const redact = text => Object.values(credentials).filter(value => typeof value === 'string' && value)
      .reduce((result, secret) => result.replaceAll(secret, '[redacted]'), text)
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', text => { diagnostics = (diagnostics + text).slice(-65536) })
    child.on('message', message => {
      // Every readiness, the first included, names the working folder.
      if (message?.type === 'ready') this.#workspace = typeof message.workspace === 'string' && message.workspace ? message.workspace : undefined
      if (message?.type === 'key-protection' && typeof message.id === 'string' && message.id.length <= 64 && ['seal', 'open'].includes(message.operation) && typeof message.value === 'string' && message.value.length <= 131072) {
        Promise.resolve().then(() => options.keyProtection?.(message.operation, Buffer.from(message.value, 'base64'))).then(value => {
          if (child.connected) child.send({type: 'key-protection-result', id: message.id, ...(value ? {value: Buffer.from(value).toString('base64')} : {})}, () => {})
        }, () => {if (child.connected) child.send({type: 'key-protection-result', id: message.id}, () => {})})
      }
      // Observe the entire child lifetime, including Reset's in-process boot.
      // The one-shot ensure() listener is removed after the first ready message.
      if (message?.type === 'failed' && typeof message.message === 'string') {
        diagnostics = (diagnostics + '\n' + message.message).slice(-65536)
        this.#failure = redact(message.message).slice(0, 2048)
        this.#change('Failed')
      } else if (message?.type === 'progress' && ['reset-history', 'reset-settings', 'reset-processes', 'reset-erasing', 'reset-restoring', 'components', 'assembly', 'history', 'restoring', 'services'].includes(message.phase)) {
        // Background capability preparation cannot revoke the already usable
        // HTTP connection or remount the workspace. Reset reports foreground
        // progress for its new generation through the same original owner.
        this.#change(message.background === true ? this.#status : 'Starting', message.phase)
      } else if (message?.type === 'ready' && this.#connection) {
        try {this.#connection = connection(message.connection); this.#failure = undefined; this.#change('Running')}
        catch (error) {this.#failure = error.message; this.#change('Failed')}
      }
    })
    // Keep a bounded host failure after the process and its HTTP endpoint are
    // gone. This is diagnostic evidence, never another machine state owner.
    let diagnosticWrite = Promise.resolve()
    child.once('exit', (code, signal) => {
      if (code === 0 && signal === null) return
      diagnosticWrite = writeFile(join(options.directory, 'backend-error.json'), JSON.stringify({at: Date.now(), code, signal,
        diagnostics: redact(diagnostics)}), {mode: 0o600}).catch(() => {})
    })
    this.#exited = new Promise(resolve => {
      const exited = async () => {
        // A stopped owner must not leave a profile write racing Reset, deletion
        // or the next owner. The exit listener above starts this bounded write.
        await diagnosticWrite
        if (this.#child === child) {
          const unexpected = !this.#stopping && (child.exitCode !== 0 || child.signalCode), ranFor = this.#runningSince === undefined ? undefined : Date.now() - this.#runningSince
          this.#child = undefined; this.#connection = undefined; this.#runningSince = undefined
          if (unexpected) this.#failure ??= 'Local machine process stopped unexpectedly'
          this.#change(this.#failure ? 'Failed' : 'Stopped')
          if (unexpected && ranFor !== undefined) this.#restart(ranFor)
        }
        resolve()
      }
      child.once('exit', exited)
      child.once('error', exited)
    })
    try {
      return await new Promise((resolve, reject) => {
        // Readiness belongs to the backend, not a wall-clock guess about the
        // user's history size. Explicit stop/quit cancels this wait.
        const finish = (error, value) => {
          child.off('message', receive)
          child.off('error', failed)
          child.off('exit', failed)
          if (error) reject(error); else resolve(value)
        }
        const failed = (cause, signal) => {
          const detail = cause instanceof Error ? cause.message
            : diagnostics.split(/\r?\n/).find(line => /^\w*Error(?:\s|:|\[)/.test(line))
          const outcome = cause instanceof Error ? '' : signal ? ` (${signal})` : ` (exit ${cause})`
          finish(new Error('Local machine process stopped before startup' + outcome
            + (detail ? ': ' + redact(detail).slice(0, 2048) : '')))
        }
        const receive = message => {
          if (message?.type === 'ready') {
            try {
              this.#connection = connection(message.connection)
              this.#change('Running')
              const connected = { url: this.#connection.url, token: this.#connection.token, sameHost: true }
              Promise.resolve(message.credentialsImported ? options.credentialsImported?.() : undefined).then(() => finish(undefined, connected), error => finish(error))
            } catch (error) { finish(error) }
          } else if (message?.type === 'failed') finish(new Error(redact(message.message)))
        }
        child.on('message', receive)
        child.once('error', failed)
        child.once('exit', failed)
        // The runtime loads its modules while the shell finishes its browser
        // endpoint; boot is sent once both exist, or not at all after stop.
        Promise.resolve(options.browserEndpoint).then(browserEndpoint => {
          active()
          child.send({ type: 'boot', credentials, keyProtection: !!options.keyProtection, browserEndpoint }, error => { if (error) finish(error) })
        }).catch(error => finish(error))
      })
    } catch (error) { await this.stop(); throw error }
  }

  stop() {
    this.#epoch++
    clearTimeout(this.#restartTimer)
    if (this.#stopping) return this.#stopping
    const child = this.#child
    if (!child) return Promise.resolve()
    this.#change('Stopping')
    this.#stopping = (async () => {
      if (child.connected) child.send({ type: 'stop' }, () => {})
      const force = setTimeout(() => child.kill('SIGKILL'), 10000)
      let deadline
      try {
        await Promise.race([this.#exited, new Promise((_, reject) => {
          deadline = setTimeout(() => reject(new Error('Local machine termination could not be confirmed')), 15000)
        })])
      } finally { clearTimeout(force); clearTimeout(deadline) }
    })().finally(() => { this.#stopping = undefined })
    return this.#stopping
  }
}
