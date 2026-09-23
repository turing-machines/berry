import type { SecretEntry, SecretStore } from "../../world/secrets.ts"

/** The reference store: the law without a vendor, held in this process only. Every other adapter behaves as this one
 * does, as the conformance suite proves. */
export class InMemorySecrets implements SecretStore {
  readonly vendor = "in-memory"
  readonly #held = new Map<string, Readonly<{ entry: SecretEntry; value: string }>>()

  async list(): Promise<readonly SecretEntry[]> { return [...this.#held.values()].map(held => held.entry).sort((a, b) => a.name < b.name ? -1 : 1) }
  async read(name: string): Promise<string | undefined> { return this.#held.get(name)?.value }
  async write(entry: SecretEntry, value: string): Promise<void> { this.#held.set(entry.name, { entry, value }) }
  async remove(name: string): Promise<void> { this.#held.delete(name) }
  async touch(name: string, at: string): Promise<void> {
    const held = this.#held.get(name)
    if (held !== undefined) this.#held.set(name, { ...held, entry: { ...held.entry, used: at } })
  }
}
