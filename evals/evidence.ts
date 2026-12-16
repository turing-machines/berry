import {createHash, randomUUID} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {mkdir, open, readFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {StringDecoder} from 'node:string_decoder'
import {errorText} from '../utils/error.ts'
import {replaceFile} from '../adapters/files/replace.ts'

export const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

export async function writeJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  const file = await open(temporary, 'wx', 0o600)
  try {
    try { await file.writeFile(JSON.stringify(value, null, 2) + '\n'); await file.sync() }
    finally { await file.close() }
    await replaceFile(temporary, path)
  } finally { await rm(temporary, {force: true}) }
}

export class Redactor {
  readonly #secrets: string[]
  constructor(secrets: readonly string[] = []) { this.#secrets = secrets.filter(Boolean).toSorted((a, b) => b.length - a.length) }
  remember(secret: string) {
    if (!secret || this.#secrets.includes(secret)) return
    this.#secrets.push(secret)
    this.#secrets.sort((a, b) => b.length - a.length)
  }
  #known(value: string): string {
    for (const secret of this.#secrets) value = value.replaceAll(secret, '[REDACTED]')
    return value
  }
  // An authentication scheme starts a token. Matching inside a compound word
  // redacted ordinary document text such as "standard-bearer specifies".
  text(value: string): string { return this.#known(value).replace(/(?<![\w-])(Bearer\s+)[^\s"',}]+/gi, '$1[REDACTED]') }
  value(value: unknown, publicSchemas: readonly unknown[] = []): unknown {
    const schemas = new Set(publicSchemas)
    const visit = (value: unknown, schema = false): unknown => {
      schema ||= schemas.has(value)
      // Only the collecting owner identifies published Tool schema objects. Do
      // not infer them from user-controlled keys such as "properties" or "type".
      // Their field names and documentation are public; known secrets are not.
      if (typeof value === 'string') return schema ? this.#known(value) : this.text(value)
      if (Array.isArray(value)) return value.map(item => visit(item, schema))
      // Boolean flags carry no credential bytes. Vendor metadata such as a
      // PDF widget's password:false must remain an observed fact, not a
      // redaction gap. Strings, numbers and containers still obey key-based
      // redaction; a public-looking object never exempts their contents.
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) =>
        [key, !schema && typeof item !== 'boolean' && /^(authorization|api[_-]?key|access[_-]?token|password|secret)$/i.test(key) ? '[REDACTED]' : visit(item, schema)]))
      return value
    }
    return visit(value)
  }
  // An aggregate keeps its causes: "cleanup is unconfirmed" alone names no owner.
  error(error: unknown): string {
    return this.text(errorText(error))
  }
  // Binary evidence such as a History bundle cannot be rewritten without changing
  // what it records. It is searched instead, in its plain and JSON-escaped spelling,
  // across chunk boundaries. Short values are skipped: they match unrelated bytes.
  detector(): ((chunk: Uint8Array) => boolean) | undefined {
    const searchable = this.#secrets.filter(secret => secret.length >= 8)
    if (!searchable.length) return
    const patterns = [...new Set(searchable.flatMap(secret => [secret, JSON.stringify(secret).slice(1, -1)]))].map(secret => Buffer.from(secret))
    const overlap = Math.max(...patterns.map(pattern => pattern.length - 1))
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
export const credentials = (environment: Readonly<Record<string, string | undefined>>): string[] =>
  Object.entries(environment).flatMap(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD/.test(key) && value ? [value] : [])

type Entry = Readonly<{name: string; hash: string; bytes: number; mediaType: string}>
export type EvidenceIndex = Readonly<{sealed: boolean; entries: readonly Entry[]; gaps: readonly string[]}>

// The index names immutable files. It does not reproduce runtime execution state.
export class Evidence {
  readonly directory: string
  readonly #limit: number
  readonly #redactor: Redactor
  #bytes = 0
  #sealed = false
  readonly #entries = new Map<string, Entry>()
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
    await writeJson(join(this.directory, 'index.json'), {sealed: this.#sealed, entries: [...this.#entries.values()], gaps: this.#gaps})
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
        || this.#entries.has(name)) throw new Error('Invalid or duplicate evidence name: ' + name)
      await mkdir(join(this.directory, 'objects'), {recursive: true})
      const temporary = join(this.directory, randomUUID() + '.tmp')
      const file = await open(temporary, 'wx', 0o600), hash = createHash('sha256')
      let bytes = 0, exposed = false
      const detect = this.#redactor.detector()
      try {
        try {
          const chunks = content instanceof Uint8Array ? [content] : content
          for await (const chunk of chunks) {
            bytes += chunk.length
            if (this.#bytes + bytes > this.#limit) throw new Error('Evidence byte allowance exceeded')
            if (detect?.(chunk)) exposed = true
            hash.update(chunk)
            await file.writeFile(chunk)
          }
          await file.sync()
        } catch (error) {
          this.#gaps.push(`${name}: ${this.#redactor.error(error)}`)
          try {await this.#index()}
          catch (retention) {throw new AggregateError([error, retention], 'Evidence collection and gap retention failed')}
          throw error
        } finally { await file.close() }
        const identity = hash.digest('hex')
        await replaceFile(temporary, join(this.directory, 'objects', identity))
        this.#bytes += bytes
        this.#entries.set(name, {name, hash: identity, bytes, mediaType})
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
  seal(): Promise<void> { return this.#serial(async () => { this.#sealed = true; await this.#index() }) }
}

// An absent observation and a damaged retained object have different consequences for grading.
export class MissingEvidence extends Error {}

export class EvidenceReader {
  readonly #directory: string
  readonly #byName = new Map<string, Entry>()
  readonly index: EvidenceIndex
  readonly hash: string
  private constructor(directory: string, index: EvidenceIndex, hash: string) {
    this.#directory = directory
    if (!index || typeof index.sealed !== 'boolean' || !Array.isArray(index.entries) || !Array.isArray(index.gaps)
      || index.gaps.some(gap => typeof gap !== 'string')) throw new Error('Invalid evidence index')
    for (const entry of index.entries) {
      if (!entry || typeof entry.name !== 'string' || typeof entry.hash !== 'string' || !/^[a-f0-9]{64}$/.test(entry.hash)
        || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || typeof entry.mediaType !== 'string' || this.#byName.has(entry.name))
        throw new Error('Invalid evidence index')
      this.#byName.set(entry.name, Object.freeze(entry))
    }
    this.index = Object.freeze({...index, entries: Object.freeze(index.entries), gaps: Object.freeze(index.gaps)})
    this.hash = hash
    Object.freeze(this)
  }
  static async open(directory: string): Promise<EvidenceReader> {
    const bytes = await readFile(join(directory, 'index.json'))
    return new EvidenceReader(directory, JSON.parse(bytes.toString()), digest(bytes))
  }
  entry(name: string): Entry | undefined { return this.#byName.get(name) }
  async *stream(name: string, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    const entry = this.entry(name)
    if (!entry) throw new MissingEvidence('Evidence is unavailable: ' + name)
    const hash = createHash('sha256'); let bytes = 0
    for await (const chunk of createReadStream(join(this.#directory, 'objects', entry.hash), {signal})) {
      bytes += chunk.length
      if (bytes > entry.bytes) break
      hash.update(chunk); yield chunk
    }
    if (bytes !== entry.bytes || hash.digest('hex') !== entry.hash) throw new Error('Evidence integrity failure: ' + name)
  }
  async verify(signal?: AbortSignal): Promise<void> {
    const verified = new Map<string, number>()
    for (const entry of this.index.entries) {
      signal?.throwIfAborted()
      // Names may share an object. Each name still has to declare its actual size.
      const size = verified.get(entry.hash)
      if (size === undefined) {
        for await (const _ of this.stream(entry.name, signal)) { /* Consume and verify the object. */ }
        verified.set(entry.hash, entry.bytes)
      } else if (size !== entry.bytes) throw new Error('Evidence integrity failure: ' + entry.name)
    }
  }
  async text(name: string): Promise<string> {
    const decoder = new StringDecoder('utf8')
    let text = ''
    for await (const chunk of this.stream(name)) text += decoder.write(chunk)
    return text + decoder.end()
  }
  async json<T = unknown>(name: string): Promise<T> { return JSON.parse(await this.text(name)) as T }
}

// Names of retained evidence items that contain one of the given secrets. Reads
// the stored files; it changes nothing.
export async function exposedEvidence(directory: string, redactor: Redactor): Promise<string[]> {
  const index = await readFile(join(directory, 'index.json'), 'utf8').then(text => JSON.parse(text) as EvidenceIndex, () => undefined)
  const names: string[] = []
  const scanned = new Map<string, boolean>()
  for (const entry of index?.entries ?? []) {
    let exposed = scanned.get(entry.hash)
    if (exposed === undefined) {
      const detect = redactor.detector()
      if (!detect) break
      const file = await open(join(directory, 'objects', entry.hash), 'r').catch(() => undefined)
      if (!file) continue
      exposed = false
      try {
        for await (const chunk of file.createReadStream()) {
          if (detect(chunk)) { exposed = true; break }
        }
      } finally { await file.close() }
      scanned.set(entry.hash, exposed)
    }
    if (exposed) names.push(entry.name)
  }
  return names
}
