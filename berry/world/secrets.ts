/** The machine's secrets: values the person or the operator gives it for a service (an API key, a token, a password),
 * which reach the one place they are used and nothing else. They never enter the record, a model's window, a log or a
 * receipt: the record is append-only and keeps every byte for good, so a secret that entered it could never leave.
 * A model names a secret by its handle, `{secret:NAME}`, and the tool that uses it puts the value in on its side of
 * the boundary, after the call's words are recorded; the redactor learns every value, so an echo that comes back in a
 * result is marked `[secret:NAME]` before it reaches the record.
 *
 * Where values rest is a vendor's: a sealed file under a key custody, an operator's vault, a password manager. Vendors
 * differ only in their adapter of `SecretStore`, chosen by the composition, as a model's vendor is by the catalog; the
 * law is `Secrets`, the one owner, whatever stands behind it. Every adapter passes the same conformance suite
 * (tests/secrets-conformance.ts). */

import { SECRET_NAME, normalUse, useOf } from "../utils/secret-names.ts"

export { SECRET_NAME, useOf }
/** Below this a value is no credential; a key or token shorter than this is a mistake in what was given. */
export const SECRET_MIN = 8
/** Past this a value is a document, not a credential (a PEM private key or a service account's JSON fits). */
export const SECRET_MAX = 16 * 1024

/** Where a secret may be put in: an origin a web request goes to (`https://api.example.com`), an MCP server by the
 * name its connection stands under (`mcp:github`), or a command's environment (`exec`). A secret is used nowhere
 * else: a key given for one service is never sent to another, whatever a page or a model asks. */
export type SecretUse = string

/** What the machine may say of a secret: its name, where it may be used, the last characters of its value as a hint
 * the person recognizes, and when it was set and last used. Never its value. */
export type SecretEntry = Readonly<{ name: string; uses: readonly SecretUse[]; hint: string; updated: string; used?: string }>

/** The vendor boundary: where values rest. Metadata and values are separate reads, so listing never decrypts. */
export interface SecretStore {
  /** The vendor, for the Settings pane and the log: "sealed-file", "hashicorp-vault", "1password-connect"… */
  readonly vendor: string
  list(): Promise<readonly SecretEntry[]>
  read(name: string): Promise<string | undefined>
  /** Stores the value and its entry, replacing what stood (a rotation is a write). Atomic: a reader sees the old pair
   * or the new one, never a mix. */
  write(entry: SecretEntry, value: string): Promise<void>
  /** Removes the value and its entry; removing an absent name is no error. */
  remove(name: string): Promise<void>
  /** Records the time of a use in the entry, never the value. */
  touch(name: string, at: string): Promise<void>
}

/** Custody of the data key a sealing store encrypts with: the platform's keychain on Desktop, the Cloud's key on a
 * hosted machine, a key file for an operator's own runtime. `context` binds the wrapped key to its machine, so a
 * wrapped key carried to another machine does not open. */
export interface KeyCustody {
  readonly kind: string
  wrap(key: Uint8Array, context: string): Promise<Uint8Array>
  unwrap(wrapped: Uint8Array, context: string): Promise<Uint8Array>
}

/** The refusal of a secret, by name and use, never by value. */
export class SecretRefused extends Error {
  constructor(message: string) { super(message); this.name = "SecretRefused" }
}

const HANDLE = /\{secret:([A-Za-z0-9_]+)\}/g
/** The handles a text names, in order. */
export const secretHandles = (text: string): readonly string[] => [...text.matchAll(HANDLE)].map(match => match[1]!)

/** A use as it is written in a secret's entry, validated; an origin loses its path. */
export const secretUse = (use: string): SecretUse => {
  const held = normalUse(use)
  if (held === undefined) throw new SecretRefused(`a secret's use is an https origin (https://api.example.com), mcp:<server> or exec, not ${JSON.stringify(use)}`)
  return held
}

type Learner = Readonly<{ learn(name: string, value: string | undefined): void }>

/** The one owner of the machine's secrets. Everything that reads, writes or uses a value goes through it: the tools that
 * put values in (web requests, MCP servers, commands) resolve handles here, for one use at a time; the Settings door
 * and the input door write here. It teaches the redactor every value it holds or is given, so no value it knows can
 * reach the record, and it answers a refusal by name and use alone. */
export class Secrets {
  readonly #store: SecretStore
  readonly #redactor: Learner
  readonly #now: () => string

  constructor(store: SecretStore, redactor: Learner, now: () => string) {
    this.#store = store
    this.#redactor = redactor
    this.#now = now
  }

  get vendor(): string { return this.#store.vendor }

  /** At the machine's birth, before any door opens: the redactor learns every value the store holds. */
  async birth(): Promise<readonly SecretEntry[]> {
    const entries = await this.#store.list()
    for (const entry of entries) this.#redactor.learn(entry.name, await this.#store.read(entry.name))
    return entries
  }

  names(): Promise<readonly SecretEntry[]> { return this.#store.list() }

  /** Sets a secret (a rotation when the name stands): the redactor learns the value first, so from this moment any echo
   * of it is marked, and the old value stays learned too. */
  async put(name: string, value: string, uses: readonly string[]): Promise<SecretEntry> {
    if (!SECRET_NAME.test(name)) throw new SecretRefused(`a secret's name is upper snake case, 2 to 64 characters (GITHUB_TOKEN), not ${JSON.stringify(name)}`)
    const trimmed = value.trim()
    if (trimmed.length < SECRET_MIN || trimmed.length > SECRET_MAX) throw new SecretRefused(`${name}: a secret's value is ${SECRET_MIN} to ${SECRET_MAX} characters`)
    const entry: SecretEntry = { name, uses: [...new Set(uses.map(secretUse))].sort(), hint: trimmed.slice(-4), updated: this.#now() }
    this.#redactor.learn(name, trimmed)
    await this.#store.write(entry, trimmed)
    return entry
  }

  forget(name: string): Promise<void> { return this.#store.remove(name) }

  /** Changes where a standing secret may be used, its value untouched: the value is read and written again with the
   * new entry, since a sealing store binds the uses to the sealed value and a widened use on disk must not open. */
  async allow(name: string, uses: readonly string[]): Promise<SecretEntry> {
    const entry = (await this.#store.list()).find(held => held.name === name)
    if (entry === undefined) throw new SecretRefused(`${name} names no secret of this machine: a new secret is given with its value`)
    const next: SecretEntry = { ...entry, uses: [...new Set(uses.map(secretUse))].sort() }
    const value = await this.#store.read(name)
    if (value === undefined) throw new SecretRefused(`${name}: its value cannot be read from ${this.#store.vendor}`)
    await this.#store.write(next, value)
    return next
  }

  /** The value of a secret for one use, when the entry allows that use; the time of the use is recorded. */
  async resolve(name: string, use: SecretUse): Promise<string> {
    const entry = (await this.#store.list()).find(held => held.name === name)
    if (entry === undefined) throw new SecretRefused(`{secret:${name}} names no secret of this machine. The person adds it in Settings → Keys (or pastes it as ${name}=… in the chat, which stores it and keeps it out of the record); never ask them to write it in a message`)
    if (!entry.uses.includes(use)) throw new SecretRefused(`{secret:${name}} may be used at ${entry.uses.length === 0 ? "no place yet" : entry.uses.join(", ")}, not ${use}. The person allows another place in Settings → Keys`)
    const value = await this.#store.read(name)
    if (value === undefined) throw new SecretRefused(`{secret:${name}}: its value cannot be read from ${this.#store.vendor}`)
    this.#redactor.learn(name, value)
    await this.#store.touch(name, this.#now())
    return value
  }

  /** A text with every handle put in for one use; any handle the use may not have refuses the whole text. */
  async substitute(text: string, use: SecretUse): Promise<string> {
    const values = new Map<string, string>()
    for (const name of new Set(secretHandles(text))) values.set(name, await this.resolve(name, use))
    return text.replace(HANDLE, (_, name: string) => values.get(name)!)
  }
}
