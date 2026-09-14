import { File, Paths } from "expo-file-system"
import type { TextStorage } from "./text-storage.ts"

export class DeviceStorage implements TextStorage {
  readonly #key: string
  constructor(key: string) { this.#key = encodeURIComponent(key) }
  #file(): File { return new File(Paths.document, `berry-${this.#key}.json`) }

  async read(): Promise<string | null> { const file = this.#file(); return file.exists ? file.text() : null }
  async write(value: string): Promise<void> {
    const next = new File(Paths.document, `berry-${this.#key}.next`)
    next.write(value)
    await next.move(this.#file(), { overwrite: true })
  }
}
