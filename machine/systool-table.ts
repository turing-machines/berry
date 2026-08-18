import type { JsonValue } from "../core/json.ts"
import { CLOSED_FIELD, ENQUEUED_FIELD, HEAD_FIELD, PROCESS_FIELD, SIGNATURE_FIELD, STOPPED_FIELD, WRITTEN_FIELD } from "../core/message.ts"
import type { Fault } from "../core/fault.ts"
import type { ToolName } from "../core/names.ts"
import { isSystoolName, toolNameFrom } from "../core/names.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import type { SystoolContract } from "../core/contracts.ts"
import { SYS_LOAD_CONTRACT, SYS_STORE_CONTRACT, VALUE_DESCRIPTION } from "../core/contracts.ts"
import type { ProjectedTool, ToolEntry, ToolProjection } from "../core/contracts.ts"
import type { MapEntry, MapView } from "../core/store.ts"
import { classifyKey, decodeToolDescriptor, inCanonicalKeyOrder, readStoredJson, TABLE_HELD_KEY } from "../core/store.ts"
import { readToolInputSchema, SCHEMA_MEND } from "./tool-schema.ts"

/** The Computer capability name (§19.6): a table entry declares what it
 * needs; composition exposes only entries whose requirements it supplies. */
export const COMPUTER_CAPABILITY = "computer"

/** The signing capability (§15 sys_sign): granted when composition
 * supplies signers (ports/signer.ts) — the day federation needed it,
 * the grant changed, not the design. */
export const SIGN_CAPABILITY = "sign"

/** The Machine-owned systool names (§17.5): core owns SYS_STORE/SYS_LOAD;
 * every other canonical ToolName mints here — tables, handlers and
 * dispatch key on these, never a re-typed literal. */
export const SYS_RUN = toolNameFrom("sys_run")
export const SYS_SPAWN = toolNameFrom("sys_spawn")
export const SYS_SEND = toolNameFrom("sys_send")
export const SYS_STDIN = toolNameFrom("sys_stdin")
export const SYS_CLOSE = toolNameFrom("sys_close")
export const SYS_STOP = toolNameFrom("sys_stop")
export const SYS_SIGN = toolNameFrom("sys_sign")

const MACHINE_CONTRACTS: readonly SystoolContract[] = [
  {
    name: SYS_RUN,
    description:
      'Start a new head with an EMPTY map — it holds ONLY what `map` hands it, resolved in YOUR map (you can only hand what you hold). Hand GENEROUSLY: an under-equipped head fails on what you forgot, and a handed name is a link, never a copy. The `system` entry is its standing declaration, in order — instruction LAST, closest to its conversation; a tools/* reference dereferences to that tool\'s implementation. State the objective, the expected answer shape and the boundaries in `input`. Rest is RETURN by default: the head\'s first settled pass without tool calls is its ending — the machine closes it and returns those words to you. wait: true makes rest WAIT: it sleeps between turns and serves until its own sys_close.',
    input: {
      type: "object",
      properties: {
        map: {
          type: "array",
          description:
            'the head\'s WHOLE address space — entries { key, value } or a bare "the/key" string to hand your standing name under the same word, e.g. [{ key: "system", value: ["prompts/machine", "You research one question and end with the ids that matter."] }, "tools/bash", "notes/corpus", { key: "model/config", value: { model: {...} } }]; head, window/after and map/checkpoint are the machine\'s own',
        },
        input: { type: "string", description: "optional first input: the assignment — objective, expected output shape, boundaries" },
        name: { type: "string", description: "optional durable head name" },
        wait: { type: "boolean", description: "true: rest is WAIT — the head sleeps between turns and serves; absent or false: rest is RETURN — answering ends it" },
      },
    },
    pins: ["input", "system*", "map*"],
    success: HEAD_FIELD,
    requires: null,
  },
  {
    name: SYS_SPAWN,
    description:
      "Run a program in the Computer. value carries the program itself — #! text, ONE command line (`node server.js --port 8765` spawns directly), or a pointer to stored code; args become the program's own argv. The result settles after a short launch watch: a program that dies at once lands its exit and output in the same view; a survivor keeps running — its later output and exit arrive as new input.",
    input: {
      type: "object",
      properties: {
        value: { description: `the program — #! text, ONE command line, an ELF blob, or a typed blob (a .js/.py/.sh file runs by its declared type, no #! needed); a single line IS a command run by sh from the workspace — \`node server.js --port 8765\` spawns directly, operators (&&, |, ;) and redirections work, no wrapper script ever — ${VALUE_DESCRIPTION}` },
        args: { type: "array", items: { type: "string" }, description: "program arguments — the program's own argv; a ONE-line simple command appends them via `\"$@\"`, a line with shell operators (&&, |, ;) reads them as its own $1…" },
        view: {
          type: "object",
          description:
            'provision a client-hosted ATTACH view for this program (§12.8, the ONE entrance). offer NAMES the client offer the view is reserved to — an opaque string from the ANNOUNCEMENTS region (each hosting client lists its attach offers there); only a host stating that offer can host, so the reservation, not timing, decides which client presents. The machine opens the relay and hands the program its capabilities through the environment — BERRY_VIEW_WIRE (the ws driving wire — the application-side debug/automation protocol crosses verbatim) and BERRY_VIEW_GUARD (the guard door: POST {phase: "before"|"after"} answers mutation verdicts; "after" states {attach: {live: {connected, offer, host, driver}}} — the evidence, never a claim). label captions the dock slot (an application name like "Browser" — NEVER page content: content names itself client-side; defaults to "App"); raise defaults true and is a REQUEST, never proof of presentation. Death or a stdout {"view": null} withdraws it; revival re-provisions the same offer with fresh capabilities.',
          properties: {
            transport: { const: "attach", description: "the one spawn-provisionable transport; embed and cast are the program's own stdout declaration" },
            offer: { type: "string", description: "the announced client offer this view is reserved to — read it from the ANNOUNCEMENTS region" },
            label: { type: "string", description: "the dock slot's caption — an application name, never page content" },
            raise: { type: "boolean", description: "ask the glass to open the pane once per published address (default true) — a request, not presentation" },
          },
          required: ["transport", "offer"],
          additionalProperties: false,
        },
      },
      required: ["value"],
    },
    pins: ["block"],
    success: PROCESS_FIELD,
    requires: COMPUTER_CAPABILITY,
  },
  {
    name: SYS_SEND,
    description:
      "Hand WORK to another head — a task to delegate, an outcome to report, a question only that head can answer; the receiver sees your head name. WORDS ARE THE SPEAKER'S OWN: speech is never sent — how to greet, phrase or reply to your own interlocutor you decide alone, asking nobody; and when an ask arrives, answer it with the outcome in your own words, never a script or stage direction for the asker to perform. ANSWERING NEEDS NO SEND: when you owe an answer, write it and rest — the machine delivers your resting words to the asker automatically, like a function's return value. Call sys_send only to START an exchange (an ask — the answer returns the same way) or to note something EARLY while you keep working. The ROLE decides the reply default: a send to a head whose ask you have not yet answered goes one-way; any other send awaits an answer; set reply explicitly to override. value carries literal text; forward an existing block only by an id COPIED from the record, never spelled from memory.",
    input: {
      type: "object",
      properties: {
        to: { type: "string", description: 'target head name; your own caller also answers to the role address "caller"' },
        value: { description: `the delivery — ${VALUE_DESCRIPTION}` },
        reply: { type: "boolean", description: "override the role default: true awaits an answer even on an answer (a counter-question); false sends one-way even on an ask" },
      },
      required: ["to", "value"],
    },
    pins: ["block"],
    success: ENQUEUED_FIELD,
    requires: null,
  },
  {
    name: SYS_STDIN,
    description:
      'Write to a running process\'s stdin. The pipe carries exactly your bytes — nothing is appended: a line-reading program acts only on completed lines, so end a line-framed write with "\\n" (an unterminated last line sits unread in its buffer). end: true declares the LAST write: stdin closes after it, the program sees EOF and finishes on its own — the write and the end are one gesture. Without end the pipe stays open for more writes; sys_stop remains the way to end a process, not its input.',
    input: {
      type: "object",
      properties: {
        process: { type: "string", description: "the process id" },
        value: { description: `the pipe input — ${VALUE_DESCRIPTION}` },
        line: { type: "boolean", description: "true frames this write as one completed LINE: a newline is appended unless the value already ends with one — the reliable way to speak line protocols (a trailing \\n inside a value is easy to drop)" },
        end: { type: "boolean", description: "true closes stdin after this write — the program sees EOF; a program that reads stdin to the end NEEDS this on its last write" },
      },
      required: ["process", "value"],
    },
    pins: ["block"],
    success: WRITTEN_FIELD,
    requires: COMPUTER_CAPABILITY,
  },
  {
    name: SYS_CLOSE,
    description:
      "Close a head permanently. Its name never returns; queued input stays readable. Closing a spawned head delivers its last word to its caller — a one-shot head ends by closing itself.",
    input: { type: "object", properties: { head: { type: "string" } }, required: ["head"] },
    pins: [],
    success: CLOSED_FIELD,
    requires: null,
  },
  {
    name: SYS_STOP,
    description: "Stop a running process. Only the exit record proves termination.",
    input: { type: "object", properties: { process: { type: "string" } }, required: ["process"] },
    pins: [],
    success: STOPPED_FIELD,
    requires: COMPUTER_CAPABILITY,
  },
  {
    name: SYS_SIGN,
    description:
      "Sign a block with this machine's key: the signature attests the pinned block and, through its parents, everything beneath it — one signature over a root seals its whole closure. The success field carries { over, alg, key, sig }: content any machine can verify, no shared platform needed; key is this machine's public identity.",
    input: {
      type: "object",
      properties: {
        value: { description: `the signed content — ${VALUE_DESCRIPTION}` },
        signer: { type: "string", description: "optional composition key name; absent names the machine's identity key" },
      },
      required: ["value"],
    },
    pins: ["block"],
    success: SIGNATURE_FIELD,
    requires: SIGN_CAPABILITY,
  },
]

/** §17.3: the one complete contract list — admission's pin coherence,
 * the boundary set and the table build all read it; no second copy of a
 * contract fact exists anywhere. */
export const SYSTOOL_CONTRACTS: readonly SystoolContract[] = [SYS_STORE_CONTRACT, SYS_LOAD_CONTRACT, ...MACHINE_CONTRACTS]

/** §14.9/§15.1: the exact success field is the contract's — the ONE
 * lookup dispatch and recovery render results through, so a handler
 * cannot answer another field by construction. */
const SUCCESS_FIELDS: ReadonlyMap<string, string> = new Map(SYSTOOL_CONTRACTS.map((c) => [c.name as string, c.success]))

export const successFieldOf = (tool: ToolName): string | undefined => SUCCESS_FIELDS.get(tool as string)

/** §14.15/§15.6/§15.8: the systools whose operation crosses the
 * Computer boundary — between effect and result the effect is unknown,
 * so their unfinished calls settle `indeterminate`, never repeat.
 * Exactly those requiring the Computer capability: the boundary and the
 * capability are one fact, never two lists; `sys_sign` stays out by law
 * — signing crosses no external boundary, so recovery recomputes it
 * through the handler instead of recording `indeterminate` (§15). */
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
   * with no record plumbing; a dial entry on its name can only hide it
   * (`false`) or restate the default (`true`), and the clear returns to
   * the default. The rival — store-to-show, which left a booted machine
   * unable to see its own processor until boot landed a store pair per
   * systool — died here. A user entry's block is the canonical
   * descriptor (§14.1) read through the one decoder; anything else is
   * omitted with a structured fault as a deterministic context notice
   * (§14.5). Granted systools project in name order, then user tools in
   * canonical key byte order (§9.3). `read` supplies the entries'
   * blocks — the store speaks identities, projection reads content.
   */
  project(view: MapView, read: (id: BlockId) => Block | undefined): ToolProjection {
    const notices: Fault[] = []
    const hidden = new Set<ToolName>()
    const users: ProjectedTool[] = []
    // §9.1/§14.3: the HELD TABLE — standing, it is the one source:
    // the table holds EXACTLY these names, and a tool added to the
    // machine tomorrow does not leak into an attenuated head. Absent,
    // the hardware-first default stands whole. A malformed list is a
    // notice, never a silently different table.
    let held: Set<string> | undefined
    {
      const entry = view.get(TABLE_HELD_KEY)
      if (entry !== undefined) {
        const block = read(entry.block)
        const inline = block === undefined ? undefined : readStoredJson(block)
        if (Array.isArray(inline) && inline.every((name) => typeof name === "string")) held = new Set(inline as string[])
        else notices.push({ code: "table_held_malformed", detail: { key: TABLE_HELD_KEY, expected: "a JSON array of tool names", hint: `sys_store(key: "${TABLE_HELD_KEY}", value: ["sys_send", ...])` } })
      }
    }
    for (const entry of inCanonicalKeyOrder(view)) {
      const keyClass = classifyKey(entry.key)
      if (keyClass.kind === "tool-malformed") {
        notices.push({ code: "tool_key_malformed", detail: { key: entry.key } })
        continue
      }
      if (keyClass.kind !== "tool") continue
      const tool = keyClass.tool
      const block = read(entry.block)
      const inline = block === undefined ? undefined : readStoredJson(block)
      if (this.granted.has(tool)) {
        if (inline === false) hidden.add(tool)
        else if (inline === true) continue // the restated default
        else notices.push({ code: "tool_entry_malformed", detail: { key: entry.key, hint: TOOL_ENTRY_MEND } }) // §14.5
        continue
      }
      if (held !== undefined && !held.has(tool as string)) continue // outside the held table it does not exist
      const projected = this.projectUser(tool, entry, block, inline, notices)
      if (projected !== undefined) users.push({ tool, entry: projected })
    }
    const tools: ProjectedTool[] = []
    for (const [tool, contract] of [...this.granted.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (hidden.has(tool)) continue
      if (held !== undefined && !held.has(tool as string)) continue // outside the held table it does not exist
      tools.push({ tool, entry: { kind: "sys", contract } })
    }
    tools.push(...users)
    return { tools, notices }
  }

  private projectUser(tool: ToolName, entry: MapEntry, block: Block | undefined, inline: JsonValue | undefined, notices: Fault[]): ToolEntry | undefined {
    if (typeof inline === "boolean") {
      // §14.3: `false` is the dial — a deliberately hidden declaration
      // vanishes SILENTLY (an attenuated head once read one ungranted
      // notice per hidden tool per pass — standing noise for a standing
      // choice); `true` alone still teaches: exposure grants nothing.
      if (inline === true) notices.push({ code: "tool_ungranted", detail: { tool } })
      return undefined
    }
    // §14.1: the sys_* namespace is reserved — the write door refuses new
    // declarations; an already-written one heals by reading into its
    // teaching notice, never a projected tool wearing a hardware name.
    if (isSystoolName(tool)) {
      notices.push({
        code: "tool_name_reserved",
        detail: { key: entry.key, hint: "the sys_* namespace is machine firmware; re-store the declaration under another name" },
      })
      return undefined
    }
    if (block !== undefined) {
      try {
        const descriptor = decodeToolDescriptor(block)
        return projectSchema(entry.key, descriptor.value, descriptor.body, notices)
      } catch {
        // falls to the teaching notice below (§14.5)
      }
    }
    notices.push({ code: "tool_entry_malformed", detail: { key: entry.key, hint: TOOL_ENTRY_MEND } }) // §14.5
    return undefined
  }
}

/** §14.5: the notice teaches the lawful shape — a code alone left a live
 * machine ignoring it twice while its dead tool stayed invisible. */
const TOOL_ENTRY_MEND =
  "a user tool projects only from its canonical descriptor block — re-store the key with the descriptor object as value; its body carries the implementation"

/**
 * §17 Priors at the projection door: an already-written descriptor's
 * input schema reads through the same enumerated coercions the write
 * door stores canonically — the live tape whose stored descriptor carried
 * `required: {"item": "query"}` and `additionalProperties: "false"`
 * heals by reading alone, zero migration. What stays beyond reading
 * projects nothing but its teaching notice (§14.5): the provider must
 * never receive a schema the machine cannot vouch for.
 */
const projectSchema = (
  key: MapEntry["key"],
  descriptor: Readonly<{ [k: string]: JsonValue }>,
  block: BlockId,
  notices: Fault[],
): ToolEntry | undefined => {
  if (descriptor["input"] === undefined) return { kind: "user", descriptor, block }
  const read = readToolInputSchema(descriptor["input"] as JsonValue)
  if (read.defects.length > 0) {
    notices.push({ code: "tool_schema_invalid", detail: { key, defects: read.defects as unknown as JsonValue, hint: SCHEMA_MEND } })
    return undefined
  }
  if (read.readings.length === 0) return { kind: "user", descriptor, block }
  return { kind: "user", descriptor: { ...descriptor, input: read.schema }, block }
}
