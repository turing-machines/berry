import type { Hash } from "../tape/hash.ts"
import { isJsonRecord, parseAddress } from "../tape/hash.ts"
import type { Block, Body, Content, Draft } from "../tape/block.ts"
import { callsOf, contentOfBody, draftOf, idOf, recordOfContent, textOfBody } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { IdleHook, WindowSelector } from "../processor/policy.ts"
import type { Chain } from "../processor/chain.ts"
import { callOf, walkWindow } from "../processor/chain.ts"
import type { Handler } from "../processor/handler.ts"
import type { Registers, RegisterWrite } from "../processor/registers.ts"
import { argsOf, faultOf } from "../processor/handler.ts"
import { resolve } from "../processor/resolve.ts"
import type { ToolDefinition } from "../processor/handler.ts"

/**
 * The monitor (§13): programs over the tape, never atoms of the machine.
 * Its services are extracodes: entered by trap like any tool,
 * implemented as software over what the machine already gives a handler
 * (read, register writes, appends, the trap frame). A process is a
 * register image; the image lives as a stored data record, so the
 * monitor's state derives from the tape and survives power-off.
 *
 * The image is (system, after, spawn) — the declaration, visibility cursor
 * and stable context identity — plus its pending mail. The mask and the bindings deliberately stay OUTSIDE the
 * image — the mask because restoring a wider saved mask would widen it
 * (attenuation is monotone, §7); the bindings because they are the shared
 * return-register namespace: `returned` crosses the switch, which is the
 * whole point.
 */

/** The process-record convention, load-bearing like the tree manifest:
 * a stored data record whose json part carries { process: { system?,
 * after?, spawn?, mail? } } — a saved register image and the notes mailed to it
 * while suspended. Old records may carry neither optional extension;
 * both additions are tolerant. */
export type ProcessImage = Readonly<{ system?: Hash; after?: Hash; spawn?: Hash; mail?: readonly string[] }>

export const processOf = (body: Body): ProcessImage | undefined => {
  if (body.kind !== "data") return undefined
  for (const part of body.content) {
    if (part.kind !== "json" || !isJsonRecord(part.value)) continue
    const image = part.value["process"]
    if (!isJsonRecord(image)) continue
    const held = image["mail"]
    const mail = Array.isArray(held) ? held.filter((note): note is string => typeof note === "string") : []
    return {
      ...(typeof image["system"] === "string" ? { system: image["system"] as Hash } : {}),
      ...(typeof image["after"] === "string" ? { after: image["after"] as Hash } : {}),
      ...(typeof image["spawn"] === "string" ? { spawn: image["spawn"] as Hash } : {}),
      ...(mail.length === 0 ? {} : { mail }),
    }
  }
  return undefined
}

/** The convention's one diagnostic, shared by every service that reads an
 * image — identical by construction, never by discipline. */
const PROCESS_HINT = "a process record is stored data with { process: { system, after, spawn? } }"

/** The handoff field naming the caller's filed frame — written by switch,
 * read by the return program: one statement. */
const SAVED = "saved"

/** The spawn road (§13), stated once — the return program's discriminator
 * and the process table's identity: a context is named by the switch call
 * it was spawned to serve — an event assigned by the tape and never reused.
 * New images store it apart from `after`, because compaction moves
 * visibility without changing identity; old images derive it from their
 * original cursor. */
export const spawnOf = (read: BlockReader, after: Hash | undefined, stored?: Hash): Hash | undefined => {
  if (stored !== undefined) {
    const held = read(stored)
    if (held?.body.kind === "output" && callsOf(held.body.completion).some((call) => call.tool === "switch")) return stored
  }
  if (after === undefined) return undefined
  const held = read(after)
  if (held?.body.kind !== "output" || !callsOf(held.body.completion).some((call) => call.tool === "switch")) return undefined
  return after
}

/** The register writes that TAKE a context, stated once — switch and
 * the return program enter an image the same way: its system and after,
 * `caller` naming the frame just filed, `returned` the block left
 * behind (when one stands). Absence in the image unbinds the register. */
const enterWrites = (image: Readonly<{ system?: Hash; after?: Hash }>, caller: Hash, returned: Hash | undefined): readonly RegisterWrite[] => [
  { name: "system", block: image.system ?? null },
  { name: "after", block: image.after ?? null },
  { name: "caller", block: caller },
  ...(returned === undefined ? [] : [{ name: "returned", block: returned }]),
]

/** The image's record content, one statement for every author of an
 * image — the monitor's services and the operator's post alike: json for
 * the reader, typed block parts for the referential closure law (the
 * record's closure carries the declaration). Absence lives here alone:
 * the caller hands its registers as they stand. */
export const imageContent = (image: Readonly<{ system?: Hash | undefined; after?: Hash | undefined; spawn?: Hash | undefined; mail?: readonly string[] | undefined }>): Content => {
  const mail = image.mail ?? []
  return [
    {
      kind: "json",
      value: {
        process: {
          ...(image.system === undefined ? {} : { system: image.system as string }),
          ...(image.after === undefined ? {} : { after: image.after as string }),
          ...(image.spawn === undefined ? {} : { spawn: image.spawn as string }),
          ...(mail.length === 0 ? {} : { mail: [...mail] }),
        },
      },
    },
    ...(image.system === undefined ? [] : [{ kind: "block" as const, block: image.system }]),
  ]
}

/** The image as the monitor's own stored record. */
const imageDraft = (image: Parameters<typeof imageContent>[0]): Draft => draftOf({ kind: "data", content: imageContent(image) }, "monitor")

/** The tool's wire, resident with its handler — control rides the
 * code, never the partition (the workspace is content, writable by programs). */
export const SWITCH_TOOL: ToolDefinition = {
  "name": "switch",
  "description": "Switch the context — the monitor's service. With { system } it spawns a fresh context on that declaration: your window starts here, and the given input is queued as its first activation. With { to } it restores a saved process record verbatim. Either way your current process is saved as a record, and the registers on the other side hold the way back: `caller` names the saved image (switch { to: \"caller\" } returns) and `returned` names the block you left (load it to read what came before). switch { system: \"system\" } clears your window onto your own declaration — `caller` is the way back. A call is real only as a tool call — written inside prose it performs nothing. A spawned context that halts without switching back is returned to its caller by the monitor, its last words delivered.",
  "parameters": {
    "type": "object",
    "properties": {
      "system": {
        "type": "string",
        "description": "address, name or path of the declaration for a fresh context (e.g. disk/routines/research.md)"
      },
      "to": {
        "type": "string",
        "description": "address or name of a saved process record to restore"
      },
      "input": {
        "type": "string",
        "description": "the first input queued for the fresh context"
      }
    }
  }
}

/** switch: save the current process as a record, write the registers from
 * the target — spawn on a declaration ({system}) with a window starting
 * here, or restore a saved image verbatim ({to}). The pair commits as the
 * new context's first sight, so its content IS the handoff. */
export const monitorSwitch: Handler = ({ read, scan, registers, args, call }) => {
  const input = argsOf(args)
  const toRaw = typeof input["to"] === "string" ? input["to"] : undefined
  const systemRaw = typeof input["system"] === "string" ? input["system"] : undefined
  const written = toRaw ?? systemRaw
  if (written === undefined) {
    return faultOf("switch_target_missing", {
      expected: "switch { system: declaration } spawns a fresh context; switch { to: saved-process-address } restores one",
    })
  }

  // the target image — one resolve, one read, for both roads
  const target = resolve(read, registers, written, scan)
  const block = target === undefined ? undefined : read(target)
  if (target === undefined || block === undefined) {
    return faultOf("switch_target_unknown", {
      observed: written.slice(0, 80),
      expected: toRaw !== undefined ? "the address or name of a saved process record" : "the address, name or path of a declaration",
    })
  }
  let image: ProcessImage
  if (toRaw !== undefined) {
    const held = processOf(block.body)
    if (held === undefined) {
      return faultOf("process_invalid", { observed: target, hint: PROCESS_HINT })
    }
    image = held
  } else {
    image = { system: target, after: call, spawn: call } // a fresh context: its window starts at this very call
  }

  // save the caller's image verbatim — the monitor's state is a record
  const saved = imageDraft({ system: registers.system, after: registers.after, spawn: activeContextSpawn(read, { tip: call, status: "open", inputQueue: [] }) })
  const appends: Draft[] = [saved]

  // the Wheeler return by register: `returned` names the block the
  // caller stood on, `caller` names the saved image — the way back
  // lives in the ALWAYS-VISIBLE registers, never only in scrollback
  // prose (a current fact belongs to the register region)
  const writes = enterWrites(image, idOf(saved), read(call)?.parents[0])

  // activations riding the commit (§13): the restored image's mail
  // delivers the moment the process takes the machine, then the fresh
  // call's own input — one composer; each input is an event leading
  // with the predecessor before it, so order is arrival's order, and the
  // drained mail never re-saves (a fresh save writes from the
  // registers, which carry none)
  const mail = image.mail ?? []
  let predecessor = call
  const activate = (text: string): void => {
    const delivered = draftOf({ kind: "input", content: [{ kind: "text", text }] }, "monitor", predecessor)
    appends.push(delivered)
    predecessor = idOf(delivered)
  }
  for (const note of mail) activate(note)
  if (typeof input["input"] === "string" && input["input"] !== "") activate(input["input"])

  // the two roads state themselves apart: a spawn IS a first sight, a
  // restore is a resumption — a live model, restored with no new input,
  // met "the new context's first sight" and re-emitted its whole settled
  // report instead of resting
  const note =
    toRaw !== undefined
      ? "your saved context resumes where it left; your registers now hold `caller` (the image just saved — switch { to: \"caller\" } goes back) and `returned` (the block the caller stood on — load it to read what came before); with no new input to act on, conclude briefly"
      : "this reply is the new context's first sight; your registers now hold `caller` (the saved image — switch { to: \"caller\" } goes back) and `returned` (the block the caller stood on — load it to read what came before)"
  return {
    content: [
      {
        kind: "json",
        value: {
          switched: target as string,
          [SAVED]: idOf(saved) as string,
          ...(mail.length === 0 ? {} : { delivered: mail.length }),
          note,
        },
      },
    ],
    appends,
    writes,
  }
}

/**
 * The return program (§13): a CALLED context's idle returns — the pending work
 * along the Wheeler edge, performed by the machine the way OS/360's
 * end-of-task exit ran when a program fell off its end. A live model
 * dropped the return tool call two ways on one eval tape (written it as
 * prose inside a halt; announced it and halted), and each strand was
 * this class.
 *
 * The discriminator is the SPAWN road, derived from the tape's context
 * boundaries (and stored in new images independently of `after`), so
 * compaction cannot turn a called context into a base context. A base
 * context (power-on, disk) idles freely, which is what lets a coroutine
 * driver stop rallying.
 *
 * The return frame is NOT the caller register — the shared blob store may
 * lawfully move under nesting (the ping-pong rebind) — but the spawn
 * handoff's own `saved` field: the frame the spawn itself filed,
 * incorruptible on the tape. Unwinding pops frame by frame to the base
 * and terminates by construction; firing rewrites `after`, so the next
 * look sees the caller's context and a fire cannot repeat.
 */
export const monitorReturn: IdleHook = ({ read, registers, chain }) => {
  if (chain.status !== "open" || chain.tip === undefined) return undefined
  const after = activeContextSpawn(read, chain) ?? spawnOf(read, registers.after)
  if (after === undefined) return undefined
  // walk the idling segment from the tip to the spawn call — the one
  // window walk: the result that answered the call writes the caller's
  // saved frame, and the walk collects the last words on the way
  let saved: Hash | undefined
  let lastWord = ""
  for (const { block } of walkWindow(read, chain.tip, after)) {
    if (block.body.kind === "result" && block.body.call === after) {
      const value = recordOfContent(block.body.content) ?? {}
      if (typeof value[SAVED] === "string") saved = value[SAVED] as Hash
      break
    }
    if (block.body.kind === "output" && lastWord === "") lastWord = textOfBody(block.body).trim()
  }
  if (saved === undefined) return undefined
  const frame = read(saved)
  const image = frame === undefined ? undefined : processOf(frame.body)
  if (image === undefined) return undefined
  // the idling context saves too: the caller can re-enter it by name.
  // The chain names every frame the act moved — `idled` (filed) and
  // `restored` (consumed), the way a switch result names `saved` and
  // `switched` — so the process table stays a derivation off the tape,
  // never a reading of the volatile registers.
  const idled = imageDraft({ system: registers.system, after: registers.after, spawn: after })
  const delivered = draftOf(
    {
      kind: "input",
      content: [
        {
          kind: "json",
          value: {
            returned: chain.tip as string,
            idled: idOf(idled) as string,
            restored: saved as string,
            note: "the called context went idle without switching back; the monitor returned control. Its internal trajectory is outside your context; its complete last output rides this input as the return value, and `returned` names the source block. The operator's base document collapses the called context and does not treat that output as your reply: write the complete requested result in this turn, never say it is above, never merely announce completion, and never return a pointer. `caller` names the saved image (switch { to: \"caller\" } re-enters it for further work)",
          },
        },
        ...(lastWord === "" ? [] : [{ kind: "text" as const, text: lastWord }]),
      ],
    },
    "monitor",
    chain.tip,
  )
  return {
    appends: [idled, delivered],
    writes: enterWrites(image, idOf(idled), chain.tip),
  }
}

/** The post's wire, resident like the service. */
export const SEND_TOOL: ToolDefinition = {
  "name": "send",
  "description": "Mail a note into a suspended context (a saved process record). One-way: the note joins the image's mail and delivers as an input when that context is next switched in — nothing runs now, the recorded result is the ack. A name target (such as caller) follows the mailed image; a raw sha256:… address pins, and the result writes the successor to bind.",
  "parameters": {
    "type": "object",
    "properties": {
      "to": {
        "type": "string",
        "description": "a process name (such as caller) or a sha256:… address of a saved process record"
      },
      "input": {
        "type": "string",
        "description": "the note to deliver on the target's next switch-in"
      }
    },
    "required": [
      "to",
      "input"
    ]
  }
}

/** send: mail a note into a suspended process — time-sharing's post
 * (1961), one-way. The note joins the target image's mail and a SUCCESSOR
 * image commits (an address is a function of content, so mailing a process
 * assigns a new process value); delivery is the switch-in's act. A name
 * used as the target follows the successor by re-bind; a raw address
 * pins, so the result writes the successor for the sender to file. The ack
 * is the recorded result — enqueued, never answered: send activates
 * nothing, and the target reads its mail on its next slice.
 *
 * The successor's address rides the result as a json string, never a
 * typed block part: the result commits before the appends, and a typed
 * edge may only point into the past. */
export const monitorSend: Handler = ({ read, scan, registers, args }) => {
  const input = argsOf(args)
  const to = typeof input["to"] === "string" ? input["to"] : undefined
  const note = typeof input["input"] === "string" ? input["input"] : undefined
  if (to === undefined) {
    return faultOf("send_target_missing", {
      expected: 'send { to: process name or address, input: "the note" } mails a suspended context',
    })
  }
  if (note === undefined || note === "") {
    return faultOf("send_note_missing", {
      expected: "input: the note to mail — it delivers as an input when the target is next switched in",
    })
  }
  const target = resolve(read, registers, to, scan)
  const block = target === undefined ? undefined : read(target)
  if (target === undefined || block === undefined) {
    return faultOf("send_target_unknown", { observed: to.slice(0, 80), expected: "the address or name of a saved process record" })
  }
  const image = processOf(block.body)
  if (image === undefined) {
    return faultOf("process_invalid", { observed: target, hint: PROCESS_HINT })
  }
  const mailed = imageDraft({ ...image, mail: [...(image.mail ?? []), note] })
  const successor = idOf(mailed)
  const named = parseAddress(to) === undefined
  return {
    content: [
      {
        kind: "json",
        value: {
          posted: target as string,
          process: successor as string,
          mail: (image.mail?.length ?? 0) + 1,
          note: named
            ? `the note rides the image; ${to} now names the mailed process, which reads its mail when next switched in`
            : "the note rides the image at `process`; switch { to: that address } delivers it — bind a name to it to follow further mail",
        },
      },
    ],
    appends: [mailed],
    ...(named ? { writes: [{ name: to, block: successor }] } : {}),
  }
}

/** One row of the process table: a context as the operator sees it. */
export type ProcessRow = Readonly<{
  /** the saved process record — absent for the current context, whose image is the register file */
  image?: Hash
  /** the switch call this context was spawned to serve (the spawn road); absent for a base context */
  spawn?: Hash
  /** the declaration it runs on */
  system?: Hash
  state: "current" | "suspended" | "returned"
  mail: number
}>

/**
 * THE PROCESS TABLE (§13; CDC 6600's DSD, 1964; Unix's ps, 1971) — the
 * operator's display of contexts: a derivation, never a report. The truth
 * is what the services already write as their work — a switch result
 * names the frame it filed (`saved`) and the image it entered
 * (`switched`), a send result names the superseded image (`posted`) and
 * its successor (`process`), the return's input names the frame it filed
 * (`idled`) and the one it consumed (`restored`) — the chain names every
 * frame the monitor moves, so the standing images fold out of the trace
 * in tape order and no second carrier of process state exists. Images
 * are VALUES (§2.1): identical saves collapse into one record, so the
 * table is the set of re-enterable values, and identity for the eye is
 * the spawn call. Total against holes: a faulted result carries none of
 * the keys, an evicted image reads as nothing — either simply leaves no row.
 */
export const processTable = (read: BlockReader, scan: Iterable<Hash>, registers: Registers): readonly ProcessRow[] => {
  // the standing images and how each was filed, in filing order — a
  // switch-in consumes (the image becomes the register file), a send
  // supersedes (the successor inherits the filing), a return files the
  // idler and consumes the caller's frame
  const order = [...scan]
  const standing = new Map<Hash, "suspended" | "returned">()
  for (const hash of order) {
    const block = read(hash)
    if (block === undefined) continue
    if (block.body.kind === "result") {
      const tool = callOf(read, block.body.call, block.body.at ?? 0)?.tool
      if (tool !== "switch" && tool !== "send") continue
      const record = recordOfContent(block.body.content) ?? {}
      if (tool === "switch") {
        const entered = record["switched"]
        const saved = record[SAVED]
        if (typeof entered === "string") standing.delete(entered as Hash)
        if (typeof saved === "string") standing.set(saved as Hash, "suspended")
      } else {
        const posted = record["posted"]
        const successor = record["process"]
        if (typeof posted !== "string" || typeof successor !== "string") continue
        const held = standing.get(posted as Hash) ?? "suspended"
        standing.delete(posted as Hash)
        standing.set(successor as Hash, held)
      }
    } else if (block.body.kind === "input" && block.provenance === "monitor") {
      const record = recordOfContent(block.body.content) ?? {}
      const idled = record["idled"]
      const restored = record["restored"]
      if (typeof record["returned"] !== "string" || typeof idled !== "string") continue
      if (typeof restored === "string") standing.delete(restored as Hash)
      standing.set(idled as Hash, "returned")
    } else if (block.body.kind === "input" && block.provenance === "world") {
      // the operator's post (§13): the endpoint committed a successor and
      // an input naming { posted, process } — the same supersession a
      // send result speaks, from the operator's hand; world provenance
      // only, so a peer's words can never move the table
      const record = recordOfContent(block.body.content) ?? {}
      const posted = record["posted"]
      const successor = record["process"]
      if (typeof posted !== "string" || typeof successor !== "string") continue
      const held = standing.get(posted as Hash) ?? "suspended"
      standing.delete(posted as Hash)
      standing.set(successor as Hash, held)
    }
  }
  // the current context first — its image IS the register file, and its
  // mail is 0 by construction: switch-in drained it, a fresh save writes
  // from the registers, which carry none
  const currentSpawn = currentContextSpawn(read, order)
  const rows: ProcessRow[] = [
    {
      state: "current",
      mail: 0,
      ...(currentSpawn === undefined ? {} : { spawn: currentSpawn }),
      ...(registers.system === undefined ? {} : { system: registers.system }),
    },
  ]
  for (const [address, state] of standing) {
    const block = read(address)
    const image = block === undefined ? undefined : processOf(block.body)
    if (image === undefined) continue
    const spawn = spawnOf(read, image.after, image.spawn)
    rows.push({
      image: address,
      state,
      mail: image.mail?.length ?? 0,
      ...(spawn === undefined ? {} : { spawn }),
      ...(image.system === undefined ? {} : { system: image.system }),
    })
  }
  return rows
}

/** The context entered at a boundary: its identity and its declaration —
 * a Pick of the row, so the two speak one vocabulary. */
export type Entered = Pick<ProcessRow, "spawn" | "system">

const enteredOf = (read: BlockReader, image: ProcessImage): Entered => {
  const spawn = spawnOf(read, image.after, image.spawn)
  return { ...(spawn === undefined ? {} : { spawn }), ...(image.system === undefined ? {} : { system: image.system }) }
}

const boundaryOf = (read: BlockReader, block: Block): Entered | undefined => {
  if (block.body.kind === "result") {
    if (callOf(read, block.body.call, block.body.at ?? 0)?.tool !== "switch") return undefined
    const record = recordOfContent(block.body.content) ?? {}
    const switched = record["switched"]
    if (typeof switched !== "string") return undefined
    const target = read(switched as Hash)
    const image = target === undefined ? undefined : processOf(target.body)
    return image !== undefined ? enteredOf(read, image) : { spawn: block.body.call, system: switched as Hash }
  }
  if (block.body.kind !== "input" || block.provenance !== "monitor") return undefined
  const record = recordOfContent(block.body.content) ?? {}
  const restored = record["restored"]
  if (typeof record["returned"] !== "string" || typeof restored !== "string") return undefined
  const frame = read(restored as Hash)
  const image = frame === undefined ? undefined : processOf(frame.body)
  return image === undefined ? undefined : enteredOf(read, image)
}

type ContextTransition = Readonly<{ entered: Entered; prior: Hash | undefined }>

/** A context boundary read in reverse: `entered` owns the boundary and the
 * newer segment; `prior` owns the older segment. Both addresses already
 * stand in the monitor records, so projection is a chain derivation. */
const transitionOf = (read: BlockReader, block: Block): ContextTransition | undefined => {
  const entered = boundaryOf(read, block)
  if (entered === undefined) return undefined
  const record = recordOfContent(contentOfBody(block.body)) ?? {}
  const priorImage = block.body.kind === "result" ? record[SAVED] : record["idled"]
  if (typeof priorImage !== "string") return { entered, prior: undefined }
  const held = read(priorImage as Hash)
  const image = held === undefined ? undefined : processOf(held.body)
  return { entered, prior: image === undefined ? undefined : spawnOf(read, image.after, image.spawn) }
}

type ContextFold = Readonly<{
  boundaries: ReadonlyMap<Hash, Entered>
  current: Hash | undefined
}>

/** One fold for operator attribution. Tape order remains the audit order;
 * boundaries and the context standing at its end derive together. */
const foldContexts = (read: BlockReader, scan: Iterable<Hash>): ContextFold => {
  const boundaries = new Map<Hash, Entered>()
  let current: Hash | undefined
  for (const hash of scan) {
    const block = read(hash)
    if (block === undefined) continue
    const entered = boundaryOf(read, block)
    if (entered !== undefined) {
      boundaries.set(block.id, entered)
      current = entered.spawn
    }
  }
  return { boundaries, current }
}

/** The active context's stable identity. It derives from boundary events,
 * never from `after`: compaction may move the visibility cursor without
 * changing which context owns the processor. */
export const currentContextSpawn = (read: BlockReader, scan: Iterable<Hash>): Hash | undefined => foldContexts(read, scan).current

/** The context at the runnable edge. The nearest boundary in the reverse
 * chain names the segment at the tip; queued return inputs then advance it
 * in arrival order. This is O(the compiled chain), never O(the tape). */
export const activeContextSpawn = (read: BlockReader, chain: Chain): Hash | undefined => {
  let atTip: Hash | undefined
  let found = false
  for (const frame of walkWindow(read, chain.tip, undefined)) {
    const own = transitionOf(read, frame.block)
    if (own !== undefined) {
      atTip = own.entered.spawn
      found = true
      break
    }
    for (const input of [...frame.drawn].reverse()) {
      const held = read(input)
      const crossed = held === undefined ? undefined : transitionOf(read, held)
      if (crossed === undefined) continue
      atTip = crossed.entered.spawn
      found = true
      break
    }
    if (found) break
  }
  let current = atTip
  for (const input of chain.inputQueue) {
    const held = read(input)
    const crossed = held === undefined ? undefined : transitionOf(read, held)
    if (crossed !== undefined) current = crossed.entered.spawn
  }
  return current
}

/** The addresses compiled for one context. Omitted selector means the
 * runnable context; an empty selector means base. The reverse transition
 * fold skips other contexts without changing the global audit chain. */
export const contextRecords = (read: BlockReader, chain: Chain, selector?: Readonly<{ spawn?: Hash }>, after?: Hash): ReadonlySet<Hash> => {
  const target = selector === undefined ? activeContextSpawn(read, chain) : selector.spawn
  const selected = new Set<Hash>()
  let current = activeContextSpawn(read, { ...chain, inputQueue: [] })
  for (const frame of walkWindow(read, chain.tip, after)) {
    if (current === target) selected.add(frame.block.id)
    if (frame.block.body.kind === "output") {
      for (const input of [...frame.drawn].reverse()) {
        const held = read(input)
        const crossed = held === undefined ? undefined : transitionOf(read, held)
        const owner = crossed === undefined ? current : crossed.entered.spawn
        if (owner === target) selected.add(input)
        if (crossed !== undefined) current = crossed.prior
      }
    }
    const crossed = transitionOf(read, frame.block)
    if (crossed !== undefined) current = crossed.prior
  }
  current = activeContextSpawn(read, { ...chain, inputQueue: [] })
  for (const input of chain.inputQueue) {
    const held = read(input)
    const crossed = held === undefined ? undefined : transitionOf(read, held)
    if (crossed !== undefined) current = crossed.entered.spawn
    if (current === target) selected.add(input)
  }
  return selected
}

/** Production's monitor policy over the processor's generic window seam. */
export const contextWindow: WindowSelector = ({ read, chain, registers }) => contextRecords(read, chain, undefined, registers.after)

/**
 * THE BOUNDARIES (§13) — the attribution a view filters by (MVC, 1979:
 * many views, one model — a view is a projection, and the truth stays
 * one). Each boundary block on the chain names the context entered
 * there: a clean switch result (the spawn road enters a fresh context
 * on the declaration, the restore road enters the saved image — the
 * same discrimination the service itself made), and the return
 * program's input (it enters the restored caller). The reading law,
 * stated once for every view: a RESULT boundary speaks for the blocks
 * after it — the pair itself is the seam — while an INPUT boundary
 * speaks from its own block on, because the input is the restored
 * context's first sight. Total against holes: a faulted switch enters
 * nothing, an unreadable image leaves no boundary.
 */
export const boundariesOf = (read: BlockReader, scan: Iterable<Hash>): ReadonlyMap<Hash, Entered> => {
  return foldContexts(read, scan).boundaries
}
