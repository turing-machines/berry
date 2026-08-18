import type { Content, HeadId } from "../tape/block.ts"
import { draftOf } from "../tape/block.ts"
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

  /** Deliver an input — the write is the activation (§6). */
  deliver(to: HeadId, content: Content | string): void {
    const parts: Content = typeof content === "string" ? [{ kind: "text", text: content }] : content
    const state = this.machine.headOf(to)
    if (state === undefined) throw new Error(`port: unknown head ${to}`)
    if (state.status !== "open") throw new Error(`port: ${to} is closed — the trace stays readable but takes no input`)
    this.machine.commit([draftOf(to, { kind: "input", content: parts }, "world")])
  }

  /** Power on the first head: the root boot has no base — its fold floor is
   * its own boot block. */
  boot(name: HeadId, opening?: string): void {
    if (this.machine.headOf(name) !== undefined) {
      throw new Error(`port: head ${name} exists — restart does not exist; send to it, close it, or boot a new name`)
    }
    const drafts = [draftOf(name, { kind: "boot", bindings: {}, config: {} }, "world")]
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
