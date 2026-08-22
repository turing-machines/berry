import type { Hash, Json } from "../tape/hash.ts"
import { isJsonRecord, parseAddress } from "../tape/hash.ts"
import type { Block, Body, Content, Draft } from "../tape/block.ts"
import type { Part } from "../tape/block.ts"
import { callsOf, contentOfBody, draftOf, idOf, recordOfContent, textOfBody } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { IdleAct, IdleHook, WindowSelector } from "../processor/policy.ts"
import type { Chain } from "../processor/chain.ts"
import { callOf, contextTagOf, predecessorOf, walkWindow } from "../processor/chain.ts"
import type { Handler } from "../processor/handler.ts"
import type { Registers, RegisterWrite } from "../processor/registers.ts"
import { argsOf, faultOf } from "../processor/handler.ts"
import { referenceOf, resolve } from "../processor/resolve.ts"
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
 * after?, spawn?, mail?, tools? } } — THE FRAME's stored HEADER (exec's
 * own word for the stored form: a process image, ready to re-enter; the
 * living whole is the Frame, defined below — image names the stored
 * form, frame the living whole, and neither word substitutes the
 * other) and the notes mailed to it while suspended. `tools` is the image's own mask (an attach
 * writes the child's), consumed under the intersection law at entry so it
 * can only narrow. Old records may carry none of the optional extensions;
 * every addition is tolerant. */
export type ProcessImage = Readonly<{ system?: Hash; after?: Hash; spawn?: Hash; mail?: readonly string[]; tools?: readonly string[] }>

export const processOf = (body: Body): ProcessImage | undefined => {
  if (body.kind !== "data") return undefined
  for (const part of body.content) {
    if (part.kind !== "json" || !isJsonRecord(part.value)) continue
    const image = part.value["process"]
    if (!isJsonRecord(image)) continue
    const held = image["mail"]
    const mail = Array.isArray(held) ? held.filter((note): note is string => typeof note === "string") : []
    const maskHeld = image["tools"]
    const tools = Array.isArray(maskHeld) ? maskHeld.filter((name): name is string => typeof name === "string") : undefined
    return {
      ...(typeof image["system"] === "string" ? { system: image["system"] as Hash } : {}),
      ...(typeof image["after"] === "string" ? { after: image["after"] as Hash } : {}),
      ...(typeof image["spawn"] === "string" ? { spawn: image["spawn"] as Hash } : {}),
      ...(mail.length === 0 ? {} : { mail }),
      ...(tools === undefined || maskHeld === undefined ? {} : { tools }),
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

/** The relay law, spoken by every road that hands one context's work to
 * another — the explicit switch home and the return program alike: the
 * resumed side's reply is the operator's document, the other context is
 * collapsed. */
const RELAY_LAW =
  "The operator's document collapses the other context and does not treat its output as your reply: write the complete requested result in this turn — load the source block first when you need its words — never say it is above, never merely announce completion, and never return a pointer."

/** The return value's RIDE, one composer for every road a context's work
 * crosses back — the explicit switch home, the return program, the
 * attached end-of-task: the last words as text, the source block as the
 * durable TYPED part (the exposure law: retention follows typed
 * references, never trace leads). The note beside it hands the source's
 * bracketed token; the json fields are each road's own. */
const valueParts = (lastWord: string, source: Hash): readonly Part[] => [
  ...(lastWord === "" ? [] : [{ kind: "text" as const, text: lastWord }]),
  { kind: "block" as const, block: source },
]

/** The spawn road (§13), stated once — the return program's discriminator
 * and the process table's identity: a context is named by the switch call
 * it was spawned to serve — an event assigned by the tape and never reused.
 * New images store it apart from `after`, because compaction moves
 * visibility without changing identity; old images derive it from their
 * original cursor. */
export const spawnOf = (read: BlockReader, after: Hash | undefined, stored?: Hash): Hash | undefined => {
  if (stored !== undefined && spawnsContext(read, stored)) return stored
  if (after === undefined || !spawnsContext(read, after)) return undefined
  return after
}

/** The two spawn roads, one test: a context is spawned by a switch call
 * (the transfer road, LINK — the identity is the call's own output) or by
 * an attach SEED (the parallel road, ATTACH — the identity is the spawn
 * event's record, per slot, because one bundle may attach several). */
const spawnsContext = (read: BlockReader, spawn: Hash): boolean => {
  const held = read(spawn)
  if (held === undefined) return false
  if (held.body.kind === "output") return callsOf(held.body.completion).some((met) => met.tool === "switch")
  return attachEventOf(read, spawn) !== undefined
}

/** THE SPAWN EVENT RECORD (the TCB's birth): an attach's per-slot
 * identity — a stored monitor record `{ attach: { call, at } }` with the
 * call as its typed edge. One bundle may attach several contexts; the
 * call's address alone would collapse them into one, so the EVENT gets
 * its own record and its address is the thread's identity, its records'
 * tag and its image's spawn. */
export const attachEventOf = (read: BlockReader, spawn: Hash): Readonly<{ call: Hash; at: number }> | undefined => {
  const held = read(spawn)
  if (held?.body.kind !== "data" || held.provenance !== "monitor") return undefined
  const record = recordOfContent(held.body.content)
  const event = record?.["attach"]
  if (!isJsonRecord(event)) return undefined
  const call = event["call"]
  const at = event["at"]
  if (typeof call !== "string" || typeof at !== "number") return undefined
  return { call: call as Hash, at }
}

/** True when a spawn identity names an ATTACHED context — its records are
 * tagged, its selection is the tag road, its end is the dispatcher's. */
export const attachSpawn = (read: BlockReader, spawn: Hash): boolean => attachEventOf(read, spawn) !== undefined

/** THE CALLING SEQUENCE (the compiler canon's word — and the return
 * sequence too: one composer for both directions), stated once — the
 * register writes that TAKE a context: switch, the return program and
 * the dispatcher's fresh attached row all enter an image through here —
 * its system and after, `caller` naming the frame just filed (absent
 * when no frame was: an attached thread returns by message, never by
 * transfer), `returned` the block left behind (when one stands).
 * Absence in the image unbinds the register.
 * THE MASK'S CROSSING LAW (§7, attenuation monotone by construction): an
 * image without tools leaves the row's mask standing (the historical law
 * — the mask never crosses a switch); an image that carries tools can
 * only NARROW — the intersection with what the row already holds, the
 * image's own set when the row holds none (a fresh row's baseline). */
export const enterWrites = (image: Readonly<{ system?: Hash; after?: Hash; tools?: readonly string[] }>, caller: Hash | undefined, returned: Hash | undefined, standing?: readonly string[]): readonly RegisterWrite[] => [
  { name: "system", block: image.system ?? null },
  { name: "after", block: image.after ?? null },
  ...(caller === undefined ? [] : [{ name: "caller", block: caller }]),
  ...(returned === undefined ? [] : [{ name: "returned", block: returned }]),
  ...(image.tools === undefined ? [] : [{ name: "tools" as const, tools: standing === undefined ? image.tools : image.tools.filter((name) => standing.includes(name)) }]),
]

/** The image's record content, one statement for every author of an
 * image — the monitor's services and the operator's post alike: json for
 * the reader, typed block parts for the referential closure law (the
 * record's closure carries the declaration). Absence lives here alone:
 * the caller hands its registers as they stand. */
export const imageContent = (image: Readonly<{ system?: Hash | undefined; after?: Hash | undefined; spawn?: Hash | undefined; mail?: readonly string[] | undefined; tools?: readonly string[] | undefined }>): Content => {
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
          ...(image.tools === undefined ? {} : { tools: [...image.tools] }),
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
  "description": "Switch the context — the monitor's service. With { system } it spawns a fresh context on that declaration: your window starts here, and the given input is queued as its first activation. With { to } it restores a saved process record verbatim — and returns a value: your parting words in the same turn and their block's address ride the result to the resumed side, so speak the outcome in the switching turn. Either way your current process is saved as a record, and the registers on the other side hold the way back: `caller` names the saved image (switch { to: \"caller\" } returns) and `returned` names the block behind the seam (load it to read what came before). switch { system: \"system\" } clears your window onto your own declaration — `caller` is the way back. A call is real only as a tool call — written inside prose it performs nothing. A spawned context that halts without switching back is returned to its caller by the monitor, its last words delivered.",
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

  // the Wheeler return by register: `caller` names the saved image,
  // `returned` the block behind the seam — the way back lives in the
  // ALWAYS-VISIBLE registers, never only in scrollback prose. On the
  // spawn road that block is the one the caller stood on (this call
  // itself already opens the child's window); on the restore road it is
  // the switching context's last output — this very call's record, the
  // head of its trajectory, the same block the return program names.
  const held = read(call)
  const origin = toRaw !== undefined ? call : held?.parents[0]
  const writes = enterWrites(image, idOf(saved), origin, registers.tools)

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
  // report instead of resting. And control never moves mute: the restore
  // road returns like the return program — the switching context's
  // parting words ride this result as text, its output block rides as a
  // TYPED part (the exposure law: retention follows typed references),
  // and the note hands its token. Measured on a live tape: a base
  // resumed with a bare note answered the operator that the work its
  // guest had just returned was still pending.
  const parting = toRaw === undefined || held === undefined ? "" : textOfBody(held.body).trim()
  const note =
    toRaw !== undefined
      ? `your saved context resumes where it left; the switching context's parting words ride this result as the return value — the source block is ${referenceOf(call)} (write it onward or load it by that token). ${RELAY_LAW} \`caller\` names the image just saved (switch { to: "caller" } goes back) and \`returned\` names the source block`
      : "this reply is the new context's first sight; return is one law by either road — halt, or switch { to: \"caller\" } — your final turn's words cross to the caller as the return value, so write the COMPLETE result in the turn you finish on. Your registers now hold `caller` (the saved image) and `returned` (the block the caller stood on — load it to read what came before)"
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
      ...(toRaw === undefined ? [] : valueParts(parting, call)),
    ],
    appends,
    writes,
  }
}

/** The attach tool's wire, resident with its handler. Installed beside the
 * dispatcher — an attached thread runs only where one schedules it. */
export const ATTACH_TOOL: ToolDefinition = {
  "name": "attach",
  "description": "Attach a parallel context — the monitor's service (switch's sibling: switch transfers, attach runs BESIDE you). A fresh context spawns on the declaration with the given input as its first activation, and you keep running — your registers stand untouched, no frame is saved. Issue several in one turn for a fan-out. When the attached context finishes, its complete last output arrives to you as an input naming its thread; you can mail it meanwhile with send to its image. An attached context cannot switch and cannot close the trace.",
  "parameters": {
    "type": "object",
    "properties": {
      "system": {
        "type": "string",
        "description": "address, name or path of the declaration for the attached context (e.g. disk/routines/research.md)"
      },
      "input": {
        "type": "string",
        "description": "the task — queued as the attached context's first activation"
      }
    },
    "required": ["system", "input"]
  }
}

/** attach (§13; OS/360 ATTACH, 1967 — the parallel road beside switch's
 * LINK): spawn a context that runs BESIDE the caller. No frame is saved
 * and no register moves — the caller keeps the machine; the child's image
 * and its first activation commit, and the dispatcher schedules the new
 * thread from the tape alone. The child's records wear its spawn tag (the
 * attach call), because interleaved tape order no longer encodes
 * attribution. The child's mask is the caller's reach MINUS the transfer
 * and the terminal: an attached context is a leaf thread — its one tag is
 * its whole attribution, so it never transfers (no seams could attribute
 * a transfer inside an interleaved thread), and closing the trace is the
 * operator's act, never a worker's. Nested attach stays lawful — a new
 * independent thread, no seam needed. */
export const monitorAttach: Handler = ({ read, scan, registers, callable, args, call, at }) => {
  const input = argsOf(args)
  const systemRaw = typeof input["system"] === "string" ? input["system"] : undefined
  const task = typeof input["input"] === "string" && input["input"] !== "" ? input["input"] : undefined
  if (systemRaw === undefined) {
    return faultOf("attach_target_missing", {
      expected: "attach { system: declaration, input: the task } spawns a context that runs beside you",
    })
  }
  if (task === undefined) {
    return faultOf("attach_input_missing", {
      expected: "input: the attached context's first activation — a thread with no task would idle forever",
    })
  }
  const target = resolve(read, registers, systemRaw, scan)
  const block = target === undefined ? undefined : read(target)
  if (target === undefined || block === undefined) {
    return faultOf("attach_target_unknown", {
      observed: systemRaw.slice(0, 80),
      expected: "the address, name or path of a declaration",
    })
  }
  const reach = registers.tools ?? callable
  const tools = reach?.filter((name) => name !== "switch" && name !== "close")
  // the spawn EVENT record — per slot, so one bundle attaches several
  const event = draftOf({ kind: "data", content: [{ kind: "json", value: { attach: { call: call as string, at: at ?? 0 } } }, { kind: "block", block: call }] }, "monitor")
  const spawn = idOf(event)
  const image = imageDraft({ system: target, after: call, spawn, ...(tools === undefined ? {} : { tools }) })
  const activation = draftOf({ kind: "input", content: [{ kind: "text", text: task }], spawn }, "monitor", idOf(image))
  return {
    content: [
      {
        kind: "json",
        value: {
          attached: spawn as string,
          image: idOf(image) as string,
          note: `the context runs beside you — keep working, your registers stand untouched and no frame was saved. Its complete last output will arrive as an input naming this thread (${referenceOf(spawn)}); send { to: ${referenceOf(idOf(image))} } mails it meanwhile`,
        },
      },
    ],
    appends: [event, image, activation],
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
    if (contextTagOf(read, block) !== undefined) continue // a parallel thread's record — never this walk's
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
  // the return speaks the bracketed address-reference notation like
  // everything else: the note hands the source block's token (the
  // model's ordinary road — write it onward, load it) and the TYPED
  // part makes the reference a
  // durable edge (the exposure law: retention follows typed references,
  // never trace leads — the json field alone held nothing through
  // eviction). The json fields stay as the folds' food: the chain names
  // every frame the monitor moves.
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
            note: `the called context went idle without switching back; the monitor returned control. Its internal trajectory is outside your context; its complete last output rides this input as the return value — the source block is ${referenceOf(chain.tip)} (write it onward or load it by that token). ${RELAY_LAW} \`caller\` names the saved image (switch { to: "caller" } re-enters it for further work)`,
          },
        },
        ...valueParts(lastWord, chain.tip),
      ],
    },
    "monitor",
    chain.tip,
  )
  return {
    appends: [idled, delivered],
    writes: enterWrites(image, idOf(idled), chain.tip, registers.tools),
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
  // A RUNNING target takes delivery NOW (§13): an attached thread never
  // switches in, so its mailbox would be a dead letter — the note enters
  // its queue as a tagged input instead, drawn on its next turn. The
  // suspended road below stays the historical law.
  const running = spawnOf(read, image.after, image.spawn)
  if (running !== undefined && attachedThreads(read, scan()).some((held) => held.spawn === running && !held.ended)) {
    const delivered = draftOf({ kind: "input", content: [{ kind: "text", text: note }], spawn: running }, "monitor", target)
    return {
      content: [
        { kind: "json", value: { delivered: running as string, note: "the target is running — the note entered its queue and its next turn draws it" } },
      ],
      appends: [delivered],
    }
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

/** THE ATTACHED THREADS' FILING FOLD: every clean attach result files a
 * thread — its spawn (the attach call, the thread's identity and its
 * records' tag) and its image; the end-of-task input naming `attached`
 * retires it. The dispatcher schedules off this, send detects a live
 * thread to deliver NOW instead of mailing a dead letter, and the server
 * targets an operator's post the same way — one fold, three readers. */
export type AttachedThread = Required<Pick<Frame, "spawn" | "image">> & Readonly<{ ended: boolean }>

export const attachedThreads = (read: BlockReader, scan: Iterable<Hash>): readonly AttachedThread[] => foldCensus(read, scan).threads

/** THE CENSUS — ONE scan of the tape derives every process fact, and
 * every reader is a projection of this one fold, so a drifted second
 * derivation is unrepresentable: the seams and the untagged stream's
 * current context (the boundary fold), the standing images and how each
 * was filed (the table's ground), the attached threads and their ends
 * (the scheduler's set). The window SELECTION stays apart below — it
 * walks the chain, not the scan: census by tape order, selection by
 * chain order, two axes of the one medium. */
export type Census = Readonly<{
  boundaries: ReadonlyMap<Hash, Entered>
  current: Hash | undefined
  standing: ReadonlyMap<Hash, "running" | "suspended" | "returned">
  threads: readonly AttachedThread[]
}>

/** A post's supersession, stated once — a send result and the
 * operator's post move a standing image the same way: the successor
 * inherits the filing. */
const supersede = (standing: Map<Hash, "running" | "suspended" | "returned">, posted: Json | undefined, successor: Json | undefined): void => {
  if (typeof posted !== "string" || typeof successor !== "string") return
  const held = standing.get(posted as Hash) ?? "suspended"
  standing.delete(posted as Hash)
  standing.set(successor as Hash, held)
}

export const foldCensus = (read: BlockReader, scan: Iterable<Hash>): Census => {
  const boundaries = new Map<Hash, Entered>()
  let current: Hash | undefined
  const standing = new Map<Hash, "running" | "suspended" | "returned">()
  const threads = new Map<string, { spawn: Hash; image: Hash; ended: boolean }>()
  for (const hash of scan) {
    const block = read(hash)
    if (block === undefined) continue
    // the seam fold — the untagged stream's boundaries alone: tagged
    // records are a parallel thread's and carry no seam of this stream
    if (contextTagOf(read, block) === undefined) {
      const entered = boundaryOf(read, block)
      if (entered !== undefined) {
        boundaries.set(block.id, entered)
        current = entered.spawn
      }
    }
    // the filings — the chain names every frame the services move
    if (block.body.kind === "result") {
      const tool = callOf(read, block.body.call, block.body.at ?? 0)?.tool
      const record = tool === "switch" || tool === "send" || tool === "attach" ? (recordOfContent(block.body.content) ?? {}) : undefined
      if (record === undefined) continue
      if (tool === "attach") {
        // the parallel road files a RUNNING thread; its end-of-task
        // input (returned + idled, no restored) turns the image "returned"
        const spawn = record["attached"]
        const image = record["image"]
        if (typeof spawn === "string" && typeof image === "string") {
          standing.set(image as Hash, "running")
          threads.set(spawn, { spawn: spawn as Hash, image: image as Hash, ended: false })
        }
      } else if (tool === "switch") {
        const entered = record["switched"]
        const saved = record[SAVED]
        if (typeof entered === "string") standing.delete(entered as Hash)
        if (typeof saved === "string") standing.set(saved as Hash, "suspended")
      } else {
        supersede(standing, record["posted"], record["process"])
      }
    } else if (block.body.kind === "input" && block.provenance === "monitor") {
      const record = recordOfContent(block.body.content) ?? {}
      const idled = record["idled"]
      const restored = record["restored"]
      if (typeof record["returned"] === "string" && typeof idled === "string") {
        if (typeof restored === "string") standing.delete(restored as Hash)
        standing.set(idled as Hash, "returned")
      }
      const ended = record["attached"]
      if (typeof ended === "string") {
        const held = threads.get(ended)
        if (held !== undefined) held.ended = true
      }
    } else if (block.body.kind === "input" && block.provenance === "world") {
      // the operator's post (§13): world provenance only, so a peer's
      // words can never move the table
      const record = recordOfContent(block.body.content) ?? {}
      supersede(standing, record["posted"], record["process"])
    }
  }
  return { boundaries, current, standing, threads: [...threads.values()] }
}

/** The attached end-of-task (§13; the dispatcher's domain, exactly where
 * OS/360 kept end-of-task processing): an attached thread whose context
 * halted returns BY MESSAGE — no restore, no register move: one input to
 * the attaching context, wearing ITS tag (absent = base), carrying the
 * complete last output as the return value under the one relay law. The
 * thread's image already stands on the tape (images are values, §2.1) —
 * the record names it `idled`, and `attached` retires the thread in
 * every fold. */
export const attachedReturn = (read: BlockReader, chain: Chain, thread: AttachedThread, tip: Block): IdleAct => {
  const lastWord = textOfBody(tip.body).trim()
  // the return's target: the ATTACHING context — the tag the attach call
  // itself wears (absent = base), read through the spawn event record
  const event = attachEventOf(read, thread.spawn)
  const callBlock = event === undefined ? undefined : read(event.call)
  const attacher = callBlock?.body.kind === "output" ? callBlock.body.spawn : undefined
  const delivered = draftOf(
    {
      kind: "input",
      content: [
        {
          kind: "json",
          value: {
            returned: tip.id as string,
            idled: thread.image as string,
            attached: thread.spawn as string,
            note: `the attached context ${referenceOf(thread.spawn)} ended; its complete last output rides this input as the return value — the source block is ${referenceOf(tip.id)} (write it onward or load it by that token). ${RELAY_LAW} Its image stands at \`idled\` — switch { to: it } re-enters the thread's trajectory`,
          },
        },
        ...valueParts(lastWord, tip.id),
      ],
      ...(attacher === undefined ? {} : { spawn: attacher }),
    },
    "monitor",
    ...(predecessorOf(chain) === undefined ? [] : [predecessorOf(chain) as Hash]),
  )
  return { appends: [delivered] }
}

/** THE FRAME (the activation record), stated once for every reader: a
 * context's per-call whole, and THE entity every process derivation
 * projects — the table's row, the boundary's Entered, the scheduler's
 * AttachedThread are declared Picks of this one shape, so a drifted
 * field breaks the compile instead of silently forking the vocabulary.
 * Its HEADER is the register pair with the mask — live in a bank row
 * while the context runs, filed as a process IMAGE (processOf, above)
 * when it does not. Its BODY is the context's own trajectory segment on
 * the tape — the locals, visible in its window alone, never erased by
 * the pop (the bytes below the stack pointer, immortal here). The
 * DYNAMIC link is the filed caller chain — `saved` on the handoff,
 * `caller` in the registers — the return program's unwinding road; the
 * STATIC link (`scope`) arrives with the closed call. The machine's two
 * other frames are their own canon and never this one: the trap frame
 * (the handler's return address) and the window frame (one step of the
 * chain walk). */
export type Frame = Readonly<{
  /** the frame's stored header — absent for the current context, whose header is the register file */
  image?: Hash
  /** the spawn this context was spawned to serve (a switch call or an attach event); absent for a base context */
  spawn?: Hash
  /** the declaration it runs on */
  system?: Hash
  /** "running" is an attached thread live beside the current context (§13, the dispatcher) */
  state: "current" | "running" | "suspended" | "returned"
  mail: number
}>

/** One row of the process table IS the frame — the wire keeps the
 * view's name for the serialized row; the monitor speaks the entity's. */
export type ProcessRow = Frame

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
export const processTable = (read: BlockReader, scan: Iterable<Hash>, registers: Registers): readonly Frame[] => {
  // the standing images and how each was filed, in filing order (the
  // census's one scan): a switch-in consumes (the image becomes the
  // register file), a send or the operator's post supersedes (the
  // successor inherits the filing), a return files the idler and
  // consumes the caller's frame
  const { standing, current } = foldCensus(read, scan)
  // the current context first — its image IS the register file, and its
  // mail is 0 by construction: switch-in drained it, a fresh save writes
  // from the registers, which carry none
  const currentSpawn = current
  const rows: Frame[] = [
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
 * a Pick of THE FRAME, so the two speak one vocabulary. */
export type Entered = Pick<Frame, "spawn" | "system">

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

/** The active context's stable identity. It derives from boundary events,
 * never from `after`: compaction may move the visibility cursor without
 * changing which context owns the processor. A census projection. */
export const currentContextSpawn = (read: BlockReader, scan: Iterable<Hash>): Hash | undefined => foldCensus(read, scan).current

/** The context at the runnable edge. The nearest boundary in the reverse
 * chain names the segment at the tip; queued return inputs then advance it
 * in arrival order. This is O(the compiled chain), never O(the tape). */
export const activeContextSpawn = (read: BlockReader, chain: Chain): Hash | undefined => {
  let atTip: Hash | undefined
  let found = false
  for (const frame of walkWindow(read, chain.tip, undefined)) {
    if (contextTagOf(read, frame.block) !== undefined) continue // a parallel thread's record carries no seam of this stream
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
    if (held === undefined || contextTagOf(read, held) !== undefined) continue
    const crossed = transitionOf(read, held)
    if (crossed !== undefined) current = crossed.entered.spawn
  }
  return current
}

/** The addresses compiled for one context. Omitted selector means the
 * runnable context; an empty selector means base. Two roads, the spawn's
 * own tool the discriminator: an ATTACHED context selects by its tag
 * alone — order-free, the interleaving law — while a transfer context
 * walks the reverse transition fold, which skips other contexts (tagged
 * threads among them) without changing the global audit chain. */
export const contextRecords = (read: BlockReader, chain: Chain, selector?: Readonly<{ spawn?: Hash }>, after?: Hash): ReadonlySet<Hash> => {
  const target = selector === undefined ? activeContextSpawn(read, chain) : selector.spawn
  const selected = new Set<Hash>()
  if (target !== undefined && attachSpawn(read, target)) {
    for (const frame of walkWindow(read, chain.tip, after)) {
      if (contextTagOf(read, frame.block) !== target) continue
      selected.add(frame.block.id)
      for (const input of frame.drawn) selected.add(input)
    }
    for (const input of chain.inputQueue) {
      const held = read(input)
      if (held !== undefined && contextTagOf(read, held) === target) selected.add(input)
    }
    return selected
  }
  let current = activeContextSpawn(read, { ...chain, inputQueue: [] })
  for (const frame of walkWindow(read, chain.tip, after)) {
    if (contextTagOf(read, frame.block) !== undefined) continue // a parallel thread's record — never this stream's window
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
    if (held === undefined || contextTagOf(read, held) !== undefined) continue
    const crossed = transitionOf(read, held)
    if (crossed !== undefined) current = crossed.entered.spawn
    if (current === target) selected.add(input)
  }
  return selected
}

/** Production's monitor policy over the processor's generic window seam:
 * the dispatcher's `spawn` operand names a parallel thread's context
 * (the tag road); absent is the untagged stream's runnable context. */
export const contextWindow: WindowSelector = ({ read, chain, registers, spawn }) =>
  contextRecords(read, chain, spawn === undefined ? undefined : { spawn }, registers.after)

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
export const boundariesOf = (read: BlockReader, scan: Iterable<Hash>): ReadonlyMap<Hash, Entered> => foldCensus(read, scan).boundaries
