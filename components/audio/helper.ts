import {spawn, spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {address, immutable, type Json} from '../../machine/memory/value.ts'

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
    this.#program = immutable(program); this.#environment = immutable(environment)
  }
  get scope(): string {if (!this.#scope) throw new Error('Audio helper is not open'); return this.#scope}
  get revision(): string {if (!this.#revision) throw new Error('Audio helper is not open'); return this.#revision}
  get description(): string {return this.#program.description}
  get sharing() {return this.#program.sharing}
  open(): void {
    if (this.#lifetime.signal.aborted) throw new Error('Audio helper is closed')
    if (this.#scope) throw new Error('Audio helper is already open')
    if (process.platform !== this.#program.platform) throw new Error(this.#program.description + ' is unavailable on this host platform')
    this.#hashes = this.#digests()
    this.#revision = address({program: this.#program, hashes: this.#hashes})
    const probe = spawnSync(this.#program.command, [...this.#program.args, 'scope'],
      {encoding: 'utf8', timeout: 5000, maxBuffer: 4096, windowsHide: true, env: this.#environment})
    if (probe.error || probe.status !== 0 || !/^[a-f0-9]{64}$/.test(probe.stdout.trim())) throw new Error('Native audio environment identity is unavailable')
    this.#scope = probe.stdout.trim()
  }
  verify(): void {
    if (this.#lifetime.signal.aborted) throw new Error('Audio helper is closed')
    if (!this.#scope || this.#digests().some((hash, index) => hash !== this.#hashes[index]))
      throw new Error('Selected audio helper is unavailable or changed; no invocation was dispatched')
  }
  #digests(): readonly string[] {return this.#program.files.map(path => createHash('sha256').update(readFileSync(path)).digest('hex'))}
  async close(): Promise<void> {this.#lifetime.abort(); await Promise.allSettled(this.#active)}
  invoke(request: Json, signal: AbortSignal, timeout: number): Promise<unknown> {
    signal.throwIfAborted(); this.verify()
    const lifetime = AbortSignal.any([signal, this.#lifetime.signal, AbortSignal.timeout(timeout)])
    const pending = new Promise<unknown>((resolve, reject) => {
      const child = spawn(this.#program.command, [...this.#program.args], {windowsHide: true, env: this.#environment, stdio: ['pipe', 'pipe', 'pipe']})
      const chunks: Buffer[] = []
      let bytes = 0, diagnosticBytes = 0, fault: Error | undefined, forced = false, kill: ReturnType<typeof setTimeout> | undefined
      const stop = () => {
        if (kill) return
        child.stdin.end('stop\n')
        kill = setTimeout(() => {forced = true; child.kill('SIGKILL')}, 1500)
      }
      const fail = (message: string) => {fault ??= new Error(message); stop()}
      lifetime.addEventListener('abort', stop, {once: true})
      child.on('error', () => {fault ??= new Error('Audio helper could not be observed; capture outcome is uncertain')})
      child.stdin.on('error', () => { /* Exit and the final reply determine the observed outcome. */ })
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > 2 * 1024 * 1024) fail('Audio helper exceeded its bounded output allowance; capture outcome is uncertain')
        else chunks.push(chunk)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        diagnosticBytes += chunk.length
        if (diagnosticBytes > 8192) fail('Audio helper exceeded its diagnostic allowance; capture outcome is uncertain')
      })
      child.on('close', code => {
        if (kill) clearTimeout(kill)
        lifetime.removeEventListener('abort', stop)
        if (fault || forced || code !== 0) {reject(fault ?? new Error('Audio helper ended without a confirmed result; capture outcome is uncertain')); return}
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
