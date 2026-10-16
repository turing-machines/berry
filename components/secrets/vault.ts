import {createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual} from 'node:crypto'
import {lstat, mkdir, mkdtemp, open, readFile, rename, rm} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {isObject} from '../../utils/object.ts'
import {address} from '../../machine/memory/value.ts'
import {SecretStore, type SecretStoreSnapshot, type SecretKeyProtection, type SecretWrite, type SecretValue, type SecretRead} from '../../machine/secrets.ts'

type Entry = SecretValue
type Entries = Record<string, Entry>
type Custody = Readonly<{entries: Entries; revision: string; key?: Buffer}>

// This custody boundary is outside History and workspace. One authenticated
// encrypted file owns values and their exact destination grants; no cache can
// keep a revoked or rotated value alive for a later launch. Within a launch the
// file is authenticated once per file version: every write replaces the file,
// so an unchanged file identity is the same authenticated custody.
export class SecretVault extends SecretStore {
  readonly directory: string
  readonly #protection: SecretKeyProtection | undefined
  #opening: Promise<void> | undefined
  #authenticated: {file: string; custody: Custody} | undefined
  #closed = false
  constructor(component: string, directory: string, protection?: SecretKeyProtection) {
    // Preserve retained reference namespaces. A resolved directory identifies
    // configured access, not the particular vault/key currently stored there.
    super(component, 'store', address({implementation: 'sealed-secrets-v1', directory: resolve(directory)}))
    this.#protection = protection
    this.directory = resolve(directory)
  }

  // Already admitted atomic operations can finish; custody is never removed.
  close(): void {this.#closed = true}
  async open(): Promise<void> {
    if (this.#closed) throw new Error('Secret store is closed')
    await (this.#opening ??= (async () => {
      if (!this.#protection) return
      try {await this.#regular(join(this.directory, 'key'))} catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error}
      const current = await this.#read()
      await this.#write(current.revision, () => {})
    })())
  }
  async inspect(): Promise<SecretStoreSnapshot> {
    await this.open()
    const {entries, revision} = await this.#read()
    return {revision, entries: Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))
      .map(([name, {uses, hint, origin}]) => ({name, uses, hint, ...(origin ? {origin} : {})}))}
  }

  async read(name: string): Promise<SecretRead | null> {
    await this.open()
    this.#name(name)
    const snapshot = await this.#read(), entry = snapshot.entries[name]
    if (!entry || !snapshot.key) return null
    // Keyed identity cannot be used to test guesses of a low-entropy secret.
    // Renaming a public reference and unrelated vault writes leave it stable.
    const version = createHmac('sha256', snapshot.key).update(JSON.stringify([name, entry.value])).digest('hex')
    return {...entry, version}
  }

  async write(revision: string, change: SecretWrite): Promise<SecretStoreSnapshot> {
    await this.open()
    this.#name(change.name)
    if (change.action !== 'remove') this.#entry(change.entry)
    await this.#write(revision, entries => {
      if (change.action === 'create' && entries[change.name]) throw new Error('Secret already exists; inspect it before replacing it')
      if (change.action !== 'create' && !entries[change.name]) throw new Error('Secret no longer exists; refresh before editing')
      if (change.action === 'remove') delete entries[change.name]
      else entries[change.name] = structuredClone(change.entry)
    })
    return this.inspect()
  }

  #name(name: string): void {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(name)) throw new Error('Invalid secret name')
  }
  #entry(value: unknown): asserts value is Entry {
    if (!isObject(value) || Object.keys(value).some(key => !['value', 'uses', 'hint', 'origin'].includes(key))
      || value.origin !== undefined && (typeof value.origin !== 'string' || value.origin.length > 256)
      || typeof value.value !== 'string' || !value.value.length || value.value.length > 16384
      || !Array.isArray(value.uses) || !value.uses.length || value.uses.length > 32
      || value.uses.some(use => typeof use !== 'string' || !use.length || use.length > 512)
      || new Set(value.uses).size !== value.uses.length || typeof value.hint !== 'string' || value.hint.length > 1024)
      throw new Error('A secret requires a nonempty value (at most 16384 characters), one to 32 exact destination grants, and a hint of at most 1024 characters')
  }
  async #regular(path: string): Promise<string> {
    const stat = await lstat(path, {bigint: true})
    if (!stat.isFile() || stat.isSymbolicLink() || process.platform !== 'win32' && (stat.mode & 0o077n))
      throw new Error('Secret custody files must be regular private files (0600 on POSIX)')
    if (stat.size > 1024n * 1024n) throw new Error('Secret custody file exceeds 1 MiB')
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`
  }
  async #regularDirectory(): Promise<void> {
    const root = await lstat(this.directory)
    if (!root.isDirectory() || root.isSymbolicLink() || process.platform !== 'win32' && (root.mode & 0o077)) throw new Error('Secret custody requires a private regular directory')
  }
  async #key(): Promise<Buffer> {
    const protectedPath = join(this.directory, 'key.sealed')
    try {
      await this.#regular(protectedPath)
      if (!this.#protection) throw new Error('This vault requires its original platform key protection')
      const envelope = JSON.parse(await readFile(protectedPath, 'utf8')) as {provider: string; data: string}
      if (envelope.provider !== this.#protection.id || typeof envelope.data !== 'string') throw new Error('The key protection provider changed')
      const key = Buffer.from(await this.#protection.open(Buffer.from(envelope.data, 'base64')))
      if (key.length !== 32) throw new Error('Invalid protected vault key')
      return key
    } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error}
    const path = join(this.directory, 'key')
    await this.#regular(path)
    const key = await readFile(path)
    if (key.length !== 32) throw new Error('Invalid secret custody key')
    return key
  }
  async #saveKey(key: Buffer, staging: string): Promise<void> {
    if (this.#protection) {
      const sealed = await this.#protection.seal(key)
      const reopened = Buffer.from(await this.#protection.open(sealed))
      if (reopened.length !== key.length || !timingSafeEqual(reopened, key)) throw new Error('Platform key protection verification failed')
      const file = await open(join(staging, 'key.sealed'), 'wx', 0o600)
      try {await file.writeFile(JSON.stringify({provider: this.#protection.id, data: Buffer.from(sealed).toString('base64')})); await file.sync()} finally {await file.close()}
      await rename(join(staging, 'key.sealed'), join(this.directory, 'key.sealed'))
      await rm(join(this.directory, 'key'), {force: true})
    } else {
      const file = await open(join(this.directory, 'key'), 'wx', 0o600)
      try {await file.writeFile(key); await file.sync()} finally {await file.close()}
    }
  }
  async #read(): Promise<Custody> {
    try {await this.#regularDirectory()} catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return {entries: Object.create(null), revision: 'absent'}
    }
    const path = join(this.directory, 'vault')
    let file: string
    try { file = await this.#regular(path) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      for (const name of ['key', 'key.sealed']) {
        try {await this.#regular(join(this.directory, name))} catch (missing) {if ((missing as NodeJS.ErrnoException).code === 'ENOENT') continue; throw missing}
        throw new Error('Vault ciphertext is missing; restore the original custody instead of creating an empty replacement')
      }
      return {entries: Object.create(null), revision: 'absent'} }
    if (this.#authenticated?.file === file) return this.#authenticated.custody
    try {
      const key = await this.#key(), sealed = await readFile(path)
      if (sealed.length < 29 || sealed[0] !== 1) throw new Error('Invalid envelope')
      const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(1, 13))
      decipher.setAAD(Buffer.from('berry-secrets-v1'))
      decipher.setAuthTag(sealed.subarray(13, 29))
      const data: unknown = JSON.parse(Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString('utf8'))
      if (!isObject(data) || Object.keys(data).length > 128) throw new Error('Invalid entries')
      for (const [name, entry] of Object.entries(data)) {this.#name(name); this.#entry(entry); Object.freeze(entry.uses); Object.freeze(entry)}
      const custody = {entries: Object.freeze(Object.assign(Object.create(null), data)) as Entries, revision: createHash('sha256').update(sealed).digest('hex'), key}
      this.#authenticated = {file, custody}
      return custody
    } catch { throw new Error('Secret custody could not be authenticated; restore its original key and vault together') }
  }
  async #write(revision: string, change: (entries: Entries) => void): Promise<void> {
    await mkdir(this.directory, {recursive: true, mode: 0o700})
    await this.#regularDirectory()
    const lock = join(this.directory, 'writing')
    await mkdir(lock, {mode: 0o700})
    let staging: string | undefined
    try {
      const current = await this.#read()
      if (current.revision !== revision) throw new Error('Secret version conflict; refresh before editing')
      const entries: Entries = Object.assign(Object.create(null), current.entries)
      change(entries)
      if (Object.keys(entries).length > 128) throw new Error('Secret count exceeds 128')
      staging = await mkdtemp(join(this.directory, '.write-'))
      let key: Buffer, created = false
      try {key = await this.#key()} catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        key = randomBytes(32); created = true
      }
      if (created || this.#protection) await this.#saveKey(key, staging)
      const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from('berry-secrets-v1'))
      const payload = Buffer.concat([cipher.update(JSON.stringify(entries)), cipher.final()])
      const sealed = Buffer.concat([Buffer.from([1]), nonce, cipher.getAuthTag(), payload])
      if (sealed.length > 1024 * 1024) throw new Error('Secret custody file exceeds 1 MiB')
      const file = await open(join(staging, 'vault'), 'wx', 0o600)
      try {await file.writeFile(sealed); await file.sync()} finally {await file.close()}
      await rename(join(staging, 'vault'), join(this.directory, 'vault'))
    } finally {if (staging) await rm(staging, {recursive: true, force: true}); await rm(lock, {recursive: true})}
  }
}
