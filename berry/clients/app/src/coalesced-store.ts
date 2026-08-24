const SAVE_DELAY_MS = 300

class TextStorage {
  readonly #key: string
  #memory: string | null = null

  constructor(key: string) {
    this.#key = key
  }

  read(): string | null {
    const local = (globalThis as { localStorage?: Storage }).localStorage
    if (local === undefined) return this.#memory
    try {
      return local.getItem(this.#key)
    } catch {
      return this.#memory
    }
  }

  write(text: string): void {
    this.#memory = text
    const local = (globalThis as { localStorage?: Storage }).localStorage
    if (local === undefined) return
    try {
      local.setItem(this.#key, text)
    } catch {
      /* forbidden persistence loses durability, never current state */
    }
  }
}

/** One owned, coalesced client-local value. */
export class CoalescedStore<T> {
  readonly #storage: TextStorage
  readonly #decode: (text: string | null) => T
  readonly #encode: (value: T) => string
  #pending: ReturnType<typeof setTimeout> | undefined
  #latest: T | undefined

  constructor(key: string, decode: (text: string | null) => T, encode: (value: T) => string) {
    this.#storage = new TextStorage(key)
    this.#decode = decode
    this.#encode = encode
  }

  held(): T {
    return this.#latest ?? this.#decode(this.#storage.read())
  }

  save(value: T): void {
    this.#latest = value
    if (this.#pending !== undefined) return
    this.#pending = setTimeout(() => {
      this.#pending = undefined
      if (this.#latest !== undefined) this.#storage.write(this.#encode(this.#latest))
    }, SAVE_DELAY_MS)
  }

  flush(value: T): void {
    this.#latest = value
    this.#storage.write(this.#encode(value))
  }
}
