import type { ToolName } from "../core/names.ts"
import type { SystoolContract } from "../aci/contract.ts"
import type { Capabilities } from "./types.ts"
import type { SystoolDef } from "./systools/shared.ts"
import { readDef } from "./systools/read.ts"
import { refDef } from "./systools/ref.ts"
import { bindDef } from "./systools/bind.ts"
import { runDef } from "./systools/run.ts"
import { execDef } from "./systools/exec.ts"
import { sendDef } from "./systools/send.ts"
import { stdinDef } from "./systools/stdin.ts"
import { closeDef } from "./systools/close.ts"
import { stopDef } from "./systools/stop.ts"

/**
 * SystoolTable (§13): Machine's immutable map from ToolName to one
 * contract-handler pair — a dispatch table, not a discovery collection.
 * Declaration and dispatch resolve the same entry; there is no parallel
 * name-to-handler table. Each entry declares any required external
 * capability, and the projected table is always intersected with the
 * capabilities composition supplies (§10).
 */
const DEFS: readonly SystoolDef[] = [
  readDef,
  refDef,
  bindDef,
  runDef,
  execDef,
  sendDef,
  stdinDef,
  closeDef,
  stopDef,
]

export class SystoolTable {
  private readonly defs = new Map<ToolName, SystoolDef>()
  private readonly granted: readonly SystoolContract[]

  constructor(capabilities: Capabilities) {
    const granted: SystoolContract[] = []
    for (const def of DEFS) {
      if (def.contract.capability === "computer" && !capabilities.computer) continue
      this.defs.set(def.contract.name, def)
      granted.push(def.contract)
    }
    this.granted = granted
  }

  /** Capability-filtered contracts for ACI context composition (§13). */
  contracts(): readonly SystoolContract[] {
    return this.granted
  }

  get(name: ToolName): SystoolDef | undefined {
    return this.defs.get(name)
  }
}
