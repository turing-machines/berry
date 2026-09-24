import type { Address } from "../history/address.ts"
import { Block } from "../history/block.ts"
import { canonicalBytes } from "../history/canonical.ts"
import type { Callee, Components, Executor, Owner } from "../control/ports.ts"
import type { Endpoint } from "./endpoint.ts"
import type { Tool } from "./tool.ts"

/** What stands behind a tool: code that performs the call, or an owner whose child session answers it with the
 * part of the caller's permissions it wants. */
export type Body = Readonly<{ executor: Executor }> | Readonly<{ owner: Owner; wants: readonly Address[] }>

/** A code body's result is checked against a declared `output`. A result that breaks it becomes a `failed` one
 * that names the reason and keeps the result it refused, so nothing the executor produced is lost. */
const enforced = (tool: Tool, executor: Executor): Executor => tool.output === undefined ? executor : {
  delivery: executor.delivery,
  effect: executor.effect,
  perform: async invocation => {
    const performed = await executor.perform(invocation)
    const address = performed.value
    if (performed.status !== "completed" || address === undefined) return performed
    const value = performed.blocks?.find(block => block.address.equals(address)) ?? invocation.read(address)
    const reason = value === undefined ? "the result stands nowhere" : tool.refuseResult(value)
    if (reason === undefined) return performed
    const error = new Block(canonicalBytes(value === undefined ? { error: reason } : { error: reason, result: address.toString() }), value === undefined ? [] : [address])
    return { status: "failed", value: error.address, blocks: [...(value === undefined ? [] : performed.blocks ?? []), error], ...(performed.usage === undefined ? {} : { usage: performed.usage }) }
  },
}

/** The components a machine is assembled from, by the address of what identifies them: a tool by its
 * definition, a model by its endpoint. It is control's `Components` port: a call target resolves to its body, and
 * a tool's definition checks every argument at admission. */
export class Registry implements Components {
  readonly #callees = new Map<string, Callee>()
  readonly #blocks: Block[] = []

  add(tool: Tool, body: Body): Address {
    const admit = (argument: Block): string | undefined => tool.refuseArgument(argument)
    this.#put(tool.block, "executor" in body ? { admit, executor: enforced(tool, body.executor) } : { admit, owner: body.owner, wants: body.wants })
    return tool.address
  }

  /** A model answers the routines that run on it. Its argument is a context, which its adapter reads. */
  addModel(endpoint: Endpoint, executor: Executor): Address {
    this.#put(endpoint.block, { executor })
    return endpoint.address
  }

  resolve(target: Address): Callee | undefined {
    return this.#callees.get(target.toString())
  }

  /** Every identifying block: calls and permissions name them, so they stand in the history first. */
  blocks(): readonly Block[] {
    return [...this.#blocks]
  }

  #put(block: Block, callee: Callee): void {
    const key = block.address.toString()
    if (this.#callees.has(key)) throw new Error(`component ${key} already has a body`)
    this.#callees.set(key, callee)
    this.#blocks.push(block)
  }
}
