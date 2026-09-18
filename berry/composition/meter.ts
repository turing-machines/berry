import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ModelCatalog } from "../adapters/models/model-catalog.ts"
import type { Usage } from "../model.ts"
import { predecessor } from "../processor/registers.ts"
import { readEvent } from "../processor/record.ts"
import type { UsagePage } from "../server/wire.ts"

/** The budget's wall: no generation is bought past it. Its words reach the person as they stand, since the spending
 * is theirs to raise, and the machine's own health is not in question. */
export class BudgetExhausted extends Error {
  constructor(budgetUsd: number, spentUsd: number) {
    super(`The AI service budget of $${budgetUsd.toFixed(2)} is used up: $${spentUsd.toFixed(2)} spent. Raise BERRY_BUDGET_USD to continue.`)
    this.name = "BudgetExhausted"
  }
}

type Tally = { usd: number; input: number; output: number; cached: number; reasoning: number; generations: number; unpriced: number }
const tally = (): Tally => ({ usd: 0, input: 0, output: 0, cached: 0, reasoning: 0, generations: 0, unpriced: 0 })

/** The spend meter: what this machine's generations cost, read off the record's own usage vectors and priced by the
 * catalog, the row whose wire the usage names. The record is the source: at birth the meter folds every line the
 * machine holds, and each generation adds itself as it lands. A budget in USD is the one policy the meter enforces;
 * a generation whose model the catalog does not price counts its tokens and is named unpriced, never silently free. */
export class SpendMeter {
  readonly #catalog: ModelCatalog
  readonly #budgetUsd: number | undefined
  readonly #total = tally()
  readonly #models = new Map<string, Tally>()
  readonly #counted = new Set<string>()

  constructor(catalog: ModelCatalog, budgetUsd?: number) {
    if (budgetUsd !== undefined && (!Number.isFinite(budgetUsd) || budgetUsd < 0)) throw new Error("BERRY_BUDGET_USD must be a non-negative amount")
    this.#catalog = catalog
    this.#budgetUsd = budgetUsd
  }

  get budgetUsd(): number | undefined { return this.#budgetUsd }
  get spentUsd(): number { return this.#total.usd }

  /** The price of one usage vector, USD: the input less its cached prefix at the input rate, the prefix at the cached
   * rate, every output token at the output rate; undefined where the catalog names no price for the model. */
  price(usage: Usage): number | undefined {
    if (usage.model === undefined) return undefined
    const row = [...this.#catalog.names("request"), ...this.#catalog.decisions()].map(name => this.#catalog.entry(name)).find(entry => entry.wire === usage.model && entry.price !== undefined)
    if (row?.price === undefined) return undefined
    const cached = Math.min(usage.cached ?? 0, usage.input)
    return ((usage.input - cached) * row.price.input + cached * (row.price.cached ?? row.price.input) + usage.output * row.price.output) / 1_000_000
  }

  /** One generation's usage, counted once by the event that carries it when the event is named. */
  add(usage: Usage, event?: Address): void {
    if (event !== undefined) { const key = event.toString(); if (this.#counted.has(key)) return; this.#counted.add(key) }
    const usd = this.price(usage)
    for (const held of [this.#total, this.#tally(usage.model ?? "?")]) {
      held.input += usage.input; held.output += usage.output; held.cached += usage.cached ?? 0; held.reasoning += usage.reasoning ?? 0; held.generations += 1
      if (usd === undefined) held.unpriced += 1; else held.usd += usd
    }
  }

  /** The record's own generations, folded once: every line the machine holds from its head, the frames a line
   * selected and the sessions it opened, each event read once, so the fold is the record's size and no more. */
  seed(memory: Memory, heads: Iterable<Address>): void {
    const visited = new Set<string>()
    const pending: Address[] = [...heads]
    while (pending.length > 0) {
      let cursor: Address | undefined = pending.pop()
      while (cursor !== undefined && !visited.has(cursor.toString())) {
        visited.add(cursor.toString())
        const event = readEvent(memory, cursor)
        if ((event.kind === "output" || event.kind === "return" || event.kind === "rejection") && event.usage !== undefined) this.add(event.usage, cursor)
        if (event.kind === "selection" || event.kind === "session") pending.push(event.head)
        cursor = predecessor(memory, event)
      }
    }
  }

  /** The wall before a generation: past the budget nothing more is bought. */
  admit(): void {
    if (this.#budgetUsd !== undefined && this.#total.usd >= this.#budgetUsd) throw new BudgetExhausted(this.#budgetUsd, this.#total.usd)
  }

  page(): UsagePage {
    const shown = (held: Tally) => ({ usd: round(held.usd), tokens: { input: held.input, output: held.output, cached: held.cached, reasoning: held.reasoning }, generations: held.generations, ...(held.unpriced === 0 ? {} : { unpriced: held.unpriced }) })
    return { ...(this.#budgetUsd === undefined ? {} : { budgetUsd: this.#budgetUsd }), spentUsd: round(this.#total.usd), tokens: shown(this.#total).tokens, generations: this.#total.generations,
      ...(this.#total.unpriced === 0 ? {} : { unpriced: this.#total.unpriced }), models: Object.fromEntries([...this.#models].map(([model, held]) => [model, shown(held)])) }
  }

  #tally(model: string): Tally {
    let held = this.#models.get(model)
    if (held === undefined) { held = tally(); this.#models.set(model, held) }
    return held
  }
}

const round = (usd: number): number => Math.round(usd * 1_000_000) / 1_000_000
