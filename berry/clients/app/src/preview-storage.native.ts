import { File, Paths } from "expo-file-system"
import type { PreviewStorage } from "./preview-cache.ts"

export class DevicePreviewStorage implements PreviewStorage {
  readonly #file = new File(Paths.cache, "berry-link-previews.json")

  async read(): Promise<string | null> { return this.#file.exists ? this.#file.text() : null }
  async write(value: string): Promise<void> { this.#file.write(value) }
}
