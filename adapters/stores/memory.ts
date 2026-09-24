import { Address } from "../../machine/history/address.ts"
import type { Block } from "../../machine/history/block.ts"
import type { HistoryStore } from "../../machine/history/store.ts"

/** A history store held in process memory, for tests and disposable machines. */
export class MemoryStore implements HistoryStore {
  readonly #blocks = new Map<string, Uint8Array>()
  #tip: Address | undefined

  tip(): Address | undefined {
    return this.#tip
  }

  read(address: Address): Uint8Array | undefined {
    return this.#blocks.get(address.toString())?.slice()
  }

  write(expected: Address | undefined, blocks: readonly Block[], commit: Block): boolean {
    if (!Address.same(expected, this.#tip)) return false
    for (const block of [...blocks, commit]) this.#blocks.set(block.address.toString(), block.bytes())
    this.#tip = commit.address
    return true
  }

  *addresses(): Iterable<Address> {
    for (const key of this.#blocks.keys()) yield Address.parse(key)
  }

  close(): void {}
}
