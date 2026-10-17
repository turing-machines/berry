import {createHash, randomUUID} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {mkdir, open, readFile, rename, rm, lstat, realpath} from 'node:fs/promises'
import {join} from 'node:path'

export const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

// Windows refuses to replace a file while another process holds it open, even
// for reading: a review page following a running trial, or a scanner, failed a
// desktop journey's evidence write with EPERM. The refusal lasts as long as that
// handle, so the replace waits for it within about 1.3 seconds, as the process
// owner's journal does; any other failure is reported at once.
export async function replace(from: string, to: string, move: (from: string, to: string) => Promise<void> = rename,
  wait: (milliseconds: number) => Promise<void> = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))): Promise<void> {
  for (let delay = 5; ; delay *= 2) {
    try { return await move(from, to) }
    catch (error) {
      if (delay > 640 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await wait(delay)
    }
  }
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  const file = await open(temporary, 'wx', 0o600)
  try { await file.writeFile(JSON.stringify(value, null, 2) + '\n'); await file.sync() }
  finally { await file.close() }
  try { await replace(temporary, path) }
  finally { await rm(temporary, {force: true}) }
}

export class Redactor {
  readonly #secrets: readonly string[]
  constructor(secrets: readonly string[] = []) { this.#secrets = secrets.filter(Boolean).toSorted((a, b) => b.length - a.length) }
  #known(value: string): string {
    for (const secret of this.#secrets) value = value.replaceAll(secret, '[REDACTED]')
    return value
  }
  text(value: string): string { return this.#known(value).replace(/(Bearer\s+)[^\s"',}]+/gi, '$1[REDACTED]') }
  value(value: unknown, publicSchemas: readonly unknown[] = []): unknown {
    const schemas = new Set(publicSchemas)
    const visit = (value: unknown, schema = false): unknown => {
      schema ||= schemas.has(value)
      // Only the collecting owner identifies published Tool schema objects. Do
      // not infer them from user-controlled keys such as "properties" or "type".
      // Their field names and documentation are public; known secrets are not.
      if (typeof value === 'string') return schema ? this.#known(value) : this.text(value)
      if (Array.isArray(value)) return value.map(item => visit(item, schema))
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) =>
        [key, !schema && /^(authorization|api[_-]?key|access[_-]?token|password|secret)$/i.test(key) ? '[REDACTED]' : visit(item, schema)]))
      return value
    }
    return visit(value)
  }
  // An aggregate keeps its causes: "cleanup is unconfirmed" alone names no owner.
  error(error: unknown): string {
    const format = (value: unknown, depth: number): string => !(value instanceof Error) ? String(value)
      : `${value.name}: ${value.message}` + (value instanceof AggregateError && depth < 3 && value.errors.length
        ? ` [${value.errors.slice(0, 8).map(item => format(item, depth + 1)).join('; ')}]` : '')
    return this.text(format(error, 0))
  }
  // Binary evidence such as a History bundle cannot be rewritten without changing
  // what it records. It is searched instead, in its plain and JSON-escaped spelling,
  // across chunk boundaries. Short values are skipped: they match unrelated bytes.
  detector(): (chunk: Uint8Array) => boolean {
    const patterns = [...new Set(this.#secrets.filter(secret => secret.length >= 8)
      .flatMap(secret => [secret, JSON.stringify(secret).slice(1, -1)]))].map(secret => Buffer.from(secret))
    const overlap = Math.max(0, ...patterns.map(pattern => pattern.length - 1))
    let tail: Buffer = Buffer.alloc(0)
    return chunk => {
      const window = Buffer.concat([tail, chunk])
      tail = window.subarray(Math.max(0, window.length - overlap))
      return patterns.some(pattern => window.includes(pattern))
    }
  }
}

// Environment entries whose name marks a credential. One predicate for the worker,
// which knows only the credentials it was given, and the supervisor, which holds the host's.
export const credentialName = (key: string) => /KEY|TOKEN|SECRET|PASSWORD/.test(key)
export const credentials = (environment: Readonly<Record<string, string | undefined>>): string[] =>
  Object.entries(environment).flatMap(([key, value]) => credentialName(key) && value ? [value] : [])

type Entry = Readonly<{name: string; hash: string; bytes: number; mediaType: string}>
export type EvidenceIndex = Readonly<{sealed: boolean; entries: readonly Entry[]; gaps: readonly string[]}>

// The index names immutable files. It does not reproduce machine execution state.
export class Evidence {
  readonly directory: string
  readonly #limit: number
  readonly #redactor: Redactor
  #bytes = 0
  #sealed = false
  #entries: Entry[] = []
  #gaps: string[] = []
  #queue: Promise<unknown> = Promise.resolve()
  get remainingBytes(): number { return this.#limit - this.#bytes }
  constructor(directory: string, limit: number, redactor = new Redactor()) {
    this.directory = directory; this.#limit = limit; this.#redactor = redactor
  }
  #serial<T>(action: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(action)
    this.#queue = next.catch(() => {})
    return next
  }
  async #index() {
    await mkdir(this.directory, {recursive: true})
    await writeJson(join(this.directory, 'index.json'), {sealed: this.#sealed, entries: this.#entries, gaps: this.#gaps})
  }
  json(name: string, value: unknown, options: Readonly<{publicSchemas?: readonly unknown[]}> = {}): Promise<void> {
    return this.#formatted(name, JSON.stringify(value), JSON.stringify(this.#redactor.value(value, options.publicSchemas)), 'application/json')
  }
  text(name: string, value: string): Promise<void> {
    return this.#formatted(name, value, this.#redactor.text(value), 'text/plain')
  }
  async #formatted(name: string, original: string, rendered: string, mediaType: string): Promise<void> {
    // Redaction must not make two different business values appear equal to a
    // grader. A changed evidence item explicitly prevents a complete pass.
    if (original !== rendered) await this.gap(name + ': evidence was redacted')
    await this.save(name, Buffer.from(rendered), mediaType)
  }
  save(name: string, content: Uint8Array | AsyncIterable<Uint8Array>, mediaType: string): Promise<void> {
    // Byte-array submission transfers a snapshot into this queue. Streaming
    // producers retain each yielded chunk until the consumer advances them.
    if (content instanceof Uint8Array) content = new Uint8Array(content)
    return this.#serial(async () => {
      if (this.#sealed) throw new Error('Evidence is sealed')
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,191}$/.test(name) || name.split('/').includes('..')
        || this.#entries.some(entry => entry.name === name)) throw new Error('Invalid or duplicate evidence name: ' + name)
      await mkdir(join(this.directory, 'objects'), {recursive: true})
      const temporary = join(this.directory, randomUUID() + '.tmp')
      const file = await open(temporary, 'wx', 0o600), hash = createHash('sha256')
      let bytes = 0, exposed = false
      const detect = this.#redactor.detector()
      try {
        const chunks = content instanceof Uint8Array ? [content] : content
        for await (const chunk of chunks) {
          bytes += chunk.length
          if (this.#bytes + bytes > this.#limit) throw new Error('Evidence byte allowance exceeded')
          if (detect(chunk)) exposed = true
          hash.update(chunk)
          await file.writeFile(chunk)
        }
        await file.sync()
      } catch (error) {
        this.#gaps.push(`${name}: ${this.#redactor.error(error)}`)
        await this.#index()
        await file.close()
        await rm(temporary, {force: true})
        throw error
      } finally { await file.close() }
      try {
        const identity = hash.digest('hex')
        await replace(temporary, join(this.directory, 'objects', identity))
        this.#bytes += bytes
        this.#entries.push({name, hash: identity, bytes, mediaType})
        // The subject put a credential of the evaluating host into its record: never a complete pass.
        if (exposed) this.#gaps.push(name + ': secret material of the evaluating host is present in this evidence; it is retained unchanged')
        await this.#index()
      } finally { await rm(temporary, {force: true}) }
    })
  }
  gap(reason: string): Promise<void> {
    return this.#serial(async () => {
      if (this.#sealed) throw new Error('Evidence is sealed')
      this.#gaps.push(this.#redactor.text(reason)); await this.#index()
    })
  }
  // A collected native replica need not retain a second copy of every blob.
  // Only this writer's completed, fsynced saves can acknowledge the transfer;
  // partial/corrupt/oversized collection never authorizes removal.
  retireReplica(directory: string, prefix: string): Promise<void> {
    return this.#serial(async () => {
      const source = await EvidenceReader.open(directory)
      if (!source.index.sealed) return
      if (await realpath(directory) === await realpath(this.directory) || (await lstat(directory)).isSymbolicLink()
        || (await lstat(join(directory, 'objects'))).isSymbolicLink()) throw new Error('Invalid evidence replica directory')
      for (const entry of source.index.entries) {
        if (!this.#entries.some(saved => saved.name === prefix + entry.name && saved.hash === entry.hash
          && saved.bytes === entry.bytes && saved.mediaType === entry.mediaType)) throw new Error('Evidence replica was not completely collected')
      }
      await writeJson(join(directory, 'retired.json'), {destination: this.directory, sourceIndex: source.hash, prefix})
      for (const hash of new Set(source.index.entries.map(entry => entry.hash))) await rm(join(directory, 'objects', hash), {force: true})
    })
  }
  seal(): Promise<void> { return this.#serial(async () => { this.#sealed = true; await this.#index() }) }
}

export class EvidenceReader {
  readonly #directory: string
  readonly index: EvidenceIndex
  readonly hash: string
  private constructor(directory: string, index: EvidenceIndex, hash: string) {
    this.#directory = directory
    this.index = Object.freeze({...index, entries: Object.freeze(index.entries.map(entry => Object.freeze(entry))), gaps: Object.freeze(index.gaps)})
    this.hash = hash
  }
  static async open(directory: string): Promise<EvidenceReader> {
    const bytes = await readFile(join(directory, 'index.json')), index = JSON.parse(bytes.toString()) as EvidenceIndex
    if (!index || typeof index.sealed !== 'boolean' || !Array.isArray(index.entries) || !Array.isArray(index.gaps)
      || index.entries.some(entry => !entry || typeof entry.name !== 'string' || !/^[a-f0-9]{64}$/.test(entry.hash)
        || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || typeof entry.mediaType !== 'string')
      || new Set(index.entries.map(entry => entry.name)).size !== index.entries.length
      || index.gaps.some(gap => typeof gap !== 'string')) throw new Error('Invalid evidence index')
    return new EvidenceReader(directory, index, digest(bytes))
  }
  async *stream(name: string, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    const entry = this.index.entries.find(entry => entry.name === name)
    if (!entry) throw new Error('Evidence is unavailable: ' + name)
    const hash = createHash('sha256'); let bytes = 0
    for await (const chunk of createReadStream(join(this.#directory, 'objects', entry.hash), {signal})) {
      hash.update(chunk); bytes += chunk.length; yield chunk
    }
    if (bytes !== entry.bytes || hash.digest('hex') !== entry.hash) throw new Error('Evidence integrity failure: ' + name)
  }
  async verify(signal?: AbortSignal): Promise<void> { for (const entry of this.index.entries) for await (const _ of this.stream(entry.name, signal)) { /* Verify every retained byte. */ } }
  async bytes(name: string): Promise<Uint8Array> { const chunks = []; for await (const chunk of this.stream(name)) chunks.push(chunk); return Buffer.concat(chunks) }
  async json<T = unknown>(name: string): Promise<T> { return JSON.parse(Buffer.from(await this.bytes(name)).toString()) as T }
}

// Names of retained evidence items that contain one of the given secrets. Reads
// the stored files; it changes nothing.
export async function exposedEvidence(directory: string, redactor: Redactor): Promise<string[]> {
  const index = await readFile(join(directory, 'index.json'), 'utf8').then(text => JSON.parse(text) as EvidenceIndex, () => undefined)
  const names: string[] = []
  for (const entry of index?.entries ?? []) {
    const detect = redactor.detector()
    const file = await open(join(directory, 'objects', entry.hash), 'r').catch(() => undefined)
    if (!file) continue
    try { for await (const chunk of file.createReadStream()) if (detect(chunk as Buffer)) { names.push(entry.name); break } }
    finally { await file.close() }
  }
  return names
}
