import {createServer} from 'node:http'
import {timingSafeEqual} from 'node:crypto'
import {join} from 'node:path'
import {rm} from 'node:fs/promises'
import {addAbortSignal} from 'node:stream'
import {errorText} from '../../utils/error.ts'
import {hostFrames} from './host-bridge.ts'
import {environmentLaunch, launchProcess} from './launch.ts'
import {resolveEnvironment} from '../secrets/environment.ts'
import {Process} from '../process/process.ts'
import {DockerSandboxResource} from '../sandbox/resource.ts'
import {SandboxUncertain} from '../sandbox/contract.ts'
import {SystemClock} from '../clock/system.ts'
import {Refusal} from '../refusal.ts'
import {ProcessOwners} from './process-owners.ts'
import {ownerIdentity, ownerRead, ownerWrite, OwnerJournal, type OwnerState, type OwnerStart} from './owner.ts'
import {OwnerAdmission} from './owner-admission.ts'
import {processStart, type SubjectIdentity} from '../process/process-identity.ts'
import type {ProcessObservation} from '../process/contract.ts'

type Subject = Awaited<ReturnType<typeof launchProcess>>

// What a successor needs to prove this subject ended if this owner dies first.
// A sandboxed subject runs in a container this host cannot end by PID.
async function subjectIdentity(subject: Subject, sandboxed: boolean): Promise<SubjectIdentity | undefined> {
  const pid = subject.pid
  if (sandboxed || pid === undefined) return
  if (process.platform === 'win32') return subject instanceof Process ? {pid, job: true} : undefined
  const start = await processStart(pid)
  return typeof start === 'string' ? {pid, start} : undefined
}

// This executable owns one OS resource. Losing the runtime backend's IPC does
// not stop that resource once admitted. Before admission, a standby exits
// promptly on parent disconnect without touching storage. The parent
// disconnects a standby it has left idle; this process keeps no idle clock
// of its own, which could fire while a start message was on its way.
let admitted = false
process.once('disconnect', () => {if (!admitted) process.exit(0)})
process.once('message', (message: OwnerStart) => {
  admitted = true
  void run(message).catch(error => {
    // Initialization can fail before a journal exists. The startup channel
    // must carry that cause before this owner exits.
    if (process.connected) process.send?.({ready: false, error: errorText(error)}, () => process.exit(1))
    else process.exit(1)
  })
})
// Loading this module cannot launch a subject. The parent sends launch inputs
// only after this handshake, so an import failure is provably before effects.
process.send?.({listening: true})

async function run(message: OwnerStart) {
  const directory = message.directory
  const identity = ownerIdentity(await ownerRead(join(directory, 'owner.json')))
  let subject: Subject | undefined, failure: string | undefined, cleanupFailure: string | undefined
  let identified: SubjectIdentity | undefined
  let finished = false, refused = false, recording: Promise<void> = Promise.resolve(), previous = ''
  const observers = new Set<() => void>(), clock = new SystemClock()
  const lifetime = new AbortController()
  const requests = new Set<Promise<void>>()
  const journal = await OwnerJournal.create(directory, identity)
  const persist = () => recording = recording.catch(() => {}).then(async () => {
    const pages: {after: number; cursor: number; stdout: string; stderr: string; output?: string}[] = []
    let cursor = journal.cursor
    if (subject instanceof Process) {
      for (const part of subject.output(cursor)) {
        pages.push({after: cursor, cursor: part.cursor, stdout: part.stream === 'stdout' ? part.text : '',
          stderr: part.stream === 'stderr' ? part.text : '', ...(message.launch.orderedOutput ? {output: part.text} : {})})
        cursor = part.cursor
      }
    }
    const screen = subject && 'resize' in subject ? await subject.read() : undefined
    const observation: ProcessObservation = screen ?? {stdout: '', stderr: '', cursor, more: false,
      ...(message.launch.orderedOutput ? {output: ''} : {}),
      ...(subject instanceof Process && subject.startup !== undefined ? {startup: subject.startup} : {}),
      ...(subject?.status ?? {state: cleanupFailure ? 'unknown' : finished ? 'exited' : 'starting', exitCode: null, signal: null, timedOut: false, truncated: false})}
    const state: OwnerState = {token: identity.token, version: identity.version,
      observation: finished && refused && failure && !cleanupFailure ? {...observation, refused: true, reason: failure} : observation, offset: subject?.cursor ?? 0,
      finished, ...(identified ? {subject: identified} : {}), ...(failure ? {failure} : {}), ...(cleanupFailure ? {cleanupFailure} : {})}
    const encoded = JSON.stringify(state)
    if (pages.length || encoded !== previous) {journal.write(state, pages); previous = encoded}
  })
  const http = createServer({requestTimeout: 35000, headersTimeout: 5000, maxHeaderSize: 4096}, (request, response) => {
    const operation = (async () => {
      const expected = Buffer.from('Bearer ' + identity.token), provided = Buffer.from(request.headers.authorization ?? '')
      if (request.method !== 'POST' || request.url !== '/' || request.headers.origin !== undefined
        || expected.length !== provided.length || !timingSafeEqual(expected, provided)) {response.writeHead(403); response.end(); return}
      response.setHeader('x-berry-owner', identity.token)
      response.setHeader('content-type', 'application/json')
      lifetime.signal.throwIfAborted()
      if (requests.size >= 16) throw new Refusal('Owner request capacity reached')
      const disconnected = new AbortController()
      response.once('close', () => disconnected.abort())
      const signal = AbortSignal.any([lifetime.signal, disconnected.signal, AbortSignal.timeout(32000)])
      // An incomplete body has accepted no operation. Its lifetime must not
      // keep the journal open after the subject and receipt window have ended.
      addAbortSignal(signal, request)
      const chunks: Buffer[] = []; let size = 0
      for await (const chunk of request) {size += chunk.length; if (size > hostFrames.request) throw new Refusal('Owner input exceeds its bound'); chunks.push(chunk)}
      signal.throwIfAborted()
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      let value: unknown
      if (input.action === 'status') {
        if (input.wait === true && !finished) {
          const waiting = new AbortController()
          let wake!: () => void
          const changed = new Promise<void>(resolve => {wake = resolve})
          observers.add(wake)
          try {
            await Promise.race([changed, clock.wait(25000, AbortSignal.any([signal, waiting.signal]))])
            signal.throwIfAborted()
          } finally {observers.delete(wake); waiting.abort()}
        }
        if (finished) await persist()
        value = {...journal.state, observation: {...journal.state.observation, ...subject?.status}, finished}
      }
      else if (input.action === 'read' || input.action === 'observe') {
        if (input.action === 'observe') await subject?.observe(input.after, Math.max(0, Math.min(30000, input.milliseconds)), signal)
        await persist()
        value = journal.read(input.after)
      }
      else {
        if (!subject) throw new Refusal('Subject has not started')
        if (input.action === 'write') {await subject.write(input.chars, input.end, signal); value = {written: true}}
        else if (input.action === 'discard') {
          // Validate before accepting the prefix. Reclamation follows the
          // committed cursor, so a failed write cannot release unread data.
          if (subject instanceof Process) subject.output(input.after).next()
          await persist()
          journal.discard(input.after)
          await subject.discard(input.after)
          value = {acknowledged: true}
        }
        else if (input.action === 'resize' && 'resize' in subject) {await subject.resize(input.cols, input.rows); value = {resized: true}}
        else if (input.action === 'stop') {await subject.stop(); await subject.done; await persist(); value = {stopped: true}}
        else throw new Refusal('Unsupported owner operation')
      }
      response.end(JSON.stringify({value}))
    })().catch(error => {
      if (response.destroyed) return
      response.writeHead(error instanceof Refusal ? 409 : 503)
      response.end(JSON.stringify({error: errorText(error), refusal: error instanceof Refusal}))
    })
    requests.add(operation)
    void operation.finally(() => {requests.delete(operation)})
  })
  http.maxConnections = 24
  let interval: ReturnType<typeof setInterval> | undefined
  try {
    await new Promise<void>((resolve, reject) => {http.once('error', reject); http.listen(0, '127.0.0.1', resolve)})
    identity.port = (http.address() as {port: number}).port
    await ownerWrite(join(directory, 'owner.json'), identity)
    await persist()
    const c = message.configuration
    const sandbox = c.sandbox ? new DockerSandboxResource(c.sandbox.package, c.sandbox.configuration,
      {workspace: c.sandbox.workspace, environment: c.sandbox.environment, endpoint: c.sandbox.endpoint,
        ...(c.sandbox.configuration.workspaceMB === undefined ? {} : {workspaceMB: c.sandbox.configuration.workspaceMB})}) : undefined
    await sandbox?.open()
    if (ProcessOwners.bindingVersion(ProcessOwners.identity(c.package, c.secretNamespace, sandbox?.version, c.directory, c.workspace)) !== identity.version) throw new Error('Process owner implementation differs from its admitted binding')
    // The original duration includes owner bootstrap. The same host's monotonic
    // clock crosses this private IPC; a wall-clock correction cannot expire or
    // extend the command. The retained wall deadline is only its dated context.
    const elapsed = Math.ceil(Number(process.hrtime.bigint() - BigInt(message.monotonicStart)) / 1e6)
    const platform = sandbox ? 'linux' : process.platform
    const launch = environmentLaunch({...message.launch, timeout: message.launch.timeout === null ? null : Math.max(0, message.launch.timeout - elapsed)}, platform)
    const added = await resolveEnvironment(undefined, message.added, 'process')
    try {
      subject = await launchProcess(launch, platform, c.environment, clock, added.environment, [...added.values, ...message.redactions], () => lifetime.signal.throwIfAborted(), sandbox)
      await subject.ready
    } catch (error) {
      // A native spawn refusal proves the command never started. A lost
      // transport acknowledgement or a failure after ready has no such proof.
      refused = !sandbox && error instanceof Refusal
      throw error
    }
    identified = await subjectIdentity(subject, sandbox !== undefined)
    await persist()
    await OwnerAdmission.release(directory, identity.token)
    if (process.connected) process.send?.({ready: true}, () => {})
    let pending = false
    interval = setInterval(() => {
      if (pending) return
      pending = true
      // A journal that stays unwritable past the write's own bound ends the
      // subject, and the final journal says why when it can be written.
      void persist().catch(error => {
        failure ??= 'Process journal could not be written: ' + errorText(error)
        void subject?.stop().catch(() => {})
      }).finally(() => {pending = false})
    }, 250)
    await subject.done
  } catch (error) {
    failure = errorText(error)
    if (error instanceof SandboxUncertain) cleanupFailure = error.message
    if (subject) {
      try {await subject.stop(); await subject.done}
      catch (error) {
        // A failed operation may still have confirmed termination. Only the
        // process owner decides whether its resources were released.
        if (subject.cleanupFailure || subject.status.state !== 'exited') cleanupFailure = errorText(subject.cleanupFailure ?? error)
      }
    }
  } finally {
    clearInterval(interval)
    if (!cleanupFailure && message.cleanup) {
      try {await rm(message.cleanup, {recursive: true, force: true, maxRetries: 3, retryDelay: 100})}
      catch (error) {cleanupFailure = 'Captured program cleanup failed: ' + errorText(error)}
    }
    if (subject?.cleanupFailure) cleanupFailure ??= errorText(subject.cleanupFailure)
    finished = true
    let recorded = true
    await persist().catch(() => {recorded = false})
    if (failure && process.connected)
      process.send?.({ready: false, error: failure, refused: recorded && refused && !cleanupFailure}, () => {})
    for (const wake of observers) wake()
    // A final journal remains after this short receipt window. No daemon is
    // kept alive merely to serve completed output.
    setTimeout(() => {
      lifetime.abort(new Refusal('Process owner is releasing its journal'))
      void (async () => {
        // The acknowledged endpoint stays alive until every admitted request
        // has stopped using the journal and its connection has closed. HTTP
        // listener closure alone cannot prove SQLite released its WAL locks.
        await Promise.allSettled(requests)
        await recording.catch(() => {})
        journal.close()
        http.close()
      })().catch(() => {process.exit(1)})
    }, 2000)
  }
}
