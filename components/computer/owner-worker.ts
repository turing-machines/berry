import {createServer} from 'node:http'
import {timingSafeEqual} from 'node:crypto'
import {join} from 'node:path'
import {rm, readFile} from 'node:fs/promises'
import {LocalComputerResource} from './resource.ts'
import {Process} from './process.ts'
import {DockerSandboxResource} from '../sandbox/resource.ts'
import {SandboxUncertain} from '../sandbox/contract.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'
import {ownerIdentity, ownerRead, ownerWrite, type OwnerJournal, type OwnerStart} from './owner.ts'
import {Pty} from './pty.ts'
import {processStart, type SubjectIdentity} from './process-identity.ts'
import type {ProcessHandle, ProcessObservation} from '../../machine/computer.ts'

// What a successor needs to prove this subject ended if this owner dies first.
// A sandboxed subject runs in a container this host cannot end by PID.
async function subjectIdentity(subject: ProcessHandle, sandboxed: boolean): Promise<SubjectIdentity | undefined> {
  const pid = subject instanceof Process || subject instanceof Pty ? subject.pid : undefined
  if (sandboxed || pid === undefined) return
  if (process.platform === 'win32') return subject instanceof Process ? {pid, job: true} : undefined
  const start = await processStart(pid)
  return typeof start === 'string' ? {pid, start} : undefined
}

// This executable owns one OS resource. Losing the machine backend's IPC does
// not stop that resource. Only authenticated commands or its own limits do.
const directory = process.argv[2]!
const timer = setTimeout(() => process.exit(1), 30000)
process.once('message', async (message: OwnerStart) => {
  clearTimeout(timer)
  const identity = ownerIdentity(await ownerRead(join(directory, 'owner.json')))
  let subject: Awaited<ReturnType<LocalComputerResource['start']>> | undefined, failure: string | undefined, cleanupFailure: string | undefined
  let identified: SubjectIdentity | undefined
  let finished = false, active = 0, recording: Promise<void> = Promise.resolve(), previous = ''
  // A cursor given to a reader stays readable after the process ends: the
  // journal keeps a page boundary at each one. A command read up to cursor 7
  // while it ran was refused at 7 once it had exited, because the retained
  // pages were cut by size alone. The most recent 128 are kept.
  const cuts = new Set<number>()
  const given = (value: ProcessObservation) => {
    cuts.delete(value.cursor); cuts.add(value.cursor)
    if (cuts.size > 128) cuts.delete(cuts.values().next().value!)
    return value
  }
  const snapshot = async (allOutput = true): Promise<OwnerJournal> => {
    const pages: OwnerJournal['pages'] = []
    if (subject) {
      let after = subject.cursor
      const bounds = [...cuts].sort((left, right) => left - right)
      for (;;) {
        const value = subject instanceof Process ? subject.read(after, bounds.find(cursor => cursor > after)) : await subject.read(after)
        pages.push({after, value})
        if (!value.more || !allOutput) break
        if (value.cursor <= after || pages.length > 256) throw new Error('Process journal cursor did not advance')
        after = value.cursor
      }
    }
    return {...identity, offset: subject?.cursor ?? 0, pages,
      observation: pages[0]?.value ?? {stdout: '', stderr: '', cursor: 0, more: false, state: cleanupFailure ? 'unknown' : finished ? 'exited' : 'starting', exitCode: null, signal: null, timedOut: false, truncated: false},
      finished, ...(identified ? {subject: identified} : {}), ...(failure ? {failure} : {}), ...(cleanupFailure ? {cleanupFailure} : {})}
  }
  let latest: OwnerJournal = await snapshot()
  // One failed write must not refuse every later one: the next persist writes
  // the then-current journal, so a missed update is repaired by its successor.
  const persist = () => recording = recording.catch(() => {}).then(async () => {
    try {latest = await snapshot()}
    catch (error) {failure = error instanceof Error ? error.message : 'Process observation failed'; latest = {...latest, finished, failure, ...(cleanupFailure ? {cleanupFailure} : {})}}
    const encoded = JSON.stringify(latest)
    if (encoded !== previous) {await ownerWrite(join(directory, 'journal.json'), latest); previous = encoded}
  })
  const http = createServer({requestTimeout: 35000, headersTimeout: 5000, maxHeaderSize: 4096}, (request, response) => {
    void (async () => {
      const expected = Buffer.from('Bearer ' + identity.token), provided = Buffer.from(request.headers.authorization ?? '')
      if (request.method !== 'POST' || request.url !== '/' || request.headers.origin !== undefined
        || expected.length !== provided.length || !timingSafeEqual(expected, provided)) {response.writeHead(403); response.end(); return}
      response.setHeader('x-berry-owner', identity.token)
      response.setHeader('content-type', 'application/json')
      if (active >= 16) throw new Refusal('Owner request capacity reached')
      active++
      try {
        const chunks: Buffer[] = []; let size = 0
        for await (const chunk of request) {size += chunk.length; if (size > 2 * 1024 * 1024) throw new Refusal('Owner input exceeds its bound'); chunks.push(chunk)}
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        const signal = AbortSignal.timeout(32000)
        let value: unknown
        // The live owner answers from what it observes; its journal is the
        // record for when it is gone and may briefly be behind.
        if (input.action === 'status') {
          // Live observation does not rewrite or transfer the entire output
          // journal. A terminal receipt still joins its full durable snapshot.
          if (finished) {await persist(); value = latest}
          else value = await snapshot(false)
        }
        else {
          if (!subject) throw new Refusal('Subject has not started')
          if (input.action === 'read') value = given(await subject.read(input.after))
          else if (input.action === 'observe') value = given(await subject.observe(input.after, Math.max(0, Math.min(30000, input.milliseconds)), signal))
          else if (input.action === 'write') {await subject.write(input.chars, input.end, signal); value = {written: true}}
          else if (input.action === 'discard') {await subject.discard(input.after); await persist(); value = {acknowledged: true}}
          else if (input.action === 'resize' && 'resize' in subject) {await subject.resize(input.cols, input.rows); value = {resized: true}}
          else if (input.action === 'stop') {await subject.stop(); await subject.done; await persist(); value = {stopped: true}}
          else throw new Refusal('Unsupported owner operation')
        }
        response.end(JSON.stringify({value}))
      } finally {active--}
    })().catch(error => {
      response.writeHead(error instanceof Refusal ? 409 : 503)
      response.end(JSON.stringify({error: error instanceof Error ? error.message : 'Owner operation failed', refusal: error instanceof Refusal}))
    })
  })
  http.maxConnections = 24
  http.maxRequestsPerSocket = 100
  let interval: ReturnType<typeof setInterval> | undefined
  try {
    await new Promise<void>((resolve, reject) => {http.once('error', reject); http.listen(0, '127.0.0.1', resolve)})
    identity.port = (http.address() as {port: number}).port
    await ownerWrite(join(directory, 'owner.json'), identity)
    await persist()
    const c = message.configuration
    const sandbox = c.sandbox ? new DockerSandboxResource(c.sandbox.component, c.sandbox.configuration,
      {workspace: c.sandbox.workspace, environment: c.sandbox.environment, endpoint: c.sandbox.endpoint,
        ...(c.sandbox.configuration.workspaceMB === undefined ? {} : {workspaceMB: c.sandbox.configuration.workspaceMB})}) : undefined
    await sandbox?.open()
    const computer = new LocalComputerResource(c.component, c.environment, new SystemClock(), undefined, sandbox)
    if (LocalComputerResource.bindingVersion(c.component, c.environment, c.secretNamespace, sandbox?.version, c.directory, c.workspace) !== identity.version) throw new Error('Process owner implementation differs from its admitted binding')
    subject = await computer.start({...message.launch, timeout: identity.context.deadline === null ? null : Math.max(0, identity.context.deadline - Date.now())}, message.added, undefined, undefined, message.redactions)
    await subject.ready
    identified = await subjectIdentity(subject, sandbox !== undefined)
    await persist()
    if (await readFile(join(directory, 'starting/token'), 'utf8').catch(() => undefined) === identity.token)
      await rm(join(directory, 'starting'), {recursive: true, force: true})
    if (process.connected) process.send?.({ready: true}, () => {})
    let pending = false
    interval = setInterval(() => {
      if (pending) return
      pending = true
      // A journal that stays unwritable past the write's own bound ends the
      // subject, and the final journal says why when it can be written.
      void persist().catch(error => {
        failure ??= 'Process journal could not be written: ' + ((error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.message : 'unknown failure'))
        void subject?.stop().catch(() => {})
      }).finally(() => {pending = false})
    }, 250)
    await subject.done
  } catch (error) {
    failure = error instanceof Error ? error.message : 'Process owner failed'
    if (error instanceof SandboxUncertain) cleanupFailure = error.message
    if (subject) {try {await subject.stop(); await subject.done} catch (error) {cleanupFailure = error instanceof Error ? error.message : 'Process cleanup is unconfirmed'}}
    if (process.connected) process.send?.({ready: false}, () => {})
  } finally {
    clearInterval(interval)
    if (!cleanupFailure && message.cleanup) {
      try {await rm(message.cleanup, {recursive: true, force: true, maxRetries: 3, retryDelay: 100})}
      catch {cleanupFailure = 'Captured program cleanup failed'}
    }
    cleanupFailure ??= subject?.cleanupFailure?.message
    finished = true
    await persist().catch(() => {})
    // A final journal remains after this short receipt window. No daemon is
    // kept alive merely to serve completed output.
    setTimeout(() => {http.close(); http.closeAllConnections()}, 2000)
  }
})
