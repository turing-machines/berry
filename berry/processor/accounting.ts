import { Address } from "../memory/address.ts"
import type { Block, Usage } from "../memory/block.ts"
import { callsOf, childHeadOf } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { declarationValueOf } from "./compile.ts"
import { frameCallOf } from "./fork.ts"
import type { Price, Spent, TokenSpend } from "./port.ts"
export type { Price, Resources, Spent, TokenSpend, Wall } from "./port.ts"

const NO_TOKENS: TokenSpend = Object.freeze({ input: 0, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0 })

const addTokens = (left: TokenSpend, right: TokenSpend): TokenSpend => ({
  input: left.input + right.input,
  cachedInput: left.cachedInput + right.cachedInput,
  cacheWrite: left.cacheWrite + right.cacheWrite,
  output: left.output + right.output,
  reasoning: left.reasoning + right.reasoning,
  total: left.total + right.total,
})

const tokensOf = (usage: Usage): TokenSpend => ({
  input: usage.inputTokens,
  cachedInput: usage.cachedInputTokens ?? 0,
  cacheWrite: usage.cacheWriteTokens ?? 0,
  output: usage.outputTokens,
  reasoning: usage.reasoningTokens ?? 0,
  total: usage.totalTokens,
})

/** THE COST: the spend priced by one row, USD. The input count contains
 * its cached and cache-written parts (the OpenAI-compatible convention);
 * each part is priced at its own rate, falling back to the input rate. */
export const costOf = (tokens: TokenSpend, price: Price): number => {
  const cached = Math.min(tokens.cachedInput, tokens.input)
  const written = Math.min(tokens.cacheWrite, tokens.input - cached)
  const plain = tokens.input - cached - written
  const usd = plain * price.input + cached * (price.cachedInput ?? price.input) + written * (price.cacheWrite ?? price.input) + tokens.output * price.output
  return usd / 1_000_000
}

/** The resources record one declaration states, as canonical text — the
 * equality the contract law reads. A declaration without capabilities, and
 * the origin, state none. */
const resourcesTextOf = (memory: Memory, declaration: Block): string => {
  const leading = declaration.content[0]
  const configured = leading?.kind === "json" && CanonicalCodec.isRecord(leading.value) ? leading.value : undefined
  const address = configured?.["capabilities"]
  if (typeof address !== "string") return ""
  let capabilities: Json | undefined
  try {
    capabilities = declarationValueOf(memory.get(Address.parse(address)), "capabilities")
  } catch {
    return ""
  }
  const resources = CanonicalCodec.isRecord(capabilities) ? capabilities["resources"] : undefined
  return resources === undefined ? "" : new CanonicalCodec().stringify(resources)
}

/**
 * THE ACCOUNTING FOLD: the spend of a head is a pure function of the
 * record below it, memoized by address like every projection cache —
 * disposable, never a second source of truth. One rule per block kind:
 * a model output adds its usage and one cycle; an outside result adds one
 * act; a return adds the returned child's whole spend; a frame entry and a
 * contract declaration start the count; every block adds its bytes.
 */
export class Accounting {
  readonly #memory: Memory
  readonly #graph: Graph
  readonly #builtin: (tool: string) => boolean
  readonly #memo = new Map<string, Spent>()

  constructor(memory: Memory, graph: Graph, builtin: (tool: string) => boolean) {
    this.#memory = memory
    this.#graph = graph
    this.#builtin = builtin
  }

  spent(head: Address): Spent {
    // walk down to the first memoized ancestor, then fold back up: a line
    // of ten thousand blocks must not recurse ten thousand frames deep
    const pending: Block[] = []
    let cursor: Address | undefined = head
    let base: Spent | undefined
    while (cursor !== undefined) {
      const held = this.#memo.get(cursor.value)
      if (held !== undefined) {
        base = held
        break
      }
      const block = this.#memory.get(cursor)
      if (block === undefined) throw new Error(`accounting reaches absent Block ${cursor}`)
      pending.push(block)
      if (this.#starts(block)) break
      cursor = this.#graph.parents(block.address)[0]
    }
    for (const block of pending.toReversed()) {
      base = this.#fold(block, base)
      this.#memo.set(block.address.value, base)
    }
    return base as Spent
  }

  /** A contract declaration or a frame entry starts a count; the origin
   * (the parentless empty data block) does too. */
  #starts(block: Block): boolean {
    if (block.body.kind === "data") return this.#contract(block)
    return block.body.kind === "output" && block.provenance === "processor" && frameCallOf(this.#memory, this.#graph, block) !== undefined
  }

  /** THE CONTRACT LAW: a declaration opens a new contract exactly when its
   * resources differ from the declaration before it on the line — a model
   * or seed change keeps the count, a changed budget counts from here. */
  #contract(declaration: Block): boolean {
    let cursor = this.#graph.parents(declaration.address)[0]
    while (cursor !== undefined) {
      const block = this.#memory.get(cursor)
      if (block === undefined) return true
      if (block.body.kind === "data") return resourcesTextOf(this.#memory, block) !== resourcesTextOf(this.#memory, declaration)
      cursor = this.#graph.parents(block.address)[0]
    }
    return true
  }

  #fold(block: Block, base: Spent | undefined): Spent {
    const start: Spent = base ?? { steps: 0, tokens: NO_TOKENS, acts: 0, bytes: 0, contract: block.address }
    if (this.#starts(block)) return { steps: 0, tokens: NO_TOKENS, acts: 0, bytes: 0, contract: block.address }
    const body = block.body
    let steps = start.steps
    let tokens = start.tokens
    let acts = start.acts
    if (body.kind === "output") {
      if (block.provenance === "model") steps += 1
      if (body.usage !== undefined) tokens = addTokens(tokens, tokensOf(body.usage))
    } else if (body.kind === "result") {
      if (body.call !== undefined) {
        const request = this.#memory.get(body.call)
        const tool = request?.body.kind === "output" ? callsOf(request.body.items)[body.at ?? 0]?.tool : undefined
        if (tool !== undefined && !this.#builtin(tool)) acts += 1
      } else {
        const child = childHeadOf(body)
        if (child !== undefined) {
          const returned = this.spent(child)
          steps += returned.steps
          tokens = addTokens(tokens, returned.tokens)
          acts += returned.acts
          return { steps, tokens, acts, bytes: start.bytes + returned.bytes + block.size, contract: start.contract }
        }
      }
    }
    return { steps, tokens, acts, bytes: start.bytes + block.size, contract: start.contract }
  }
}

/** The sum of several lines' spend — the top line and its live children. */
export const totalSpent = (parts: readonly Spent[], contract: Address): Spent =>
  parts.reduce<Spent>((sum, part) => ({
    steps: sum.steps + part.steps,
    tokens: addTokens(sum.tokens, part.tokens),
    acts: sum.acts + part.acts,
    bytes: sum.bytes + part.bytes,
    contract,
  }), { steps: 0, tokens: NO_TOKENS, acts: 0, bytes: 0, contract })
