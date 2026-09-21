const SAVE_DELAY_MS = 300

class TextStorage {
  readonly #key: string
  #memory: string | null = null

  constructor(key: string) { this.#key = key }

  read(): string | null {
    const local = (globalThis as { localStorage?: Storage }).localStorage
    if (local === undefined) return this.#memory
    try { return local.getItem(this.#key) } catch { return this.#memory }
  }

  write(text: string): boolean {
    this.#memory = text
    const local = (globalThis as { localStorage?: Storage }).localStorage
    if (local === undefined) return false
    try { local.setItem(this.#key, text); return true } catch { return false }
  }
}

export class CoalescedStore<T> {
  readonly #storage: TextStorage
  readonly #decode: (text: string | null) => T
  readonly #encode: (value: T) => string
  readonly #merge: ((previous: T, next: T, current: T) => T) | undefined
  #previous: T | undefined
  #pending: ReturnType<typeof setTimeout> | undefined
  #latest: T | undefined

  constructor(key: string, decode: (text: string | null) => T, encode: (value: T) => string, merge?: (previous: T, next: T, current: T) => T) {
    this.#storage = new TextStorage(key)
    this.#decode = decode
    this.#encode = encode
    this.#merge = merge
    const environment = globalThis as { addEventListener?: (event: string, listener: () => void) => void }
    environment.addEventListener?.("pagehide", () => this.flush())
  }

  held(): T { return this.#latest ?? (this.#previous ??= this.#decode(this.#storage.read())) }

  save(value: T): void {
    this.#previous ??= this.held()
    this.#latest = value
    if (this.#pending !== undefined) return
    this.#pending = setTimeout(() => this.flush(), SAVE_DELAY_MS)
  }

  flush(required = false): void {
    if (this.#pending !== undefined) clearTimeout(this.#pending)
    this.#pending = undefined
    if (this.#latest === undefined) return
    // Another window may have saved since this window read. Merge only this window's changes;
    // a late timer or pagehide must not write its stale, unchanged preferences over that work.
    const value = this.#merge && this.#previous !== undefined ? this.#merge(this.#previous, this.#latest, this.#decode(this.#storage.read())) : this.#latest
    if (!this.#storage.write(this.#encode(value))) {
      if (required) throw new Error("Presentation preferences could not be saved")
      return
    }
    this.#previous = this.#latest
  }
}
