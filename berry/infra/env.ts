import { existsSync, readFileSync } from "node:fs"

/** Explicit environment object; composition decides when a .env file is admitted. */
export class Environment {
  readonly #values: Record<string, string | undefined>

  constructor(values: Readonly<Record<string, string | undefined>>) {
    this.#values = { ...values }
  }

  load(path: string): void {
    if (!existsSync(path)) return
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const at = line.indexOf("=")
      if (at <= 0 || line.trimStart().startsWith("#")) continue
      const key = line.slice(0, at).trim()
      const value = line.slice(at + 1).trim()
      if (this.#values[key] === undefined && key !== "" && value !== "") this.#values[key] = value
    }
  }

  get(name: string): string | undefined {
    return this.#values[name]
  }

  snapshot(): Readonly<Record<string, string | undefined>> {
    return { ...this.#values }
  }
}
