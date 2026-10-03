import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto'
import {lstat, mkdir, mkdtemp, open, readFile, rename, rm} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {isObject} from '../../utils/object.ts'
import {address} from '../../machine/memory/value.ts'
import type {Tool} from '../../machine/control/tool.ts'
import type {Schema} from '../../machine/control/tool-definition.ts'

export type Environment = readonly Readonly<{name: string; value?: string; secret?: string}>[]
type Entry = Readonly<{value: string; uses: readonly string[]; hint: string}>
type Entries = Record<string, Entry>
export const environmentSchema: Schema = {type: 'array', maxItems: 128, description: 'Additional process environment entries. Each has name and exactly one of value or secret. Use secret:"NAME" for a stored credential authorized for process use. Only its reference is recorded. A credential-bearing process can use or disclose it; authorize only trusted programs.',
  items: {type: 'object', properties: {name: {type: 'string'}, value: {type: 'string'}, secret: {type: 'string'}}, required: ['name'], additionalProperties: false}}

export function validateEnvironment(entries: Environment): void {
  const names = new Set<string>()
  if (!Array.isArray(entries) || entries.length > 128) throw new Error('Environment requires at most 128 named entries')
  for (const entry of entries) {
    if (!isObject(entry) || Object.keys(entry).some(key => !['name', 'value', 'secret'].includes(key))
      || typeof entry.name !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(entry.name) || names.has(entry.name)
      || (entry.value === undefined) === (entry.secret === undefined)
      || entry.value !== undefined && (typeof entry.value !== 'string' || entry.value.includes('\0'))
      || entry.secret !== undefined && typeof entry.secret !== 'string') throw new Error('Each environment name must be unique and have exactly one string value or secret reference')
    names.add(entry.name)
  }
}

// This custody boundary is outside History and workspace. One authenticated
// encrypted file owns values and their exact destination grants; no cache can
// keep a revoked or rotated value alive for a later launch.
export class SecretVault {
  readonly directory: string
  readonly version: string
  constructor(directory: string) {
    this.directory = resolve(directory)
    this.version = address({implementation: 'sealed-secrets-v1', directory: this.directory})
  }

  async list() {
    return Object.entries(await this.#read()).sort(([a], [b]) => a.localeCompare(b))
      .map(([name, {uses, hint}]) => ({name, uses, hint}))
  }

  async use(name: string, destination: string): Promise<string> {
    this.#name(name)
    const entry = (await this.#read())[name]
    if (!entry || !entry.uses.includes(destination)) throw new Error(`Secret ${name} is unavailable for destination ${destination}`)
    return entry.value
  }

  async set(name: string, value: string, uses: readonly string[], hint = ''): Promise<void> {
    this.#name(name)
    const entry = {value, uses, hint}
    this.#entry(entry)
    await this.#write(entries => { entries[name] = entry })
  }
  async remove(name: string): Promise<void> {
    this.#name(name)
    await this.#write(entries => { delete entries[name] })
  }

  get tool(): Tool {
    return {definition: {name: 'list_secrets', description: 'List stored credential names, hints and exact permitted destinations. Values are never returned. Use {secret:"NAME"} only in a supported environment or MCP header field. A name grants no destination access; the owner configures those grants outside agent history.',
      input: {type: 'object', properties: {}, additionalProperties: false}, output: {type: 'array', items: {type: 'object',
        properties: {name: {type: 'string'}, uses: {type: 'array', items: {type: 'string'}}, hint: {type: 'string'}}, required: ['name', 'uses', 'hint'], additionalProperties: false}}},
    execute: async (_, call) => {call.signal.throwIfAborted(); return {isError: false, content: await this.list()}}}
  }

  async environment(base: Readonly<Record<string, string>>, added: Environment = [], destination = 'process') {
    validateEnvironment(added)
    const environment = {...base}, secrets: string[] = []
    for (const {name, value: literal, secret} of added) {
      const value = secret === undefined ? literal! : await this.use(secret, destination)
      if (value.includes('\0')) throw new Error('Environment values must not contain NUL')
      environment[name] = value
      if (secret !== undefined) secrets.push(value)
    }
    return {environment, guard: new SecretGuard(secrets)}
  }

  #name(name: string): void {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(name)) throw new Error('Invalid secret name')
  }
  #entry(value: unknown): asserts value is Entry {
    if (!isObject(value) || Object.keys(value).some(key => !['value', 'uses', 'hint'].includes(key))
      || typeof value.value !== 'string' || !value.value.length || value.value.length > 16384
      || !Array.isArray(value.uses) || !value.uses.length || value.uses.length > 32
      || value.uses.some(use => typeof use !== 'string' || !use.length || use.length > 512)
      || new Set(value.uses).size !== value.uses.length || typeof value.hint !== 'string' || value.hint.length > 1024)
      throw new Error('A secret requires a nonempty value (at most 16384 characters), one to 32 exact destination grants, and a hint of at most 1024 characters')
  }
  async #regular(path: string): Promise<void> {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.isSymbolicLink() || process.platform !== 'win32' && (stat.mode & 0o077))
      throw new Error('Secret custody files must be regular private files (0600 on POSIX)')
    if (stat.size > 1024 * 1024) throw new Error('Secret custody file exceeds 1 MiB')
  }
  async #key(): Promise<Buffer> {
    const path = join(this.directory, 'key')
    await this.#regular(path)
    const key = await readFile(path)
    if (key.length !== 32) throw new Error('Invalid secret custody key')
    return key
  }
  async #read(): Promise<Entries> {
    const path = join(this.directory, 'vault')
    try { await this.#regular(path) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Object.create(null); throw error }
    try {
      const key = await this.#key(), sealed = await readFile(path)
      if (sealed.length < 29 || sealed[0] !== 1) throw new Error('Invalid envelope')
      const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(1, 13))
      decipher.setAAD(Buffer.from('berry-secrets-v1'))
      decipher.setAuthTag(sealed.subarray(13, 29))
      const data: unknown = JSON.parse(Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString('utf8'))
      if (!isObject(data) || Object.keys(data).length > 128) throw new Error('Invalid entries')
      for (const [name, entry] of Object.entries(data)) {this.#name(name); this.#entry(entry)}
      return Object.assign(Object.create(null), data) as Entries
    } catch { throw new Error('Secret custody could not be authenticated; restore its original key and vault together') }
  }
  async #write(change: (entries: Entries) => void): Promise<void> {
    await mkdir(this.directory, {recursive: true, mode: 0o700})
    const root = await lstat(this.directory)
    if (!root.isDirectory() || root.isSymbolicLink() || process.platform !== 'win32' && (root.mode & 0o077)) throw new Error('Secret custody requires a private regular directory')
    const lock = join(this.directory, 'writing')
    await mkdir(lock, {mode: 0o700})
    let staging: string | undefined
    try {
      const entries = await this.#read()
      change(entries)
      if (Object.keys(entries).length > 128) throw new Error('Secret count exceeds 128')
      let key: Buffer
      try {key = await this.#key()} catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        key = randomBytes(32)
        const file = await open(join(this.directory, 'key'), 'wx', 0o600)
        try {await file.writeFile(key); await file.sync()} finally {await file.close()}
      }
      const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from('berry-secrets-v1'))
      const payload = Buffer.concat([cipher.update(JSON.stringify(entries)), cipher.final()])
      const sealed = Buffer.concat([Buffer.from([1]), nonce, cipher.getAuthTag(), payload])
      if (sealed.length > 1024 * 1024) throw new Error('Secret custody file exceeds 1 MiB')
      staging = await mkdtemp(join(this.directory, '.write-'))
      const file = await open(join(staging, 'vault'), 'wx', 0o600)
      try {await file.writeFile(sealed); await file.sync()} finally {await file.close()}
      await rename(join(staging, 'vault'), join(this.directory, 'vault'))
    } finally {if (staging) await rm(staging, {recursive: true, force: true}); await rm(lock, {recursive: true})}
  }
}

// Exact-value filtering occurs at the host IO boundary, before Tool/port
// recording. It spans chunks. It is not a defense against a program deliberately
// encoding or exfiltrating an authorized credential.
export class SecretGuard {
  readonly #values: readonly string[]
  constructor(values: readonly string[]) {this.#values = [...new Set(values)].filter(Boolean).sort((a, b) => b.length - a.length)}
  stream() {
    if (!this.#values.length) return {write: (text: string) => text, end: () => ''}
    let pending = ''
    const values = this.#values
    const flush = (final: boolean) => {
      let offset = 0, output = ''
      while (offset < pending.length) {
        // Hold only a possible credential prefix. Holding a fixed longest-value
        // window can deadlock a short JSONL protocol response awaiting input.
        const remaining = pending.slice(offset)
        if (!final && values.some(value => value.length > remaining.length && value.startsWith(remaining))) break
        const secret = values.find(value => pending.startsWith(value, offset))
        if (secret) {output += '[secret withheld]'; offset += secret.length}
        else output += pending[offset++]
      }
      pending = pending.slice(offset)
      return output
    }
    return {write(text: string) {pending += text; return flush(false)}, end() {return flush(true)}}
  }
  text(text: string): string {const stream = this.stream(); return stream.write(text) + stream.end()}
}
