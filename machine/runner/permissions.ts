import { Address } from "../history/address.ts"
import type { Json } from "../history/canonical.ts"

const addresses = (value: unknown, what: string): Address[] => {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string")) throw new Error(`permissions' ${what} are not addresses`)
  return (value as string[]).map(text => Address.parse(text))
}

/** What a session may call: its allowed tools and models (OpenAI and Gemini `allowed_tools`, Anthropic
 * permissions), and the destructive ones already approved. Content never widens them; a child receives only a
 * narrowing of its parent's. */
export class Permissions {
  readonly #allowed: ReadonlySet<string>
  readonly #approved: ReadonlySet<string>

  constructor(allowed: Iterable<Address>, approved: Iterable<Address> = []) {
    this.#allowed = new Set([...allowed].map(String))
    this.#approved = new Set([...approved].map(String))
    for (const key of this.#approved) if (!this.#allowed.has(key)) throw new Error(`permissions approve ${key}, which they do not allow`)
  }

  static fromJson(value: Json): Permissions {
    const body = value as { allowed?: unknown; approved?: unknown }
    return new Permissions(addresses(body.allowed, "allowed targets"), addresses(body.approved, "approvals"))
  }

  allows(target: Address): boolean {
    return this.#allowed.has(target.toString())
  }

  /** Whether a destructive call to this target is approved in advance. */
  approves(target: Address): boolean {
    return this.#approved.has(target.toString())
  }

  /** The part of these permissions that a child wants: never more than they hold. */
  narrow(wanted: Iterable<Address>): Permissions {
    const kept = [...wanted].filter(target => this.allows(target))
    return new Permissions(kept, kept.filter(target => this.approves(target)))
  }

  allowed(): readonly Address[] {
    return [...this.#allowed].sort().map(key => Address.parse(key))
  }

  toJson(): Json {
    return { allowed: [...this.#allowed].sort(), approved: [...this.#approved].sort() }
  }
}
