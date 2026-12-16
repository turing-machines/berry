import {createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual} from 'node:crypto'
import {secretRevision} from './revision.ts'
import {link, lstat, mkdir, open, readFile, rename, rm} from 'node:fs/promises'
import {closeSync, openSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {runtimeSecretName, validSecretName} from '../../utils/secret-name.ts'
import {isObject} from '../../utils/object.ts'
import {SecretStore, type SecretStoreSnapshot, type SecretKeyProtection, type SecretWrite, type SecretValue, type SecretRead} from './secret-store.ts'
import {databaseLease} from '../storage/sqlite-lease.ts'
import {syncDirectory} from '../files/directory-sync.ts'
import {Logger} from '../../utils/log.ts'

type Entry = SecretValue
type Entries = Record<string, Entry>
type Custody = Readonly<{entries: Entries; revision: string; key?: Buffer}>

// This custody boundary is outside History and workspace. One authenticated
// encrypted file owns values and their exact destination grants; no cache can
// keep a revoked or rotated value alive for a later launch. Authentication is
// cached by both file identities: replacing the key envelope changes access
// even when the ciphertext is unchanged.
export class SecretVault extends SecretStore {
  readonly directory: string
  readonly #protection: SecretKeyProtection | undefined
  readonly #log: Logger
  #opening: Promise<void> | undefined
  #authenticated: {file: string; keyFile: string; custody: Custody & {key: Buffer}} | undefined
  readonly #stop = new AbortController()
  private constructor(pkg: string, directory: string, identity: string, protection?: SecretKeyProtection, log = Logger.silent()) {
    super(pkg, 'store', identity)
    this.#protection = protection
    this.#log = log.scope('secrets')
    this.directory = resolve(directory)
  }

  // Namespace belongs to retained custody, never its physical mount point.
  // retainIdentity is an explicit offline import of the original namespace;
  // ordinary opening cannot invent an identity for existing custody.
  static async load(pkg: string, directory: string, options: Readonly<{protection?: SecretKeyProtection; log?: Logger; retainIdentity?: string; signal?: AbortSignal}> = {}): Promise<SecretVault> {
    const signal = options.signal ?? AbortSignal.timeout(30000)
    signal.throwIfAborted()
    const candidate = new SecretVault(pkg, directory, options.retainIdentity ?? randomUUID(), options.protection, options.log)
    const readIdentity = async () => {
      try {await candidate.#regularDirectory(candidate.directory); await candidate.#regular(join(candidate.directory, 'identity'))}
      catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error}
      const identity = await readFile(join(candidate.directory, 'identity'), 'utf8')
      if (!identity.trim() || identity.length > 512 || identity !== identity.trim()) throw new Error('Invalid retained vault identity')
      if (options.retainIdentity !== undefined && identity !== options.retainIdentity) throw new Error('Vault identity differs from the original custody')
      await syncDirectory(candidate.directory)
      return identity
    }
    let identity = await readIdentity()
    if (identity === undefined) identity = await candidate.#update(async (current, staging) => {
      const retained = await readIdentity()
      if (retained !== undefined) return retained
      if (current.key && options.retainIdentity === undefined) throw new Error('Vault identity is missing; explicitly retain its original namespace before opening')
      await mkdir(staging, {mode: 0o700})
      const file = await open(join(staging, 'identity'), 'wx', 0o600)
      try {await file.writeFile(candidate.storeIdentity); await file.sync()} finally {await file.close()}
      await rename(join(staging, 'identity'), join(candidate.directory, 'identity'))
      await candidate.#discard(staging)
      return candidate.storeIdentity
    }, signal)
    signal.throwIfAborted()
    return new SecretVault(pkg, directory, identity, options.protection, options.log)
  }

  // Already admitted atomic operations can finish; custody is never removed.
  close(): void {this.#stop.abort(new Error('Secret store is closed'))}
  async #open(): Promise<void> {
    this.#stop.signal.throwIfAborted()
    await (this.#opening ??= (async () => {
      if (!this.#protection) return
      try {await this.#regular(join(this.directory, 'key'))} catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        // A previous conversion may have unlinked plaintext but failed its
        // directory barrier. Absence alone cannot acknowledge that removal.
        try {await this.#regularDirectory(this.directory); await syncDirectory(this.directory)} catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error}
        return
      }
      await this.#update(async (current, staging) => {
        if (!current.key) throw new Error('The original vault key is unavailable')
        await mkdir(staging, {mode: 0o700})
        const name = await this.#saveKey(current.key, staging)
        await rename(join(staging, name), join(this.directory, name))
        await syncDirectory(this.directory)
        await rm(join(this.directory, 'key'), {force: true})
        await this.#discard(staging)
      })
    })().catch(error => {this.#opening = undefined; throw error}))
  }
  async inspect(): Promise<SecretStoreSnapshot> {
    await this.#open()
    const {entries, revision} = await this.#snapshot()
    return {revision, entries: Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))
      .map(([name, {uses, hint, origin}]) => ({name, uses, hint, ...(origin ? {origin} : {})}))}
  }

  async valuesFor(destination: string): Promise<Record<string, string>> {
    await this.#open()
    const {entries} = await this.#snapshot()
    const values: Record<string, string> = Object.create(null)
    for (const [name, entry] of Object.entries(entries)) if (entry.uses.includes(destination)) values[name] = entry.value
    return values
  }

  async read(name: string): Promise<SecretRead | null> {
    await this.#open()
    this.#name(name)
    const snapshot = await this.#snapshot(), entry = snapshot.entries[name]
    if (!entry || !snapshot.key) return null
    // Keyed identity cannot be used to test guesses of a low-entropy secret.
    // Renaming a public reference and unrelated vault writes leave it stable.
    const version = secretRevision(snapshot.key, name, entry.value)
    return {...entry, version, revision: snapshot.revision}
  }

  async write(revision: string, change: SecretWrite): Promise<SecretStoreSnapshot> {
    await this.edit(revision, () => [change])
    return this.inspect()
  }

  // A credential selection and its associated value changes share one vault publication.
  async edit(revision: string | undefined, changes: (entries: Readonly<Entries>) => readonly SecretWrite[] | Promise<readonly SecretWrite[]>): Promise<void> {
    await this.#open()
    await this.#update(async (current, staging) => {
      if (revision !== undefined && current.revision !== revision) throw new Error('Secret version conflict; refresh before editing')
      const updates = await changes(current.entries)
      if (!updates.length) return
      const entries: Entries = Object.assign(Object.create(null), current.entries)
      for (const change of updates) {
        this.#name(change.name)
        if (change.action === 'create' && entries[change.name]) throw new Error('Secret already exists; inspect it before replacing it')
        if (change.action !== 'create' && !entries[change.name]) throw new Error('Secret no longer exists; refresh before editing')
        if (change.action === 'remove') delete entries[change.name]
        else {
          this.#entry(change.entry)
          entries[change.name] = structuredClone(change.entry)
        }
      }
      if (Object.keys(entries).length > 128) throw new Error('Secret count exceeds 128')
      await mkdir(staging, {mode: 0o700})
      const key = current.key ?? randomBytes(32)
      const name = current.key ? undefined : await this.#saveKey(key, staging)
      const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from('berry-secrets-v1'))
      const payload = Buffer.concat([cipher.update(JSON.stringify(entries)), cipher.final()])
      const sealed = Buffer.concat([Buffer.from([1]), nonce, cipher.getAuthTag(), payload])
      if (sealed.length > 1024 * 1024) throw new Error('Secret custody file exceeds 1 MiB')
      await this.#log.measure('vault.persist', {}, async () => {
        const file = await open(join(staging, 'vault'), 'wx', 0o600)
        try {await file.writeFile(sealed); await file.sync()} finally {await file.close()}
      })
      // Only initialization keeps a staged key. Consuming its ciphertext makes
      // later loss of an accepted vault distinguishable from interrupted creation.
      await this.#log.measure('vault.publish', {}, async () => {
        if (name) {
          await syncDirectory(staging)
          await syncDirectory(this.directory)
          await link(join(staging, name), join(this.directory, name))
          await syncDirectory(this.directory)
        }
        await rename(join(staging, 'vault'), join(this.directory, 'vault'))
        await this.#discard(staging)
      })
    })
  }

  #name(name: string): void {
    if (!validSecretName(name) && !runtimeSecretName.test(name)) throw new Error('Invalid secret name')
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
  async #regularDirectory(directory: string): Promise<void> {
    const root = await lstat(directory)
    if (!root.isDirectory() || root.isSymbolicLink() || process.platform !== 'win32' && (root.mode & 0o077)) throw new Error('Secret custody requires a private regular directory')
  }
  async #key(directory: string): Promise<{key: Buffer; file: string}> {
    let name = 'key.sealed', identity: string, key: Buffer
    try {identity = await this.#regular(join(directory, name))} catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      name = 'key'
      identity = await this.#regular(join(directory, name))
    }
    if (name === 'key.sealed' && !this.#protection) throw new Error('This vault requires its original platform key protection')
    const file = name + ':' + identity
    if (this.#authenticated?.keyFile === file) return {key: this.#authenticated.custody.key, file}
    const bytes = await readFile(join(directory, name))
    if (name === 'key.sealed' && this.#protection) {
      const envelope = JSON.parse(bytes.toString('utf8')) as {provider: string; data: string}
      if (envelope.provider !== this.#protection.id || typeof envelope.data !== 'string') throw new Error('The key protection provider changed')
      key = Buffer.from(await this.#protection.open(Buffer.from(envelope.data, 'base64')))
    } else key = bytes
    if (key.length !== 32) throw new Error('Invalid secret custody key')
    return {key, file}
  }
  async #saveKey(key: Buffer, staging: string): Promise<string> {
    const name = this.#protection ? 'key.sealed' : 'key'
    let bytes = key
    if (this.#protection) {
      const sealed = await this.#protection.seal(key)
      const reopened = Buffer.from(await this.#protection.open(sealed))
      if (reopened.length !== key.length || !timingSafeEqual(reopened, key)) throw new Error('Platform key protection verification failed')
      bytes = Buffer.from(JSON.stringify({provider: this.#protection.id, data: Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength).toString('base64')}))
    }
    const file = await open(join(staging, name), 'wx', 0o600)
    try {await file.writeFile(bytes); await file.sync()} finally {await file.close()}
    return name
  }
  async #snapshot(): Promise<Custody> {
    return this.#log.measure('vault.snapshot', {}, async () => await this.#read(this.directory) ?? this.#update(async current => current))
  }
  async #read(directory: string): Promise<Custody | null> {
    try {await this.#regularDirectory(directory)} catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return {entries: Object.create(null), revision: 'absent'}
    }
    const path = join(directory, 'vault')
    let file: string
    try { file = await this.#regular(path) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      for (const name of ['key', 'key.sealed']) {
        try {await this.#regular(join(directory, name))} catch (missing) {if ((missing as NodeJS.ErrnoException).code === 'ENOENT') continue; throw missing}
        // A retained key without ciphertext is incomplete custody, never empty.
        return null
      }
      return {entries: Object.create(null), revision: 'absent'} }
    try {
      const {key, file: keyFile} = await this.#key(directory)
      if (this.#authenticated?.file === file && this.#authenticated.keyFile === keyFile) return this.#authenticated.custody
      const sealed = await readFile(path)
      if (sealed.length < 29 || sealed[0] !== 1) throw new Error('Invalid envelope')
      const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(1, 13))
      decipher.setAAD(Buffer.from('berry-secrets-v1'))
      decipher.setAuthTag(sealed.subarray(13, 29))
      const data: unknown = JSON.parse(Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString('utf8'))
      if (!isObject(data) || Object.keys(data).length > 128) throw new Error('Invalid entries')
      for (const [name, entry] of Object.entries(data)) {this.#name(name); this.#entry(entry); Object.freeze(entry.uses); Object.freeze(entry)}
      const custody = {entries: Object.freeze(Object.assign(Object.create(null), data)) as Entries, revision: createHash('sha256').update(sealed).digest('hex'), key}
      this.#authenticated = {file, keyFile, custody}
      return custody
    } catch (cause) {throw new Error('Secret custody could not be authenticated; restore its original key and vault together', {cause})}
  }
  async #discard(staging: string): Promise<void> {
    try {await this.#regularDirectory(staging)} catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error}
    // Also settles publication left by a failed writer before removing its
    // recovery material. Successful cleanup cannot resurrect that material.
    await syncDirectory(this.directory)
    await rm(staging, {recursive: true})
    await syncDirectory(this.directory)
  }

  async #update<T>(change: (current: Custody, staging: string) => Promise<T>, signal = this.#stop.signal): Promise<T> {
    return this.#log.measure('vault.update', {}, async () => {
      // Placement owns the existing parent; custody creates only its own child.
      await mkdir(this.directory, {mode: 0o700}).catch(error => {if (error.code !== 'EEXIST') throw error})
      await this.#regularDirectory(this.directory)
      const lock = join(this.directory, 'writing.lock'), staging = join(this.directory, 'writing')
      // Closing a separate descriptor for an existing SQLite inode would release
      // this process's other POSIX locks. Only its exclusive creator may do so.
      try {closeSync(openSync(lock, 'wx', 0o600))}
      catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error}
      await this.#regular(lock)
      // Initial readers may observe the published key before its ciphertext.
      // They wait for its writer before attempting recovery of that custody.
      const release = await databaseLease(lock, signal)
      try {
        let current = await this.#read(this.directory)
        // Repeat after failed creation too: existence is not proof of durability.
        if (!current?.key) await syncDirectory(dirname(this.directory))
        if (!current) {
          const initial = await this.#read(staging)
          if (!initial?.key || !timingSafeEqual(initial.key, (await this.#key(this.directory)).key))
            throw new Error('Vault ciphertext is missing; restore the original custody instead of creating an empty replacement')
          await syncDirectory(this.directory)
          await rename(join(staging, 'vault'), join(this.directory, 'vault'))
          current = initial
        }
        await this.#discard(staging)
        return await change(current, staging)
      } finally {release()}
    })
  }
}
