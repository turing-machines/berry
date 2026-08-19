import type { Hash } from "../tape/hash.ts"
import type { Block, Content, Draft } from "../tape/block.ts"
import { draftOf } from "../tape/block.ts"
import type { Processor } from "../processor/processor.ts"
import { closeDrafts } from "../processor/instructions.ts"

/**
 * A port (§8): the world writing onto the tape — in the same format the
 * machine's own traps use, so the record reads in one vocabulary whoever
 * the author was; authorship rides in provenance. Ports and the step are
 * the only writers (§12.4). Registers are not written here: power-on is
 * the machine's own power-on — a register write, not a record.
 */
/** The port's charity, spelled once: bare words are one text part. */
const partsOf = (content: Content | string): Content =>
  typeof content === "string" ? [{ kind: "text", text: content }] : content

export class Port {
  private readonly processor: Processor

  constructor(processor: Processor) {
    this.processor = processor
  }

  /** Land standing data on the tape: a data record belongs to no trace and
   * queues nowhere — inert until fetched, readable by address, referenced
   * by pins; landing twice is one block (§2.1). The address is the return. */
  place(content: Content | string): Hash {
    const block = this.land([draftOf({ kind: "data", content: partsOf(content) }, "world")])[0]
    if (block === undefined) throw new Error("port: the tape returned no address for a landed record")
    return block.id
  }

  /** Land a closure bundle: pre-composed records, leaves before roots (an
   * edge can only point at what is written). Landing is QUIET — standing
   * data activates nothing; activation stays with the input that will
   * reference the root. Idempotent: identical records collapse. */
  land(drafts: readonly Draft[]): readonly Block[] {
    return this.processor.commit(drafts)
  }

  /** Deliver an input — the write is the activation (§6); authorship rides
   * in provenance: this port admits the world, and — verified at the
   * door — its peers, whose words wear `process`: an external machine
   * spoke, and the trace says so. A record is an EVENT (§2.1): the input
   * leads with the edge of the moment it arrived at — the last queued
   * input, else the chain's tip — so the same words at two moments are
   * two events, never one collapsed block. */
  deliver(content: Content | string, author: "world" | "process" = "world"): void {
    const chain = this.processor.state().chain
    if (chain.status !== "open") {
      throw new Error("port: the machine is closed — the trace stays readable but takes no input")
    }
    const moment = chain.inputQueue[chain.inputQueue.length - 1] ?? chain.tip
    this.processor.commit([draftOf({ kind: "input", content: partsOf(content) }, author, ...(moment === undefined ? [] : [moment]))])
  }

  /** Close from the world (§8): the same atomic trap/result pair the
   * machine's own gesture leaves, composed by the one composer, wearing
   * world provenance — one close mechanism, and it is a port act (§12.4). */
  close(): void {
    const chain = this.processor.state().chain
    if (chain.status !== "open") return
    this.processor.commit(closeDrafts(chain.tip, "world"), { tip: chain.tip })
  }
}
