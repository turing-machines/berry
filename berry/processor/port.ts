import type { Address } from "../memory/address.ts"
import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"

export type ToolDefinition = Readonly<{
  name: string
  description: string
  parameters: Json
  /** THE RESOURCE ORDER: the shared mutable resource this tool's acts land
   * on — the mutual-exclusion resource of the OS canon, the partition key
   * of a log. Acts on one resource requested in one completion run in the
   * order they were written — the prior every model brings to a tool
   * bundle — while a tool that names none, and a closed call, still
   * overlap. The wire never carries this field. */
  resource?: string
}>

/** One outside request after Processor has resolved every explicit address
 * value. The relation contains only references written in this call, never
 * the computation's full visible table. */
export type ToolRequest = Readonly<{
  output: Address
  at: number
  tool: string
  args: Json
  references: ReadonlyMap<string, Address>
}>

export interface HeadPort {
  read(): Address | undefined
  write(address: Address): void
}

export interface ToolAnswerPort {
  readonly content: Content
  commit(): void
  abandon(): void
}

export interface ToolPort {
  readonly definitions: readonly ToolDefinition[]
  answer(request: ToolRequest, signal?: AbortSignal): Promise<ToolAnswerPort>
}

export interface LogPort {
  trace(message: string, data?: unknown): void
  info(message: string, data?: unknown): void
  warn(message: string, data?: unknown): void
  fault(message: string, data?: unknown): void
}

/**
 * THE RESOURCE TABLE (§12): the limits one assembly declares. A FLOW —
 * tokens, cycles, outside acts, wall-clock — is a monotone count with a
 * wall: marks on the way in are monitor words, the wall is a watchdog
 * fact. A CAPACITY — open slots, live frames, fork depth, live sessions —
 * is an occupancy with a ceiling: the request past it is refused and the
 * frame lives. Every number is a fact of the declaration the record keeps,
 * never a runtime default; an absent number is no wall at all.
 */
export type Resources = Readonly<{
  /** model cycles one pass may spend — the run budget */
  steps?: number
  /** tokens the standing contract may spend, every line and child together */
  tokens?: number
  /** outside acts the standing contract may perform */
  acts?: number
  /** the task's wall-clock budget in seconds, armed at power-on */
  deadlineS?: number
  /** open outside slots at once, every line together */
  slots?: number
  /** live frames at once */
  frames?: number
  /** fork depth below the top line */
  depth?: number
  /** live Computer sessions at once */
  sessions?: number
}>

/** THE PRICE FACTS: USD per million tokens for one model row — input,
 * output, and the cached and cache-written parts of the input. */
export type Price = Readonly<{
  input: number
  output: number
  cachedInput?: number
  cacheWrite?: number
}>

/** THE WALL: one flow exhausted, with the numbers that show it. The
 * watchdog output carries exactly this record. */
export type Wall = Readonly<{
  exhausted: "steps" | "tokens" | "acts" | "deadline" | "progress"
  spent: number
  budget: number
}>

export type TokenSpend = Readonly<{
  input: number
  cachedInput: number
  cacheWrite: number
  output: number
  reasoning: number
  total: number
}>

/** THE SPEND: what one line has consumed since its contract — the newest
 * declaration whose resources differ from the declaration before it — or,
 * for a child line, since its frame entry. A return folds the child's
 * whole spend into the caller's at the return, so a subtree's cost is the
 * fold over its closure and never a second report. */
export type Spent = Readonly<{
  steps: number
  tokens: TokenSpend
  acts: number
  /** the trace bytes appended on the folded lines */
  bytes: number
  /** the declaration (or frame entry) the contract counts from */
  contract: Address
}>
