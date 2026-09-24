import type { Address } from "../record/address.ts"
import { Block } from "../record/block.ts"
import { canonicalBytes } from "../record/canonical.ts"
import type { Callee, Components, Executor, Owner } from "../control/ports.ts"
import type { Contract } from "./contract.ts"

/** What stands behind a contract: code that performs the call, or an owner whose child session answers it with
 * the part of the caller's grant it wants. */
export type Body = Readonly<{ executor: Executor }> | Readonly<{ owner: Owner; wants: readonly Address[] }>

type Entry = Readonly<{ contract: Contract; callee: Callee }>

/** A code body's result is checked against a declared `output`. A result that breaks it becomes an `error`
 * that names the reason and keeps the result it refused, so nothing the executor produced is lost. */
const enforced = (contract: Contract, executor: Executor): Executor => contract.output === undefined ? executor : {
  delivery: executor.delivery,
  effect: executor.effect,
  perform: async invocation => {
    const performed = await executor.perform(invocation)
    const address = performed.value
    if (performed.outcome !== "result" || address === undefined) return performed
    const value = performed.blocks?.find(block => block.address.equals(address)) ?? invocation.read(address)
    const reason = value === undefined ? "the result stands nowhere" : contract.refuseResult(value)
    if (reason === undefined) return performed
    const error = new Block(canonicalBytes(value === undefined ? { error: reason } : { error: reason, result: address.toString() }), value === undefined ? [] : [address])
    return { outcome: "error", value: error.address, blocks: [...(value === undefined ? [] : performed.blocks ?? []), error], ...(performed.usage === undefined ? {} : { usage: performed.usage }) }
  },
}

/** The components a machine is assembled from, by contract address: control's `Components` port. A call target
 * resolves to its body, and the contract checks every argument at admission. */
export class Registry implements Components {
  readonly #entries = new Map<string, Entry>()

  add(contract: Contract, body: Body): Address {
    const key = contract.address.toString()
    if (this.#entries.has(key)) throw new Error(`contract ${contract.name} (${key}) already has a body`)
    const admit = (argument: Block): string | undefined => contract.refuseArgument(argument)
    const callee: Callee = "executor" in body ? { admit, executor: enforced(contract, body.executor) } : { admit, owner: body.owner, wants: body.wants }
    this.#entries.set(key, { contract, callee })
    return contract.address
  }

  resolve(target: Address): Callee | undefined {
    return this.#entries.get(target.toString())?.callee
  }

  contract(target: Address): Contract | undefined {
    return this.#entries.get(target.toString())?.contract
  }

  /** Every contract as a block: calls and grants name contracts, so they stand in the record first. */
  blocks(): readonly Block[] {
    return [...this.#entries.values()].map(entry => entry.contract.block)
  }
}
