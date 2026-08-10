import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import type { ToolName } from "../core/names.ts"
import { isSystoolName, toolNameFrom } from "../core/names.ts"
import type { BlockAddress } from "../core/address.ts"
import type { SystoolContract } from "../core/contracts.ts"
import { ADDRESS_SCHEMA, SYS_BIND_CONTRACT, SYS_REF_CONTRACT } from "../core/contracts.ts"
import type { ProjectedTool, ToolEntry, ToolProjection } from "../core/contracts.ts"
import type { Binding, BindingView } from "../core/binding-view.ts"
import { classifyKey, inCanonicalKeyOrder } from "../core/binding-view.ts"
import { readToolInputSchema, SCHEMA_MEND } from "./tool-schema.ts"

const address = ADDRESS_SCHEMA

/** The Computer capability name (§19.6): a table entry declares what it
 * needs; composition exposes only entries whose requirements it supplies. */
export const COMPUTER_CAPABILITY = "computer"

/** The Machine-owned systool names (§17.5): core owns SYS_REF/SYS_BIND;
 * every other canonical ToolName mints here — tables, handlers and
 * dispatch key on these, never a re-typed literal. */
export const SYS_READ = toolNameFrom("sys_read")
export const SYS_RUN = toolNameFrom("sys_run")
export const SYS_SPAWN = toolNameFrom("sys_spawn")
export const SYS_SEND = toolNameFrom("sys_send")
export const SYS_STDIN = toolNameFrom("sys_stdin")
export const SYS_CLOSE = toolNameFrom("sys_close")
export const SYS_STOP = toolNameFrom("sys_stop")

const MACHINE_CONTRACTS: readonly SystoolContract[] = [
  {
    name: SYS_READ,
    description: "Read one block by its address.",
    input: { type: "object", properties: { address }, required: ["address"] },
    pins: ["address"],
    success: "parts",
    requires: null,
  },
  {
    name: SYS_RUN,
    description: "Start a new head: the addressed block becomes its standing prompt; input optionally addresses its first message.",
    input: {
      type: "object",
      properties: {
        address,
        input: { ...address, description: "optional: the block to send as the first input" },
        name: { type: "string", description: "optional durable head name" },
      },
      required: ["address"],
    },
    pins: ["address", "input"],
    success: "head",
    requires: null,
  },
  {
    name: SYS_SPAWN,
    description:
      "Run the addressed program in the Computer. No shell: args become the program's own argv. Omit address to run the #! script you just wrote as your message. The result confirms only the launch — output and exit arrive later as new input.",
    input: {
      type: "object",
      properties: {
        address,
        args: { type: "array", items: { type: "string" }, description: "program arguments" },
      },
    },
    pins: ["address"],
    success: "process",
    requires: COMPUTER_CAPABILITY,
  },
  {
    name: SYS_SEND,
    description: "Send a block to another head. Omit address to send the message you just wrote.",
    input: {
      type: "object",
      properties: {
        to: { type: "string", description: "target head name" },
        address,
      },
      required: ["to"],
    },
    pins: ["address"],
    success: "enqueued",
    requires: null,
  },
  {
    name: SYS_STDIN,
    description:
      "Write bytes to a running process's stdin. Omit address to write the message you just wrote. Never closes the pipe — sys_stop does.",
    input: {
      type: "object",
      properties: {
        process: { type: "string", description: "the process id" },
        address,
      },
      required: ["process"],
    },
    pins: ["address"],
    success: "written",
    requires: COMPUTER_CAPABILITY,
  },
  {
    name: SYS_CLOSE,
    description: "Close a head permanently. Its name never returns; queued input stays readable.",
    input: { type: "object", properties: { head: { type: "string" } }, required: ["head"] },
    pins: [],
    success: "closed",
    requires: null,
  },
  {
    name: SYS_STOP,
    description: "Stop a running process. Only the exit record proves termination.",
    input: { type: "object", properties: { process: { type: "string" } }, required: ["process"] },
    pins: [],
    success: "stopped",
    requires: COMPUTER_CAPABILITY,
  },
]

/** §17.3: the one complete contract list — admission's pin coherence,
 * the boundary set and the table build all read it; no second copy of a
 * contract fact exists anywhere. */
export const SYSTOOL_CONTRACTS: readonly SystoolContract[] = [SYS_REF_CONTRACT, SYS_BIND_CONTRACT, ...MACHINE_CONTRACTS]

/** §14.15d/§15.6/§15.8: the systools whose operation crosses the
 * Computer boundary — exactly those requiring the Computer capability;
 * the boundary and the capability are one fact, never two lists. */
export const BOUNDARY_TOOLS: ReadonlySet<string> = new Set(
  SYSTOOL_CONTRACTS.filter((c) => c.requires === COMPUTER_CAPABILITY).map((c) => c.name as string),
)

/**
 * SystoolTable (§17.3): Machine's immutable ToolName → contract map —
 * dispatch, not discovery. Composition supplies the capability set,
 * immutable for one Machine lifetime, so declaration and dispatch can
 * never observe different grants (§14.3). Systools never load from the
 * seed: contracts are firmware (§19.6).
 */
export class SystoolTable {
  private readonly granted: ReadonlyMap<ToolName, SystoolContract>

  private constructor(granted: ReadonlyMap<ToolName, SystoolContract>) {
    this.granted = granted
    Object.freeze(this)
  }

  static build(capabilities: ReadonlySet<string>): SystoolTable {
    const granted = new Map<ToolName, SystoolContract>()
    for (const contract of SYSTOOL_CONTRACTS) {
      if (contract.requires === null || capabilities.has(contract.requires)) {
        granted.set(contract.name, contract)
      }
    }
    return new SystoolTable(granted)
  }

  contract(tool: ToolName): SystoolContract | undefined {
    return this.granted.get(tool)
  }

  /** §19.6: does this table hold the capability — i.e. did composition
   * grant a contract requiring it? The one capability fact; never
   * derived from a single tool's presence. */
  grants(capability: string): boolean {
    for (const contract of this.granted.values()) {
      if (contract.requires === capability) return true
    }
    return false
  }

  /** The granted contracts, for construction-time coherence checks
   * (§17.3): declaration and dispatch can never observe different
   * grants. */
  contracts(): readonly SystoolContract[] {
    return [...this.granted.values()]
  }

  /**
   * §14.3: hardware first — every granted systool projects BY DEFAULT,
   * with no record plumbing; a binding on its name can only hide it
   * (`value: false`) or restate the default (`value: true`), and the
   * clear returns to the default. The rival — bind-to-show, which left a
   * booted machine unable to see its own processor until boot landed a
   * bind pair per systool — died here. User descriptors project with
   * their address; anything else is omitted with a structured fault as a
   * deterministic context notice (§14.5). Granted systools project in
   * name order, then user tools in canonical key byte order (§9.7).
   */
  project(view: BindingView): ToolProjection {
    const notices: Fault[] = []
    const hidden = new Set<ToolName>()
    const users: ProjectedTool[] = []
    for (const binding of inCanonicalKeyOrder(view)) {
      const keyClass = classifyKey(binding.key)
      if (keyClass.kind === "tool-malformed") {
        notices.push({ code: "tool_key_malformed", detail: { key: binding.key } })
        continue
      }
      if (keyClass.kind !== "tool") continue
      const tool = keyClass.tool
      if (this.granted.has(tool)) {
        if (binding.address === undefined && binding.value === false) hidden.add(tool)
        else if (binding.address === undefined && binding.value === true) continue // the restated default
        else notices.push({ code: "tool_entry_malformed", detail: { key: binding.key, mend: TOOL_ENTRY_MEND } }) // §14.5
        continue
      }
      const projected = this.projectUser(tool, binding, notices)
      if (projected !== undefined) users.push({ tool, entry: projected })
    }
    const tools: ProjectedTool[] = []
    for (const [tool, contract] of [...this.granted.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (!hidden.has(tool)) tools.push({ tool, entry: { kind: "sys", contract } })
    }
    tools.push(...users)
    return { tools, notices }
  }

  private projectUser(tool: ToolName, binding: Binding, notices: Fault[]): ToolEntry | undefined {
    if (binding.value === true && binding.address === undefined) {
      notices.push({ code: "tool_ungranted", detail: { tool } }) // §14.3: exposure grants nothing
      return undefined
    }
    // §14.1: the sys_* namespace is reserved — the write door refuses new
    // declarations; an already-written one heals by reading into its
    // teaching notice, never a projected tool wearing a hardware name.
    if (isSystoolName(tool)) {
      notices.push({
        code: "tool_name_reserved",
        detail: { key: binding.key, mend: "the sys_* namespace is machine firmware; rebind the declaration under another name" },
      })
      return undefined
    }
    if (isJsonObject(binding.value) && binding.address !== undefined) {
      const descriptor = binding.value
      const declared = descriptor["name"]
      if (declared !== undefined && declared !== (tool as string)) {
        notices.push({ code: "tool_name_conflict", detail: { key: binding.key, declared: declared as JsonValue } }) // §17 Priors 2: a differing name refuses
        return undefined
      }
      const { name: _dropped, ...rest } = descriptor // §17 Priors 2: an equal name drops
      return projectSchema(binding.key, declared !== undefined ? rest : descriptor, binding.address, notices)
    }
    notices.push({ code: "tool_entry_malformed", detail: { key: binding.key, mend: TOOL_ENTRY_MEND } }) // §14.5
    return undefined
  }
}

/** §14.5: the notice teaches the lawful shape — a code alone left a live
 * machine ignoring it twice while its dead tool stayed invisible. */
const TOOL_ENTRY_MEND =
  'a user tool projects only as a descriptor object bound WITH address; rebind with address: "code/<name>" or address: "sha256:…"'

/**
 * §17 Priors at the projection door: an already-written descriptor's
 * input schema reads through the same enumerated coercions the write
 * door stores canonically — the live tape whose stored bind carried
 * `required: {"item": "query"}` and `additionalProperties: "false"`
 * heals by reading alone, zero migration. What stays beyond reading
 * projects nothing but its teaching notice (§14.5): the provider must
 * never receive a schema the machine cannot vouch for.
 */
const projectSchema = (
  key: Binding["key"],
  descriptor: Readonly<{ [k: string]: JsonValue }>,
  address: BlockAddress,
  notices: Fault[],
): ToolEntry | undefined => {
  if (descriptor["input"] === undefined) return { kind: "user", descriptor, address }
  const read = readToolInputSchema(descriptor["input"] as JsonValue)
  if (read.defects.length > 0) {
    notices.push({ code: "tool_schema_invalid", detail: { key, defects: read.defects as unknown as JsonValue, mend: SCHEMA_MEND } })
    return undefined
  }
  if (read.readings.length === 0) return { kind: "user", descriptor, address }
  return { kind: "user", descriptor: { ...descriptor, input: read.schema }, address }
}
