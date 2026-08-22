import type { Hash, Json } from "../tape/hash.ts"
import { canonicalText, isJsonRecord } from "../tape/hash.ts"
import type { Body, Content, Draft, Part, Provenance } from "../tape/block.ts"
import { contentOfBody, draftOf, idOf, plainSegment, resultOf, textOfBody } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Handler, ToolDefinition } from "./handler.ts"
import { argsOf, faultOf, operandOf } from "./handler.ts"
import { MASK, isControlRegister } from "./registers.ts"
import { referenceOf, resolve } from "./resolve.ts"
import { walkWindow } from "./chain.ts"

/**
 * THE ISA — a closed set (§8). A word enters only if it is inexpressible
 * (a) as a composition of register writes and the medium's ports, (b) as
 * a tool of the world, (c) as a program of the upper floor. Inside a word
 * there is no choice, and a word cannot hang.
 *
 *   bind     one write: name := address (control or global)       naming
 *   mask     tools := a subset of the current (down only)         privilege
 *   load     zero writes: a read by name into the window          movement (the read port)
 *   grep     zero writes: a read by content                       movement (the scan port)
 *   put      zero writes: a value, model-authored, into the medium movement (append through the step)
 *   compact  one write: base := the block before the call         the frame header
 *
 * `compact` is the one write of `base` the model cannot spell through
 * bind: the address "the block before this very call" is invisible to it
 * as it writes. Every other movement of `base` is `bind base <id>` — a
 * rewind is direct addressing; offsets never enter the basis.
 *
 * The table's seventh word is `close`, the terminal: the fold reads a
 * cleanly answered close pair as the chain's end, so the word must exist
 * in the table; but ending is the operator's act, never the model's, and
 * the composition masks it off the model's declared set — it is not among
 * the six declarations below. The fold's word, not the model's.
 *
 * A handler reads and returns; the step applies. Every refusal is the one
 * envelope, faultOf.
 */

const NAME_HINT = "a bound name, a control register (system, model, base), an address, an abbreviated id of eight hex or more, or a path such as disk/routines/x.md"

/** The one refusal of an operand that resolves to nothing — the fix
 * differs by the operand's shape: a path through a tree fails at a
 * segment, a bare name at the table. */
const nameUnknown = (observed: string, detail: Readonly<{ [key: string]: Json }> = {}) =>
  faultOf("name_unknown", {
    observed: observed.slice(0, 80),
    expected: NAME_HINT,
    hint: observed.includes("/")
      ? "a path through a tree resolves its first segment by name and walks the manifests below it — a segment missing from its directory's manifest resolves to nothing; load the directory to see its names"
      : "load a bound root (disk) to see what stands, or grep the tape for the words",
    ...detail,
  })

// --- bind ------------------------------------------------------------------

const bind: Handler = ({ read, scan, registers, args }) => {
  const operands = argsOf(args)
  const name = operandOf(args, "name")
  if (name === undefined || name === "") {
    return faultOf("name_missing", { expected: "bind { name, value } — the register or binding to write; value resolves (" + NAME_HINT + "); null unbinds" })
  }
  if (name === MASK) return faultOf("mask_not_bindable", { hint: "the mask has its own instruction — mask { tools: [...] } narrows it" })
  if (!("value" in operands)) return faultOf("value_missing", { expected: "value: " + NAME_HINT + " — or null to unbind " + name })
  const value = operands["value"]
  if (value === null) return { content: [{ kind: "json", value: { unbound: name } }], writes: [{ name, block: null }] }
  const block = resolve(read, registers, value, scan)
  if (block === undefined) return nameUnknown(String(value))
  return { content: [{ kind: "json", value: { bound: name, block: block as string } }, { kind: "block", block }], writes: [{ name, block }] }
}

// --- mask ------------------------------------------------------------------

const mask: Handler = ({ registers, args }) => {
  const wanted = argsOf(args)["tools"]
  if (!Array.isArray(wanted) || wanted.length === 0 || !wanted.every((held) => typeof held === "string" && held !== "")) {
    return faultOf("tools_missing", { expected: 'mask { tools: ["bind", ...] } — the names that stay callable; the mask only ever narrows' })
  }
  const names = [...new Set(wanted as readonly string[])]
  const standing = registers.tools
  // the one monotone write: the intersection with what stands
  const narrowed = standing === undefined ? names : names.filter((name) => standing.includes(name))
  if (!narrowed.includes("bind")) {
    return faultOf("mask_loses_bind", { observed: narrowed, hint: "a mask keeps bind — the machine can always move its own bindings; lockout is unrepresentable" })
  }
  return { content: [{ kind: "json", value: { masked: narrowed } }], writes: [{ name: MASK, tools: narrowed }] }
}

// --- load ------------------------------------------------------------------

const load: Handler = ({ read, scan, registers, args }) => {
  const name = operandOf(args, "name")
  if (name === undefined || name.trim() === "") return faultOf("name_missing", { expected: "load { name } — " + NAME_HINT })
  const block = resolve(read, registers, name, scan)
  if (block === undefined) {
    return isControlRegister(name.trim()) ? faultOf("register_unset", { register: name.trim(), hint: `bind ${name.trim()} first` }) : nameUnknown(name)
  }
  const held = read(block)
  if (held === undefined) return faultOf("block_unknown", { observed: block as string, hint: "the address resolves but no record answers it here — behind the watermark, or never written on this tape" })
  const body = held.body
  const lead: { [key: string]: Json } = { loaded: block as string, kind: body.kind, parents: held.parents as unknown as Json }
  if (body.kind === "bytes") Object.assign(lead, { blob: body.blob as string, mediaType: body.mediaType, size: body.size })
  return { content: [{ kind: "json", value: lead }, ...contentOfBody(body)] }
}

// --- put -------------------------------------------------------------------

const put: Handler = ({ read, scan, registers, args }) => {
  const operands = argsOf(args)
  const text = typeof args === "string" ? args : operands["content"]
  const json = operands["json"]
  const blocks = operands["blocks"]
  const parts: Part[] = []
  if (text !== undefined && typeof text !== "string") return faultOf("content_invalid", { expected: "content: the text to store" })
  if (typeof text === "string" && text !== "") parts.push({ kind: "text", text })
  const typed: Hash[] = []
  if (json !== undefined) {
    const record = isJsonRecord(json) ? json : undefined
    const tree = record?.["tree"]
    if (record !== undefined && isJsonRecord(tree)) {
      // the tree manifest convention: every target resolves to its full address and rides as a typed part
      const manifest: { [name: string]: string } = {}
      for (const [child, target] of Object.entries(tree)) {
        if (!plainSegment(child)) return faultOf("tree_name_invalid", { observed: child.slice(0, 80), expected: "single path segments — never empty, '.', '..', or containing a separator" })
        const address = resolve(read, registers, target, scan)
        if (address === undefined) return nameUnknown(String(target), { at: child })
        manifest[child] = address as string
        typed.push(address)
      }
      parts.push({ kind: "json", value: { ...record, tree: manifest } })
    } else {
      parts.push({ kind: "json", value: json })
    }
  }
  if (blocks !== undefined) {
    if (!Array.isArray(blocks) || !blocks.every((held) => typeof held === "string")) {
      return faultOf("blocks_invalid", { expected: 'blocks: ["disk/workspace/x", "sha256:…"] — names, paths or addresses of stored records' })
    }
    for (const written of blocks as readonly string[]) {
      const address = resolve(read, registers, written, scan)
      if (address === undefined) return nameUnknown(written)
      typed.push(address)
    }
  }
  for (const block of new Set(typed)) parts.push({ kind: "block", block })
  if (parts.length === 0) return faultOf("value_missing", { expected: "put { content?, json?, blocks? } — at least one value part: text, a json value, or typed references" })
  const draft = draftOf({ kind: "data", content: parts }, "model")
  return { content: [{ kind: "json", value: { put: idOf(draft) as string } }], appends: [draft] }
}

// --- grep ------------------------------------------------------------------

/** The most matches one answer carries; the answer says when more stand. */
const MATCHES = 20
const EXCERPT = 60
const MARKS = /\p{M}/gu

/** The folding: NFKD, marks stripped, lowercase — case- and
 * diacritic-insensitive in any script; with the map from folded code
 * units back into the original, so the excerpt quotes the record's own
 * words. Deliberately a plain substring: a hangable pattern would wedge
 * the step. */
const foldText = (text: string): Readonly<{ folded: string; offsets: readonly number[] }> => {
  let folded = ""
  const offsets: number[] = []
  let at = 0
  for (const char of text) {
    const held = char.normalize("NFKD").replace(MARKS, "").toLowerCase()
    for (let unit = 0; unit < held.length; unit += 1) offsets.push(at)
    folded += held
    at += char.length
  }
  offsets.push(text.length)
  return { folded, offsets }
}

/** A record's words: its text parts and the canonical text of its json
 * parts — what a reader could have read off it. */
const wordsOf = (body: Body): string =>
  contentOfBody(body)
    .flatMap((part) => (part.kind === "text" ? [part.text] : part.kind === "json" ? [canonicalText(part.value)] : []))
    .join("\n")

const excerptOf = (text: string, offsets: readonly number[], from: number, length: number): string => {
  const start = offsets[from] ?? 0
  const end = offsets[from + length] ?? text.length
  const lead = Math.max(0, start - EXCERPT)
  const tail = Math.min(text.length, end + EXCERPT)
  return `${lead > 0 ? "…" : ""}${text.slice(lead, tail).replace(/\s+/g, " ")}${tail < text.length ? "…" : ""}`
}

const grep: Handler = ({ read, scan, args, call }) => {
  const query = operandOf(args, "query")?.trim()
  if (query === undefined || query === "") return faultOf("query_missing", { expected: "grep { query } — plain words, folded case- and diacritic-insensitively; not a regular expression" })
  const needle = foldText(query).folded
  // the asking call and the inputs its turn drew never answer themselves
  const asked = read(call)
  const excluded = new Set<Hash>([call, ...(asked?.parents.filter((parent) => read(parent)?.body.kind === "input") ?? [])])
  const matches: Json[] = []
  const order = scan()
  let more = false
  for (let at = order.length - 1; at >= 0; at -= 1) {
    const hash = order[at] as Hash
    if (excluded.has(hash)) continue
    const block = read(hash)
    if (block === undefined) continue
    const text = wordsOf(block.body)
    if (text === "") continue
    const { folded, offsets } = foldText(text)
    const found = folded.indexOf(needle)
    if (found < 0) continue
    if (matches.length === MATCHES) {
      more = true
      break
    }
    matches.push({ address: hash as string, kind: block.body.kind, excerpt: excerptOf(text, offsets, found, needle.length) })
  }
  return { content: [{ kind: "json", value: { query, matches, ...(more ? { more: true } : {}) } }] }
}

// --- compact ---------------------------------------------------------------

const compact: Handler = ({ read, call }) => {
  const walk = walkWindow(read, call)
  const own = walk.next()
  const spoken = own.done === true ? "" : textOfBody(own.value.block.body).trim()
  if (spoken === "") {
    return faultOf("carry_over_missing", {
      expected: "the carry-over summary as this turn's words beside the call, with bracketed addresses for its key records",
      hint: "the cut must speak: the compacting turn becomes the fresh window's base and everything older leaves sight",
    })
  }
  const before = walk.next()
  const base = before.done === true ? undefined : before.value.block.id
  // the result speaks in the model's own frame: "base" is the register — the
  // record BEFORE the window — and the compacting turn is the window's first page
  return {
    content: [
      { kind: "json", value: { compacted: call as string, base: base === undefined ? null : (base as string) } },
      {
        kind: "text",
        text:
          base === undefined
            ? "The cursor unbinds: this is the chain's first turn, nothing stands before it. Your window begins with this turn."
            : `The cursor moved: base now names ${referenceOf(base)}, the record before this turn — your window begins with this turn, the summary above is its first page, and everything older left sight but stays on the tape (grep finds it, load reaches it).`,
      },
    ],
    writes: [{ name: "base", block: base ?? null }],
  }
}

// --- close -----------------------------------------------------------------

const CLOSED: Content = [{ kind: "json", value: { closed: true } }]

const close: Handler = () => ({ content: CLOSED })

/** The terminal pair, composed once for whoever asks: the close trap and
 * its result, standing on the tip — ONE atomic commit, so a closed chain
 * with an unanswered call is unrepresentable. The output wears the asking
 * hand's provenance; the result, as every result, the processor's. */
export const closeDrafts = (tip: Hash | undefined, provenance: Provenance): readonly Draft[] => {
  const output = draftOf({ kind: "output", completion: { stop: "trap", content: [], call: { tool: "close", args: {} } } }, provenance, ...(tip === undefined ? [] : [tip]))
  return [output, resultOf(idOf(output), CLOSED)]
}

// --- the table and the declarations -----------------------------------------

/** The seven words: six the model's, one the fold's. */
export const TRAP_TABLE: Readonly<{ [tool: string]: Handler }> = { bind, mask, load, put, grep, compact, close }

/** The model's declared set — the six words as the wire tells them;
 * `close` is deliberately absent: the fold's word, not the model's. */
export const INSTRUCTION_TOOLS: Readonly<{ [name: string]: Omit<ToolDefinition, "name"> }> = {
  bind: {
    description:
      "Write a register — the one write word. `name` is a control register (system, model, base) or any name of your translation table; `value` is an address, a bracketed id from your window, a bound name or a path (disk/routines/x.md) — it resolves and pins; null unbinds. The result states the act. The mask is not bindable: narrow it with mask.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "the register or binding to write" },
        value: { type: ["string", "null"], description: "what it points at — an address, an id, a bound name or a path; null unbinds" },
      },
      required: ["name", "value"],
    },
  },
  mask: {
    description:
      "Narrow your instruction mask to the names that stay callable — the one monotone write: it only ever narrows, never clears a standing mask, and never loses bind.",
    parameters: {
      type: "object",
      properties: { tools: { type: "array", items: { type: "string" }, description: "the names that stay callable (bind among them)" } },
      required: ["tools"],
    },
  },
  load: {
    description:
      "Read a record into your context by name, register, address, abbreviated id or path. The result leads with { loaded, kind, parents } — full addresses — followed by the record's content. Applies nothing.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "a bound name, a control register, an address, an id of eight hex or more, or a path such as disk/routines/x.md" } },
      required: ["name"],
    },
  },
  put: {
    description:
      "Write a VALUE: a quiet stored record in your authorship, activating nothing. `content` stores text; `json` stores any JSON value — `{ tree: { name: target } }` names a directory, each target (a name, path or address) resolving into the tree manifest; `blocks` rides names, paths or addresses as typed references. At least one of them. The result names the new address; identical values collapse into one record.",
    parameters: {
      type: "object",
      properties: {
        content: { type: "string", description: "text to store" },
        json: { description: "any JSON value; { tree: { name: target } } writes a directory manifest" },
        blocks: { type: "array", items: { type: "string" }, description: "names, paths or addresses to ride as typed references" },
      },
    },
  },
  grep: {
    description:
      "Search the whole tape by plain text — case- and diacritic-insensitive, newest first, including behind your visibility cursor; nothing written is lost to you. Not a regular expression. Matches carry addresses and excerpts; load one to read it whole.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "the words to find" } },
      required: ["query"],
    },
  },
  compact: {
    description:
      "Move your visibility cursor to THIS very turn: write your carry-over summary beside the call, with bracketed addresses for its key records. It becomes the base of your fresh window, everything older leaves your sight, and the tape keeps it all (grep finds it, load reaches it). A call with no words beside it refuses.",
    parameters: { type: "object", properties: {} },
  },
}
