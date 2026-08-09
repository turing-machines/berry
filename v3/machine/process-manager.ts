import { fault } from "../core/fault.ts"
import type { Bytes } from "../core/codec.ts"
import type { HeadName } from "../core/names.ts"
import { type ProcessId, decodeProcessId } from "../core/process.ts"
import type { Computer } from "../ports/computer.ts"
import type { ProcessBridge } from "../ports/process-bridge.ts"
import { ProcessSession, type SessionSink } from "./process-session.ts"

/**
 * ProcessManager (§14): owns the active ProcessId registry. The private
 * active-session map is ephemeral owned state, not an ambient lookup table;
 * entries follow session creation and closure. A ProcessId is never reused
 * or rebound to another process.
 */
export class ProcessManager {
  private readonly computer: Computer | undefined
  private readonly active = new Map<ProcessId, ProcessSession>()

  constructor(computer: Computer | undefined) {
    this.computer = computer
  }

  async launch(
    id: ProcessId,
    program: Bytes,
    args: readonly string[],
    bridge: ProcessBridge | undefined,
    sink: SessionSink,
  ): Promise<ProcessSession> {
    if (this.computer === undefined) {
      throw fault("capability_missing", { capability: "computer" })
    }
    if (this.active.has(id)) {
      throw fault("process_id_active", { process: id })
    }
    // The session lifetime signal, not the invoking Step signal, reaches
    // Computer.exec (§7).
    const lifetime = new AbortController()
    const process = await this.computer.exec(id, program, args, lifetime.signal)
    const session = new ProcessSession(id, process, bridge, sink)
    this.active.set(id, session)
    void session.done.finally(() => {
      this.active.delete(id)
    })
    return session
  }

  session(id: ProcessId): ProcessSession | undefined {
    return this.active.get(id)
  }

  requireSession(id: ProcessId): ProcessSession {
    const session = this.active.get(id)
    if (session === undefined) {
      throw fault("process_not_active", {
        process: id,
        detail: "the ProcessId is unavailable after its exit or lost record commits",
      })
    }
    return session
  }

  /** A Head with an active persistent ProcessSession cannot close (§4). */
  hasActiveFor(head: HeadName): boolean {
    for (const id of this.active.keys()) {
      if (decodeProcessId(id).head === head) return true
    }
    return false
  }

  activeIds(): readonly ProcessId[] {
    return [...this.active.keys()]
  }
}
