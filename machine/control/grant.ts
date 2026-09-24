import { Address } from "../record/address.ts"
import type { Json } from "../record/canonical.ts"

const addresses = (value: unknown, what: string): Address[] => {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string")) throw new Error(`a grant's ${what} are not addresses`)
  return (value as string[]).map(text => Address.parse(text))
}

/** What a session may call: a set of callable addresses, and the subset it may call with irreversible effect.
 * Content never widens a grant; a child receives only a narrowing of its parent's. */
export class Grant {
  readonly #targets: ReadonlySet<string>
  readonly #approved: ReadonlySet<string>

  constructor(targets: Iterable<Address>, approved: Iterable<Address> = []) {
    this.#targets = new Set([...targets].map(String))
    this.#approved = new Set([...approved].map(String))
    for (const key of this.#approved) if (!this.#targets.has(key)) throw new Error(`a grant approves irreversible calls to ${key}, which it does not grant`)
  }

  static fromJson(value: Json): Grant {
    const body = value as { targets?: unknown; approved?: unknown }
    return new Grant(addresses(body.targets, "targets"), addresses(body.approved, "approvals"))
  }

  permits(target: Address): boolean {
    return this.#targets.has(target.toString())
  }

  /** Whether an irreversible effect of this target is approved in advance. */
  approves(target: Address): boolean {
    return this.#approved.has(target.toString())
  }

  /** The part of this grant that a child wants: never more than this grant holds. */
  narrow(wanted: Iterable<Address>): Grant {
    const kept = [...wanted].filter(target => this.permits(target))
    return new Grant(kept, kept.filter(target => this.approves(target)))
  }

  targets(): readonly Address[] {
    return [...this.#targets].sort().map(key => Address.parse(key))
  }

  toJson(): Json {
    return { targets: [...this.#targets].sort(), approved: [...this.#approved].sort() }
  }
}
