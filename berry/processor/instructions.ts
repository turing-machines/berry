import type { Hash, Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Body, Content, Draft, Name, Provenance } from "../tape/block.ts"
import { contentOfBody, draftOf, idOf, plainSegment, resultOf } from "../tape/block.ts"
import type { Handler, HandlerOutcome } from "./handler.ts"
import { argsOf, faultOf, operandOf } from "./handler.ts"
import { looksAbbreviated, resolve } from "./resolve.ts"
import { isControlRegister } from "./registers.ts"
import { CLOSE } from "./chain.ts"

/**
 * The trap table (§4, §11): the machine instructions and the one
 * instruction the operator alone issues, close. The model issues a
 * service REQUEST naming an instruction; the table holds the HANDLER
 * that services it (processor/handler.ts is the ABI they all speak,
 * processor/resolve.ts the addressing law they all read through). The
 * instruction set reduces to movement, naming and privilege (§5), each
 * axis closed by exactly one word: MOVEMENT — load (read by name),
 * grep (read by content), put (write a value; store-at-an-address stays
 * unrepresentable); NAMING — bind (the register file's one write word),
 * compact (the cursor's one write bind cannot express: the model sees
 * no chain addresses, so "here" is nameable only by the handler that
 * holds the call); PRIVILEGE — mask (the one monotone narrowing).
 * Computation is an organ, never an opcode.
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
      : looksAbbreviated(value)
        ? { hint: "an abbreviated address resolves only while its prefix is unique on this tape — write more of the digest, or the full sha256: form" }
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
const bind: Handler = ({ read, scan, registers, args }) => {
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
  const bound = resolve(read, registers, value, scan)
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
const load: Handler = ({ read, scan, registers, args }) => {
  const input = argsOf(args)
  const name = input["name"]
  if (typeof name !== "string") return faultOf("load_name_invalid", { expected: "name: a bound name or a sha256:… address" })
  if (name === "tools") {
    return faultOf("register_not_a_block", {
      hint: "tools is the PSW mask — a list of instruction names, standing in your registers region; it has no address to load",
    })
  }
  const target = resolve(read, registers, name, scan)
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

/** put: write a VALUE — the medium's own write (append-returning-address)
 * in the author's hand at last: every port and handler could write a
 * quiet stored record, the model alone had no road (a machine without a
 * computer device could author nothing reusable). The record wears model
 * provenance and activates nothing; identical values collapse (§2.1).
 * The address rides the result as a json string, never a typed part —
 * the result commits before the appends, and a typed edge may only
 * point into the past. Store AT an address stays unrepresentable (§5).
 *
 * Three operands, composable: `content` (a text part), `tree` (the
 * frozen tree-manifest convention, authored whole: names to resolved
 * addresses, each value also a typed block part — so the model builds
 * its own libraries and documents as trees, and REBIND IS A COMMIT:
 * a new root shares its unchanged subtrees by construction, the old
 * roots stay as the history), and `blocks` (typed references riding the
 * value — the exposure law makes them parents, so the closure carries
 * what the note cites). */
const put: Handler = ({ read, scan, registers, args }) => {
  const input = argsOf(args)
  const written = operandOf(args, "content")
  const tree = input["tree"]
  const refs = input["blocks"]
  if (written === undefined && !isJsonRecord(tree)) {
    return faultOf("content_missing", {
      expected: 'put { content: "the value" } and/or { tree: { "name.md": "address or name" } } — a quiet stored record; the result names its address',
    })
  }
  const parts: Content[number][] = []
  const carried = new Map<string, Hash>()
  if (written !== undefined) parts.push({ kind: "text", text: written })
  if (isJsonRecord(tree)) {
    const manifest: { [name: string]: string } = {}
    for (const [name, ref] of Object.entries(tree)) {
      if (!plainSegment(name)) {
        return faultOf("tree_name_invalid", { observed: name.slice(0, 80), expected: "a plain path segment — never empty, . , .. , or containing a separator" })
      }
      if (typeof ref !== "string") {
        return faultOf("tree_target_invalid", { name, expected: "an address (full or short), a bound name, or a path" })
      }
      const target = resolve(read, registers, ref, scan)
      if (target === undefined || read(target) === undefined) {
        return nameUnknown(ref, `tree.${name}: an address (full or short), a bound name, or a path to a standing record`)
      }
      manifest[name] = target as string
      carried.set(target as string, target)
    }
    parts.push({ kind: "json", value: { tree: manifest } })
  }
  if (Array.isArray(refs)) {
    for (const ref of refs) {
      if (typeof ref !== "string") return faultOf("blocks_invalid", { expected: "blocks: an array of addresses or bound names" })
      const target = resolve(read, registers, ref, scan)
      if (target === undefined || read(target) === undefined) {
        return nameUnknown(ref, "blocks: an address (full or short), a bound name, or a path to a standing record")
      }
      carried.set(target as string, target)
    }
  }
  const draft = draftOf({ kind: "data", content: [...parts, ...[...carried.values()].map((block) => ({ kind: "block" as const, block }))] }, "model")
  return {
    content: [
      {
        kind: "json",
        value: {
          stored: idOf(draft) as string,
          ...(written === undefined ? {} : { size: written.length }),
          note: "a quiet value — it activates nothing; bind a name to find it by name, grep finds it by text; a re-put under a moved name is a new version, and the old roots stay",
        },
      },
    ],
    appends: [draft],
  }
}

/** A record's searchable words, one statement for the search: text
 * speaks, json writes itself, a block part is its address. */
const wordsOf = (body: Body): string =>
  contentOfBody(body)
    .map((part) => (part.kind === "text" ? part.text : part.kind === "json" ? JSON.stringify(part.value) : (part.block as string)))
    .join("\n")

/** The listing's bounds: the default, the ceiling, and the excerpt each
 * match rides. */
const GREP_LIMIT = 8
const GREP_CAP = 20
const GREP_EXCERPT = 160

/** grep: read the tape by CONTENT — the sibling of load's read by name;
 * without it the tape is a write-only diary (a live model re-downloaded
 * from the web a page its own machine held, for want of finding it).
 * Plain case-insensitive text, deliberately not a regular expression:
 * a pathological pattern could wedge the step, and a hangable
 * instruction is unrepresentable — the machine always runs. Newest
 * first, the whole tape including behind the visibility cursor;
 * matches carry addresses, so load reads any of them whole (and bind
 * after can move the cursor back to a found chain block — the search
 * completes the window's algebra). The asking call never answers itself. */
const grep: Handler = ({ read, scan, args, call }) => {
  const input = argsOf(args)
  const written = operandOf(args, "pattern")
  if (written === undefined) {
    return faultOf("pattern_missing", { expected: 'grep { pattern: "the text to find" } — case-insensitive, the whole tape, newest first' })
  }
  const needle = written.toLowerCase()
  const limitRaw = input["limit"]
  const limit = typeof limitRaw === "number" && Number.isFinite(limitRaw) ? Math.max(1, Math.min(GREP_CAP, Math.floor(limitRaw))) : GREP_LIMIT
  const order = [...scan()]
  const matches: Json[] = []
  let matched = 0
  for (let at = order.length - 1; at >= 0; at -= 1) {
    const address = order[at] as Hash
    if (address === call) continue
    const block = read(address)
    if (block === undefined || block.body.kind === "bytes") continue
    const text = wordsOf(block.body)
    const met = text.toLowerCase().indexOf(needle)
    if (met === -1) continue
    matched += 1
    if (matches.length < limit) {
      const start = Math.max(0, met - Math.floor((GREP_EXCERPT - needle.length) / 2))
      matches.push({ block: address as string, kind: block.body.kind, excerpt: text.slice(start, start + GREP_EXCERPT) })
    }
  }
  return {
    content: [
      {
        kind: "json",
        value: {
          pattern: written,
          matched,
          matches,
          ...(matched === 0
            ? { hint: "no record's text matches — the search is plain case-insensitive text over every record, newest first; try a shorter pattern" }
            : { note: "load a block address to read it whole" }),
        },
      },
    ],
  }
}

/** compact: the window's own instruction (§9's compaction-with-snapshot,
 * the era's context compaction) — the visibility cursor moves to the
 * chain block BEFORE this very call, so this turn — the carry-over the
 * model wrote beside the call — becomes the base of the fresh window and
 * everything older leaves sight. The cut lands on a chain block the next
 * compile meets, by construction: the one safe cut point, which the
 * model itself could never name (it sees no chain addresses — Wheeler's
 * jump was a convention until the dropped ritual hardened into call).
 * The tape keeps everything: load reaches behind the cursor, grep finds
 * it, and bind after to a found chain block widens the window again. */
const compact: Handler = ({ read, call }) => {
  const output = read(call)
  const previous = output?.parents.find((parent) => {
    const held = read(parent)
    return held?.body.kind === "output" || held?.body.kind === "result"
  })
  return {
    content: [
      {
        kind: "json",
        value: {
          ...(previous === undefined ? { compacted: null } : { compacted: previous as string }),
          note: "the window now begins at this turn — the words beside this call are its base; the tape keeps everything (grep finds it, load by address reaches behind the cursor)",
        },
      },
    ],
    writes: [{ name: "after", block: previous ?? null }],
  }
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
  put: {
    description:
      "Write a VALUE onto the tape — a quiet stored record for your reusable material: a routine, a note, a document, a whole TREE. It activates nothing; the result names its address — bind a name to it (grep finds it by text). content: the text. tree: author a directory in one move — { \"a.md\": \"address or name\" }: each value resolves (short addresses work) and the tree walks by path (bind lib → load lib/a.md). REBIND IS A COMMIT: a new root shares unchanged subtrees, old roots stay as history. blocks: addresses this value cites — they ride its closure. Identical values collapse; there is no store at an address for anyone.",
    parameters: {
      type: "object",
      properties: {
        content: { type: "string", description: "the value's text" },
        tree: { type: "object", description: 'a directory: { "name.md": "address, short address, or bound name" }' },
        blocks: { type: "array", items: { type: "string" }, description: "addresses or names this value cites — carried in its closure" },
      },
    },
  },
  grep: {
    description:
      "Search the whole tape by text — the read by content beside load's read by name: every record ever written is findable, including behind your visibility cursor. Plain case-insensitive text (not a regular expression), newest matches first, each with its address and an excerpt — load an address to read the record whole. limit caps the listing (default 8, max 20).",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "the text to find, case-insensitive" },
        limit: { type: "number", description: "most matches to list (default 8, max 20)" },
      },
      required: ["pattern"],
    },
  },
  compact: {
    description:
      "Compact your window: your visibility cursor moves to THIS very turn — everything older leaves your sight, and the text you write BESIDE this call becomes the base of the fresh window, so write your carry-over summary in this same turn — and CITE the key records in it ([id]), so everything dropped stays one load away: the summary is an index page, and the cut loses nothing. The tape keeps everything: grep finds it, load by address reaches behind the cursor, and bind after to a found chain block widens the window again. Use it when your window grows heavy with settled work.",
    parameters: { type: "object", properties: {} },
  },
}

/** The model's table holds no close: a program EXITS (idling returns it to
 * its caller — the monitor's road) and never shuts the machine down —
 * LPSW was privileged for the same reason. Closing is the operator's
 * port act (§8); the terminal pair's composer (closeDrafts) stands
 * above, unchanged, because the §3 record law does not move. */
export const TRAP_TABLE: Readonly<{ [tool: string]: Handler }> = { bind, mask, load, put, grep, compact }
