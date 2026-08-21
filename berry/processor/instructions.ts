import type { Hash, Json } from "../tape/hash.ts"
import type { Content, Draft, Name, Provenance } from "../tape/block.ts"
import { contentOfBody, draftOf, idOf, resultOf } from "../tape/block.ts"
import type { Handler, HandlerOutcome } from "./handler.ts"
import { argsOf, faultOf } from "./handler.ts"
import { resolve } from "./resolve.ts"
import { isControlRegister } from "./registers.ts"
import { CLOSE } from "./chain.ts"

/**
 * The trap table (§4, §11): the machine instructions — bind, mask, load —
 * and the one instruction the operator alone issues, close. The model
 * issues a service REQUEST naming an instruction; the table holds the
 * HANDLER that services it (processor/handler.ts is the ABI they all
 * speak, processor/resolve.ts the addressing law they all read through).
 * The instruction set reduces to movement, naming and privilege (§5):
 * load (the one addressed read), bind (the register file's one write
 * word), mask (the one monotone narrowing) — computation is an organ,
 * never an opcode.
 */

/** The close pair's one content — the operator's port act speaks it;
 * the model's table holds no close. */
const CLOSED: Content = [{ kind: "json", value: { closed: true } }]

/** The one composer of a close (§3, §4, §8): the trace-ending trap and its
 * pair commit as one atomic act, whoever asked — a closed machine with an
 * unanswered call is unrepresentable. The output's address is assigned from
 * its content (an address is a function of content), so the pair names its
 * call with no second phase. */
export const closeDrafts = (tip: Hash | undefined, provenance: Provenance): readonly [Draft, Draft] => {
  const output = draftOf(
    { kind: "output", completion: { stop: "trap", content: [], call: { tool: CLOSE, args: {} } } },
    provenance,
    ...(tip === undefined ? [] : [tip]),
  )
  return [output, resultOf(idOf(output), CLOSED)]
}

/** The addressing law's refusal, stated once for bind and load — with
 * the absolute-path diagnostic bought by a live incident: a model wrote
 * /home/…/workspace/shot.png, read name_unknown, and concluded the file
 * was unreachable, when disk/workspace/shot.png stood one walk away. */
const nameUnknown = (value: string, expected: string): HandlerOutcome =>
  faultOf("name_unknown", {
    observed: value.slice(0, 80),
    expected,
    ...(value.startsWith("/")
      ? { hint: "an absolute filesystem path never resolves — a path walks from a BOUND NAME at its first segment (see your registers region), e.g. disk/workspace/…" }
      : {}),
  })

/** The attenuation law (§7), stated once: a mask is instruction names,
 * never loses `bind` (lockout is unrepresentable), and can only narrow a
 * current mask. */
const narrowMask = (value: Json, current: readonly Name[] | undefined): Readonly<{ mask?: readonly Name[]; refused?: HandlerOutcome }> => {
  if (!Array.isArray(value) || value.some((held) => typeof held !== "string")) {
    return { refused: faultOf("tools_mask_invalid", { expected: "tools: an array of instruction names" }) }
  }
  const names = value as Name[]
  if (!names.includes("bind")) {
    return {
      refused: faultOf("attenuation_monotone", {
        expected: "the mask may never remove bind — the machine can always move its own bindings",
      }),
    }
  }
  if (current !== undefined) {
    const wide = new Set(current)
    const escapees = names.filter((held) => !wide.has(held))
    if (escapees.length > 0) {
      return { refused: faultOf("attenuation_monotone", { observed: escapees, expected: "the mask can only narrow" }) }
    }
  }
  return { mask: names }
}

/** bind: write a register — a name to a block address; null unbinds. The
 * step applies the write; the recorded result states it. Narrowing `tools`
 * may never remove `bind` itself: self-lockout is unrepresentable (§7). */
const bind: Handler = ({ read, registers, args }) => {
  const input = argsOf(args)
  const name = input["name"]
  if (typeof name !== "string" || name === "") {
    return faultOf("bind_name_invalid", { expected: "name: the name to bind", observed: typeof name })
  }
  // the mask is not an address: it has its own instruction with its own
  // law — one write word covers ONE address space (control registers and names), never two laws
  if (name === "tools") {
    return faultOf("mask_not_bindable", { hint: 'the mask is not an address — narrow it with its own instruction: mask { tools: ["…"] }' })
  }
  const value = input["value"]
  if (value === null) {
    return { content: [{ kind: "json", value: { name, block: null } }], writes: [{ name, block: null }] }
  }
  if (typeof value !== "string") {
    return faultOf("bind_value_invalid", { expected: "value: a sha256:… address, or null to unbind", observed: typeof value })
  }
  const bound = resolve(read, registers, value)
  if (bound === undefined) {
    return nameUnknown(value, "a sha256:… address, a bound name, or a path through a tree (disk/system.md)")
  }
  const held = read(bound)
  if (held === undefined) {
    return faultOf("block_unknown", { observed: bound })
  }
  // the one register-specific write rule so far: the visibility cursor names a
  // CHAIN block — the window walk ends where it stands, and a data block
  // never meets the walk (the silent-unbounded-window class states
  // instead). The day control registers accrete more such rules, the write word
  // splits by the mask's own criterion; one rule is a rule, not a word.
  if (name === "after" && held.body.kind !== "output" && held.body.kind !== "result") {
    return faultOf("after_not_on_chain", {
      observed: held.body.kind,
      hint: "after is the visibility cursor: it names a block of the chain (an output or a result); a data block never meets the window walk",
    })
  }
  // the typed block part makes the bound block a parent of the recorded result:
  // the referential closure law carries the bound block into every closure by itself
  return {
    content: [{ kind: "json", value: { name, block: bound as string } }, { kind: "block", block: bound }],
    writes: [{ name, block: bound }],
  }
}

/** mask: narrow the PSW — the one monotone write (S/370 STNSM's road:
 * store-then-AND). The operand is a set of instruction names, never an
 * address — which is why the mask is its own instruction and not a bind.
 * It only ever narrows, and it never loses `bind` (§7): lockout is
 * unrepresentable; the wider mask lives with the caller. */
const mask: Handler = ({ registers, args }) => {
  const input = argsOf(args)
  const narrowed = narrowMask(input["tools"] ?? null, registers.tools)
  if (narrowed.refused !== undefined) return narrowed.refused
  return {
    content: [{ kind: "json", value: { tools: narrowed.mask as string[] } }],
    writes: [{ name: "tools", tools: narrowed.mask as readonly Name[] }],
  }
}

/** load: read a name's block into context. Applies nothing, restores nothing. */
const load: Handler = ({ read, registers, args }) => {
  const input = argsOf(args)
  const name = input["name"]
  if (typeof name !== "string") return faultOf("load_name_invalid", { expected: "name: a bound name or a sha256:… address" })
  if (name === "tools") {
    return faultOf("register_not_a_block", {
      hint: "tools is the PSW mask — a list of instruction names, standing in your registers region; it has no address to load",
    })
  }
  const target = resolve(read, registers, name)
  if (target === undefined) {
    if (isControlRegister(name)) {
      return faultOf("register_unset", { register: name, hint: `this control register holds no address; bind ${name} sets it` })
    }
    return nameUnknown(name, "a bound name, a sha256:… address, a register (system), or a path through a tree (disk/system.md)")
  }
  const block = read(target)
  if (block === undefined) return faultOf("block_unknown", { observed: target })
  if (block.body.kind === "bytes") {
    // the payload lives on the blob store; the descriptor rides the result as
    // a typed part, so the closure — and the client — carry the file
    // itself (a live model base64'd a PNG into prose for want of this
    // road, then gave up on showing it at all)
    return {
      content: [
        { kind: "json", value: { loaded: target as string, kind: "bytes", mediaType: block.body.mediaType, size: block.body.size } },
        { kind: "block", block: target },
      ],
    }
  }
  return { content: [{ kind: "json", value: { loaded: target as string, kind: block.body.kind } }, ...contentOfBody(block.body)] }
}

/** The wire projection of the machine instructions — the diagnostics live
 * BESIDE the table they project (the control law: a dialect consumes the
 * declaration, never defines it). One entry per trap table row — a drift
 * between the two tables is pinned by a test. */
export const INSTRUCTION_TOOLS: Readonly<{ [tool: string]: Readonly<{ description: string; parameters: Json }> }> = {
  bind: {
    description:
      "Bind a name to a block address; value null unbinds. One write word for the whole register file: a reserved name (system/model/after) configures the machine, any other name enters your translation table — a name follows re-bind, a sha256:… address pins forever. The recorded result IS the effect.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "the name to bind" },
        value: { type: ["string", "null"], description: "a sha256:… address or a bound name; null unbinds" },
      },
      required: ["name"],
    },
  },
  mask: {
    description:
      "Narrow your instruction mask — the one monotone write: the mask only ever narrows, never widens, never clears, and never loses bind. The wider mask lives with your caller; a masked tool does not exist for this context.",
    parameters: {
      type: "object",
      properties: {
        tools: { type: "array", items: { type: "string" }, description: "the full set of instruction names to KEEP — a subset of the current mask" },
      },
      required: ["tools"],
    },
  },
  load: {
    description:
      "Read a named or addressed block's content into this result. A path walks tree manifests: disk/system.md loads that leaf. Loading a bytes descriptor (a file, an image) pins the file into the trace — to SHOW it to the operator, write its sha256:… address in your prose after the load and it draws at that spot; never spill bytes into your words. A model that reads the medium SEES the bytes for the cycle that loaded them; afterwards only the address stands — load it again to look again. Applies nothing, restores nothing.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "a bound name, a register (system), a sha256:… address, or a path like disk/system.md" } },
      required: ["name"],
    },
  },
}

/** The model's table holds no close: a program EXITS (idling returns it to
 * its caller — the monitor's road) and never shuts the machine down —
 * LPSW was privileged for the same reason. Closing is the operator's
 * port act (§8); the terminal pair's composer (closeDrafts) stands
 * above, unchanged, because the §3 record law does not move. */
export const TRAP_TABLE: Readonly<{ [tool: string]: Handler }> = { bind, mask, load }
