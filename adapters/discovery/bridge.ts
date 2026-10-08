import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process'
import {StringDecoder} from 'node:string_decoder'
import {immutable, type Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'

export type HostLaunch = Readonly<{command: string; args: readonly string[]; environment: Readonly<Record<string, string>>}>

// One private connection to a shipped observation/process helper. It has no
// durable state. Losing it rejects original requests and never replays them.
export class HostBridge {
  readonly #child: ChildProcessWithoutNullStreams
  readonly #pending = new Map<number, {resolve(value: Json): void; reject(error: Error): void}>()
  readonly #exit: Promise<void>
  #sequence = 0
  #failure: Error | undefined
  #closing: Promise<void> | undefined
  constructor(launch: HostLaunch) {
    this.#child = spawn(launch.command, [...launch.args], {env: launch.environment, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe']})
    this.#child.stdin.on('error', () => this.#fail(new Error('Host connection input was lost')))
    this.#child.once('error', () => this.#fail(new Error('Host helper could not start')))
    this.#exit = new Promise(resolve => this.#child.once('close', () => {this.#fail(new Error('Host connection closed')); resolve()}))
    // Diagnostics may contain native output. Consume them with a finite bound;
    // do not turn arbitrary stderr into public discovery/configuration data.
    let stderr = 0
    this.#child.stderr.on('data', (data: Buffer) => {stderr += data.length; if (stderr > 65536) this.#fail(new Error('Host helper diagnostic allowance exceeded'))})
    const decoder = new StringDecoder('utf8')
    let buffer = ''
    this.#child.stdout.on('data', (data: Buffer) => {
      if (this.#failure) return
      buffer += decoder.write(data)
      if (Buffer.byteLength(buffer) > 4 * 1048576) {this.#fail(new Error('Host helper frame allowance exceeded')); return}
      for (;;) {
        const end = buffer.indexOf('\n')
        if (end < 0) break
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
        try {
          const value: unknown = JSON.parse(line)
          if (!isObject(value) || !Number.isSafeInteger(value.id)) throw new Error('Invalid helper response')
          const pending = this.#pending.get(Number(value.id))
          if (!pending) continue // A late original response cannot revive a timed-out request.
          this.#pending.delete(Number(value.id))
          if (typeof value.error === 'string') pending.reject(new Error(value.error))
          else if ('value' in value) pending.resolve(immutable(value.value as Json))
          else throw new Error('Missing helper result')
        } catch {this.#fail(new Error('Host helper protocol failed')); return}
      }
    })
  }
  #fail(error: Error): void {
    if (this.#failure) return
    this.#failure = error
    for (const pending of this.#pending.values()) pending.reject(error)
    this.#pending.clear()
    this.#child.stdin.end()
  }
  async request<T>(value: Json, signal: AbortSignal, milliseconds = 10000): Promise<T> {
    signal.throwIfAborted()
    if (this.#failure) throw this.#failure
    if (this.#pending.size >= 32) throw new Error('Host connection request capacity reached')
    const id = ++this.#sequence, frame = JSON.stringify({id, value}) + '\n'
    if (Buffer.byteLength(frame) > 2 * 1048576) throw new Error('Host request exceeds its frame allowance')
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(milliseconds)])
    let abort!: () => void
    const result = new Promise<Json>((resolve, reject) => {
      abort = () => {this.#pending.delete(id); reject(new Error('Host request completion is unconfirmed; it was not repeated'))}
      timeout.addEventListener('abort', abort, {once: true})
      this.#pending.set(id, {resolve, reject})
      this.#child.stdin.write(frame, error => {if (error) this.#fail(new Error('Host request delivery is unconfirmed'))})
    })
    try {return await result as T} finally {timeout.removeEventListener('abort', abort)}
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      this.#fail(new Error('Host connection released'))
      let timer: ReturnType<typeof setTimeout> | undefined
      try {await Promise.race([this.#exit, new Promise<void>(resolve => {timer = setTimeout(resolve, 3000)})])}
      finally {clearTimeout(timer)}
      if (this.#child.exitCode === null) {
        this.#child.kill()
        try {await Promise.race([this.#exit, new Promise<never>((_, reject) => {timer = setTimeout(() => reject(new Error('Host helper termination is unconfirmed')), 3000)})])}
        finally {clearTimeout(timer)}
      }
      // This closes the connection only. The native ProcessOwners journal owns
      // termination facts; killing a WSL launcher is never evidence of cleanup.
    })()
  }
}
