import type { TextStorage } from "./text-storage.ts"

/** IndexedDB avoids synchronous multi-megabyte writes on the rendering thread. */
export class DeviceStorage implements TextStorage {
  readonly #key: string
  constructor(key: string) { this.#key = key }
  read(): Promise<string | null> { return this.#transaction() }
  async write(value: string): Promise<void> { await this.#transaction(value) }

  #transaction(value?: string): Promise<string | null> {
    return new Promise((resolve, reject) => {
      let database: IDBDatabase | undefined
      let transaction: IDBTransaction | undefined
      let finished = false
      const finish = (error?: unknown, result: string | null = null): void => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        if (error) { try { transaction?.abort() } catch { /* Already completed or aborted. */ } }
        database?.close()
        if (error) reject(error)
        else resolve(result)
      }
      const timer = setTimeout(() => finish(new Error("Device storage timed out")), 10_000)
      try {
        const open = indexedDB.open("berry.link-previews", 1)
        open.onupgradeneeded = () => { open.result.createObjectStore("cache") }
        open.onerror = () => finish(open.error)
        open.onsuccess = () => {
          database = open.result
          if (finished) { database.close(); return }
          database.onversionchange = () => database?.close()
          try {
            transaction = database.transaction("cache", value === undefined ? "readonly" : "readwrite")
            const store = transaction.objectStore("cache")
            const request = value === undefined ? store.get(this.#key) : store.put(value, this.#key)
            transaction.oncomplete = () => finish(undefined, value === undefined && typeof request.result === "string" ? request.result : null)
            transaction.onabort = () => finish(transaction?.error ?? new Error("Device storage aborted"))
          } catch (error) { finish(error) }
        }
      } catch (error) { finish(error) }
    })
  }
}
