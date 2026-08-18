import type { Hash } from "../tape/hash.ts"
import type { Block, BootConfig, Content, Draft, HeadId, Provenance } from "../tape/block.ts"
import { SEED_HEAD, draftOf, reservedHead } from "../tape/block.ts"
import type { Machine } from "../machine/machine.ts"

/**
 * A port (§8): the world writing onto the tape — in the same format the
 * machine's own traps use, so the record reads in one vocabulary whoever
 * the author was; authorship rides in provenance. Ports and the step are
 * the only writers (§12.4).
 */
export class Port {
  private readonly machine: Machine

  constructor(machine: Machine) {
    this.machine = machine
  }

  /** Land standing data on the tape: a record on a never-booted head
   * belongs to no trace and queues nowhere — readable by address,
   * referenced by pins; landing twice is one block (§2.1). The address is
   * the return. */
  place(content: Content | string): Hash {
    const parts: Content = typeof content === "string" ? [{ kind: "text", text: content }] : content
    const block = this.land([draftOf(SEED_HEAD, { kind: "input", content: parts }, "world")])[0]
    if (block === undefined) throw new Error("port: the tape returned no address for a landed record")
    return block.id
  }

  /** Land a closure bundle: pre-composed records, leaves before roots (an
   * edge can only point at what is written). Landing is QUIET — standing
   * data activates nothing; activation stays with the input that will
   * reference the root. Idempotent: identical records collapse. */
  land(drafts: readonly Draft[]): readonly Block[] {
    return this.machine.commit(drafts)
  }

  /** Deliver an input — the write is the activation (§6). Provenance
   * records what the admitting port knew: the world by default, "process"
   * when a program over the tape speaks. */
  deliver(to: HeadId, content: Content | string, provenance: Provenance = "world"): void {
    const parts: Content = typeof content === "string" ? [{ kind: "text", text: content }] : content
    const state = this.machine.headOf(to)
    if (state === undefined) throw new Error(`port: unknown head ${to}`)
    if (state.status !== "open") throw new Error(`port: ${to} is closed — the trace stays readable but takes no input`)
    this.machine.commit([draftOf(to, { kind: "input", content: parts }, provenance)])
  }

  /** Power on the first head: the root boot has no base — its fold floor is
   * its own boot block. Power-on takes operands (§7): the world hands the
   * whole table; the one parent rule lays its pins into the closure. */
  boot(
    name: HeadId,
    opening?: string,
    table?: Readonly<{ bindings?: Readonly<{ [name: string]: Hash }>; config?: BootConfig }>,
  ): void {
    if (reservedHead(name)) {
      throw new Error(`port: ${name} is a reserved namespace — standing data lives there; pick another name`)
    }
    if (this.machine.headOf(name) !== undefined) {
      throw new Error(`port: head ${name} exists — restart does not exist; send to it, close it, or boot a new name`)
    }
    const drafts = [
      draftOf(
        name,
        { kind: "boot", bindings: (table?.bindings ?? {}) as Readonly<{ [name: string]: string }>, config: table?.config ?? {} },
        "world",
      ),
    ]
    if (opening !== undefined && opening !== "") {
      drafts.push(draftOf(name, { kind: "input", content: [{ kind: "text", text: opening }] }, "world"))
    }
    this.machine.commit(drafts)
  }

  /** Close from the world: the same trap/result pair the machine's own
   * gesture leaves, wearing world provenance (§8) — one close mechanism. */
  close(head: HeadId): void {
    if (this.machine.headOf(head) === undefined) throw new Error(`port: unknown head ${head}`)
    this.machine.closeHead(head)
  }
}
