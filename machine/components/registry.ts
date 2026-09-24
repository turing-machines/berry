import type { Address } from "../history/address.ts"
import { Block } from "../history/block.ts"
import { canonicalBytes } from "../history/canonical.ts"
import type { Callee, Components, Handler, Policy } from "../runner/ports.ts"
import type { Endpoint } from "./endpoint.ts"
import type { Tool } from "./tool.ts"

/** What stands behind a tool: code that performs the call, or a policy whose child session answers it with the
 * part of the caller's permissions it wants. */
export type Body = Readonly<{ handler: Handler }> | Readonly<{ policy: Policy; wants: readonly Address[] }>

/** A code body's result is checked against a declared `output_schema`. A result that breaks it becomes a `failed` one
 * that names the reason and keeps the result it refused, so nothing the handler produced is lost. */
const enforced = (tool: Tool, handler: Handler): Handler => tool.outputSchema === undefined ? handler : {
  readOnly: handler.readOnly,
  destructive: handler.destructive,
  idempotent: handler.idempotent,
  handle: async call => {
    const output = await handler.handle(call)
    const address = output.value
    if (output.status !== "completed" || address === undefined) return output
    const value = output.blocks?.find(block => block.address.equals(address)) ?? call.read(address)
    const reason = value === undefined ? "the result stands nowhere" : tool.refuseResult(value)
    if (reason === undefined) return output
    const error = new Block(canonicalBytes(value === undefined ? { error: reason } : { error: reason, result: address.toString() }), value === undefined ? [] : [address])
    return { status: "failed", value: error.address, blocks: [...(value === undefined ? [] : output.blocks ?? []), error], ...(output.usage === undefined ? {} : { usage: output.usage }) }
  },
}

/** The components a machine is assembled from, by the address of what identifies them: a tool by its
 * definition, a model by its endpoint. It is the runner's `Components` port: a call target resolves to its body, and
 * a tool's definition checks every argument at admission. */
export class Registry implements Components {
  readonly #callees = new Map<string, Callee>()
  readonly #blocks: Block[] = []

  add(tool: Tool, body: Body): Address {
    const admit = (argument: Block): string | undefined => tool.refuseArgument(argument)
    this.#put(tool.block, "handler" in body ? { admit, handler: enforced(tool, body.handler) } : { admit, policy: body.policy, wants: body.wants })
    return tool.address
  }

  /** A model answers the routines that run on it. Its argument is a context, which its adapter reads. */
  addModel(endpoint: Endpoint, handler: Handler): Address {
    this.#put(endpoint.block, { handler })
    return endpoint.address
  }

  /** A handler as registered; a policy with everything its session may reach, since permissions only narrow down
   * the session tree and a session must be given at once what its whole subtree will call. */
  resolve(target: Address): Callee | undefined {
    const callee = this.#callees.get(target.toString())
    return callee === undefined || !("policy" in callee) ? callee : { ...callee, wants: this.reach(target) }
  }

  /** Everything a session answering this target may call: what its policy wants and, through each policy it may call,
   * what that one wants in turn. */
  reach(target: Address): readonly Address[] {
    const reached = new Map<string, Address>()
    const visit = (at: Address): void => {
      const callee = this.#callees.get(at.toString())
      if (callee === undefined || !("policy" in callee)) return
      for (const wanted of callee.wants) {
        if (reached.has(wanted.toString())) continue
        reached.set(wanted.toString(), wanted)
        visit(wanted)
      }
    }
    visit(target)
    return [...reached.values()]
  }

  /** Every identifying block: calls and permissions name them, so they stand in the history first. */
  blocks(): readonly Block[] {
    return [...this.#blocks]
  }

  #put(block: Block, callee: Callee): void {
    if ("handler" in callee && callee.handler.readOnly && callee.handler.destructive) throw new Error(`component ${block.address} declares a read-only handler that is destructive`)
    const key = block.address.toString()
    if (this.#callees.has(key)) throw new Error(`component ${key} already has a body`)
    this.#callees.set(key, callee)
    this.#blocks.push(block)
  }
}
