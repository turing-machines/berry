import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Memory } from "../memory/memory.ts"
import { walk } from "../memory/graph.ts"
import { FileHead } from "../adapters/storage/file-storage.ts"
import { line, registers } from "../processor/registers.ts"
import { parseJson } from "../utils/parse-json.cjs"

/** Host format policy; it never rewrites addressed data or selects a machine head. */
export const RUNTIME_COMPATIBILITY = Object.freeze({ storage: 4, protocol: 1 })

export class RuntimeCompatibility {
  readonly #directory: string
  constructor(directory: string) { this.#directory = directory }

  #requirement(): number | undefined {
    const file = join(this.#directory, "runtime-format.json")
    if (!existsSync(file)) return undefined
    try {
      const value = parseJson(readFileSync(file, "utf8")) as { storage?: unknown } | null
      if ((value?.storage !== 1 && value?.storage !== 2 && value?.storage !== 3 && value?.storage !== RUNTIME_COMPATIBILITY.storage) || Object.keys(value).join(",") !== "storage") throw new Error("unsupported format")
      return value.storage as number
    } catch { throw Object.assign(new Error("This machine requires a compatible Berry version. Its files and history have not been changed."), { code: "runtime_incompatible" }) }
  }

  inspect(): Readonly<{ storage: number; head?: string }> {
    this.#requirement()
    // Existing readers share FileHead's chain law. No directory is created by a probe.
    const head = !existsSync(join(this.#directory, "reset-pending")) && existsSync(join(this.#directory, "heads")) ? new FileHead(this.#directory).read() : undefined
    if (!head) return { storage: RUNTIME_COMPATIBILITY.storage }
    const memory = new Memory({
      read: address => {
        const path = join(this.#directory, "blocks", address.toString())
        return existsSync(path) ? readFileSync(path) : undefined
      },
      write: () => { throw new Error("Compatibility inspection is read-only") },
    })
    // Verify closure without running a Model, installing tools, or booting Composition.
    for (const _block of walk(memory, head)) { /* Memory revalidates addressed bytes. */ }
    const pending = [head], seen = new Set<string>()
    while (pending.length) {
      const selected = pending.pop()!
      if (seen.has(selected.toString())) continue
      seen.add(selected.toString())
      const history = line(memory, selected)
      registers(memory, history)
      for (const { event } of history) if (event.kind === "session" || event.kind === "selection") pending.push(event.head)
    }
    return { storage: RUNTIME_COMPATIBILITY.storage, head: head.toString() }
  }

  /** A participating writer establishes its format requirement before its first write. */
  open(): void {
    if (this.#requirement() === RUNTIME_COMPATIBILITY.storage) return
    this.inspect()
    const file = join(this.#directory, "runtime-format.json")
    writeFileSync(file, JSON.stringify({ storage: RUNTIME_COMPATIBILITY.storage }), { flag: existsSync(file) ? "w" : "wx", mode: 0o600, flush: true })
  }
}
