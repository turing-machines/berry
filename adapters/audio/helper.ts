import {execFile, spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {Content} from '../../runtime/memory/content.ts'
import {capture, type Value} from '../../runtime/memory/value.ts'
import {terminationGrace} from '../process/termination.ts'

export type AudioProgram = Readonly<{command: string; args: readonly string[]; files: readonly string[];
  platform: string; description: string; sharing: 'shared' | 'exclusive' | 'unspecified'}>

// Owns bounded subprocess IO, executable provenance and shutdown for one installed
// native-audio supplier. Device objects own acquisition; the helper owns its pipes.
export class AudioHelper {
  readonly #program: AudioProgram
  readonly #environment: Readonly<Record<string, string>>
  readonly #active = new Set<Promise<unknown>>()
  readonly #lifetime = new AbortController()
  #hashes: readonly string[] = []
  #scope: string | undefined
  #revision: string | undefined
  constructor(program: AudioProgram, environment: Readonly<Record<string, string>>) {
    this.#program = capture(program, Number.MAX_SAFE_INTEGER) as AudioProgram
    this.#environment = capture(environment, Number.MAX_SAFE_INTEGER) as Readonly<Record<string, string>>
  }
  get scope(): string {if (!this.#scope) throw new Error('Audio helper is not open'); return this.#scope}
  get revision(): string {if (!this.#revision) throw new Error('Audio helper is not open'); return this.#revision}
  get description(): string {return this.#program.description}
  get sharing() {return this.#program.sharing}
  // The environment identity is part of every published Tool version. Probe it
  // as an ordinary child process; the host's event loop keeps serving meanwhile.
  async open(): Promise<void> {
    if (this.#lifetime.signal.aborted) throw new Error('Audio helper is closed')
    if (this.#scope) throw new Error('Audio helper is already open')
    if (process.platform !== this.#program.platform) throw new Error(this.#program.description + ' is unavailable on this host platform')
    const hashes = this.#digests()
    const probe = await promisify(execFile)(this.#program.command, [...this.#program.args, 'scope'], {encoding: 'utf8', timeout: 5000,
      maxBuffer: 4096, windowsHide: true, env: this.#environment, signal: this.#lifetime.signal}).catch((cause: unknown) => {
      this.#lifetime.signal.throwIfAborted()
      throw new Error('Native audio environment identity is unavailable', {cause})
    })
    this.#lifetime.signal.throwIfAborted()
    if (!/^[a-f0-9]{64}$/.test(probe.stdout.trim())) throw new Error('Native audio environment identity is unavailable')
    this.#hashes = hashes
    this.#revision = new Content({program: this.#program, hashes}, Number.MAX_SAFE_INTEGER).ref
    this.#scope = probe.stdout.trim()
  }
  verify(): void {
    if (this.#lifetime.signal.aborted) throw new Error('Audio helper is closed')
    if (!this.#scope || this.#digests().some((hash, index) => hash !== this.#hashes[index]))
      throw new Error('Selected audio helper is unavailable or changed; no invocation was dispatched')
  }
  #digests(): readonly string[] {return this.#program.files.map(path => createHash('sha256').update(readFileSync(path)).digest('hex'))}
  async close(): Promise<void> {this.#lifetime.abort(); await Promise.allSettled(this.#active)}
  invoke(request: Value, signal: AbortSignal, timeout: number): Promise<unknown> {
    return this.#run(request, signal, timeout)
  }
  async stream(request: Value, signal: AbortSignal, timeout: number, accept: (message: unknown) => Promise<void>): Promise<void> {
    await this.#run(request, signal, timeout, accept)
  }
  #run(request: Value, signal: AbortSignal, timeout: number, accept?: (message: unknown) => Promise<void>): Promise<unknown> {
    signal.throwIfAborted(); this.verify()
    const lifetime = AbortSignal.any([signal, this.#lifetime.signal, AbortSignal.timeout(timeout)])
    const pending = new Promise<unknown>((resolve, reject) => {
      const child = spawn(this.#program.command, [...this.#program.args], {windowsHide: true, env: this.#environment, stdio: ['pipe', 'pipe', 'pipe']})
      const chunks: Buffer[] = []
      let text = '', queued = 0, closed = false, messages: Promise<void> = Promise.resolve()
      const decoder = new TextDecoder('utf-8', {fatal: true})
      let bytes = 0, diagnosticBytes = 0, fault: Error | undefined, forced = false, kill: ReturnType<typeof setTimeout> | undefined
      const stop = () => {
        if (kill || closed) return
        child.stdin.end('stop\n')
        kill = setTimeout(() => {forced = true; child.kill('SIGKILL')}, terminationGrace)
      }
      const fail = (message: string) => {fault ??= new Error(message); stop()}
      lifetime.addEventListener('abort', stop, {once: true})
      child.on('error', () => {fault ??= new Error('Audio helper could not be observed; capture outcome is uncertain')})
      child.stdin.on('error', () => { /* Exit and the final reply determine the observed outcome. */ })
      child.stdout.on('data', (chunk: Buffer) => {
        if (accept) {
          if (fault) return
          // Native output is UTF-8 JSONL. One admission plus two pending messages
          // is a hard bound, independent of the pipe's high-water mark.
          try {text += decoder.decode(chunk, {stream: true})} catch {fail('Recording frame is not valid UTF-8'); return}
          if (Buffer.byteLength(text) > 2 * 1024 * 1024) {fail('Recording frame exceeds its byte bound; unadmitted tail is uncertain'); return}
          let end: number
          while ((end = text.indexOf('\n')) >= 0) {
            const line = text.slice(0, end); text = text.slice(end + 1)
            if (++queued > 3) {fail('Recording admission queue is full; original use is stopping'); return}
            messages = messages.then(async () => {
              if (fault) return
              let timer: ReturnType<typeof setTimeout> | undefined
              try {
                await Promise.race([accept(JSON.parse(line)), new Promise<never>((_, reject) => {
                  timer = setTimeout(() => reject(new Error('Recording admission deadline exceeded; an in-flight admission may still be retained')), 2000)
                })])
              } catch (error) {fail(error instanceof Error ? error.message : 'Recording admission failed')}
              finally {if (timer) clearTimeout(timer); queued--}
            })
          }
          return
        }
        bytes += chunk.length
        if (bytes > 2 * 1024 * 1024) fail('Audio helper exceeded its bounded output allowance; capture outcome is uncertain')
        else chunks.push(chunk)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        diagnosticBytes += chunk.length
        if (diagnosticBytes > 8192) fail('Audio helper exceeded its diagnostic allowance; capture outcome is uncertain')
      })
      child.on('close', async code => {
        closed = true
        if (kill) clearTimeout(kill)
        lifetime.removeEventListener('abort', stop)
        await messages
        if (accept) {try {text += decoder.decode()} catch {fault ??= new Error('Recording ended with incomplete UTF-8') }}
        if (accept && text.length) fault ??= new Error('Recording ended with an incomplete frame; tail is uncertain')
        if (fault || forced || code !== 0) {reject(fault ?? new Error('Audio helper ended without a confirmed result; capture outcome is uncertain')); return}
        if (accept) {resolve(undefined); return}
        try {resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))} catch {reject(new Error('Audio helper result was not retained completely; capture outcome is uncertain'))}
      })
      child.stdin.write(JSON.stringify(request) + '\n')
      if (lifetime.aborted) stop()
    })
    this.#active.add(pending)
    void pending.finally(() => this.#active.delete(pending)).catch(() => {})
    return pending
  }
}
