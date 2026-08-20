import type { Hash } from "../tape/hash.ts"
import { isJsonRecord, readHashText } from "../tape/hash.ts"
import type { Body, Content, Draft } from "../tape/block.ts"
import { draftOf, idOf } from "../tape/block.ts"
import type { RestProgram } from "../processor/processor.ts"
import type { Handler, RegisterWrite } from "../processor/instructions.ts"
import { argsOf, failure, resolve } from "../processor/instructions.ts"
import type { ToolWire } from "../processor/instructions.ts"

/**
 * The monitor (§13): programs over the tape, never atoms of the machine.
 * Its services are extracodes: entered by trap like any instrument,
 * implemented as software over what the machine already gives a handler
 * (read, register writes, appends, the trap frame). A process is a
 * register image; the image lives as a standing data record, so the
 * monitor's state derives from the tape and survives power-off.
 *
 * The image is (system, after) — the program and the window — plus its
 * pending mail. The mask and the bindings deliberately stay OUTSIDE the
 * image — the mask because restoring a wider saved mask would widen it
 * (attenuation is monotone, §7); the bindings because they are the shared
 * return-register plane: `returned` crosses the switch, which is the
 * whole point.
 */

/** The process-record convention, load-bearing like the tree manifest:
 * a standing data record whose json part carries { process: { system?,
 * after?, mail? } } — a saved register image and the notes mailed to it
 * while suspended. Old records simply carry no mail: extension is
 * additive. */
export const processOf = (body: Body): Readonly<{ system?: Hash; after?: Hash; mail?: readonly string[] }> | undefined => {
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
      ...(mail.length === 0 ? {} : { mail }),
    }
  }
  return undefined
}

/** The convention's one teaching, shared by every service that reads an
 * image — identical by construction, never by discipline. */
const PROCESS_HINT = "a process record is standing data with { process: { system, after } }"

/** The handoff field naming the caller's filed frame — written by switch,
 * read by the return program: one spelling. */
const SAVED = "saved"

/** The image as a standing record: json for the reader, typed block parts
 * for the exposure law — the record's closure carries the declaration.
 * Absence lives here alone: the caller hands its registers as they stand. */
const imageDraft = (image: Readonly<{ system?: Hash | undefined; after?: Hash | undefined; mail?: readonly string[] | undefined }>): Draft => {
  const mail = image.mail ?? []
  const content: Content = [
    {
      kind: "json",
      value: {
        process: {
          ...(image.system === undefined ? {} : { system: image.system as string }),
          ...(image.after === undefined ? {} : { after: image.after as string }),
          ...(mail.length === 0 ? {} : { mail: [...mail] }),
        },
      },
    },
    ...(image.system === undefined ? [] : [{ kind: "block" as const, block: image.system }]),
  ]
  return draftOf({ kind: "data", content }, "monitor")
}

/** The instrument's wire, resident with its handler — control rides the
 * code, never the partition (the ring is content, writable by programs). */
export const SWITCH_WIRE: ToolWire = {
  "name": "switch",
  "description": "Switch the context — the monitor's service. With { system } it spawns a fresh context on that declaration: your window starts here, and the given input is queued as its first activation. With { to } it restores a saved process record verbatim. Either way your current process is saved as a record, and the registers on the other side hold the way back: `caller` names the saved image (switch { to: \"caller\" } returns) and `returned` names the block you left (load it to read what came before). switch { system: \"system\" } clears your window onto your own declaration — `caller` is the way back. A gesture is real only as a tool call — spelled inside prose it performs nothing. A spawned context that halts without switching back is returned to its caller by the monitor, its last words delivered.",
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
 * here, or restore a saved image verbatim ({to}). The pair lands as the
 * new context's first sight, so its content IS the handoff. */
export const monitorSwitch = (): Handler => {
  return ({ read, registers, args, call }) => {
    const input = argsOf(args)
    const toRaw = typeof input["to"] === "string" ? input["to"] : undefined
    const systemRaw = typeof input["system"] === "string" ? input["system"] : undefined
    const spelled = toRaw ?? systemRaw
    if (spelled === undefined) {
      return failure("switch_target_missing", {
        expected: "switch { system: declaration } spawns a fresh context; switch { to: saved-process-address } restores one",
      })
    }

    // the target image — one resolve, one read, for both roads
    const target = resolve(read, registers, spelled)
    const block = target === undefined ? undefined : read(target)
    if (target === undefined || block === undefined) {
      return failure("switch_target_unknown", {
        observed: spelled.slice(0, 80),
        expected: toRaw !== undefined ? "the address or name of a saved process record" : "the address, name or path of a declaration",
      })
    }
    let image: Readonly<{ system?: Hash; after?: Hash; mail?: readonly string[] }>
    if (toRaw !== undefined) {
      const held = processOf(block.body)
      if (held === undefined) {
        return failure("process_invalid", { observed: target, hint: PROCESS_HINT })
      }
      image = held
    } else {
      image = { system: target, after: call } // a fresh context: its window starts at this very call
    }

    // save the caller's image verbatim — the monitor's state is a record
    const saved = imageDraft({ system: registers.system, after: registers.after })
    const appends: Draft[] = [saved]

    // the Wheeler return by register: `returned` names the block the
    // caller stood on, `caller` names the saved image — the way back
    // lives in the ALWAYS-VISIBLE registers, never only in scrollback
    // prose (a standing fact belongs to the register region)
    const returned = read(call)?.parents[0]
    const writes: RegisterWrite[] = [
      { name: "system", block: image.system ?? null },
      { name: "after", block: image.after ?? null },
      { name: "caller", block: idOf(saved) },
      ...(returned === undefined ? [] : [{ name: "returned", block: returned }]),
    ]

    // activations riding the commit (§13): the restored image's mail
    // delivers the moment the process takes the machine, then the fresh
    // call's own input — one composer; each input is an event leading
    // with the moment before it, so order is arrival's order, and the
    // drained mail never re-saves (a fresh save writes from the
    // registers, which carry none)
    const mail = image.mail ?? []
    let moment = call
    const activate = (text: string): void => {
      const delivered = draftOf({ kind: "input", content: [{ kind: "text", text }] }, "monitor", moment)
      appends.push(delivered)
      moment = idOf(delivered)
    }
    for (const note of mail) activate(note)
    if (typeof input["input"] === "string" && input["input"] !== "") activate(input["input"])

    return {
      content: [
        {
          kind: "json",
          value: {
            switched: target as string,
            [SAVED]: idOf(saved) as string,
            ...(mail.length === 0 ? {} : { delivered: mail.length }),
            note: "this reply is the new context's first sight; your registers now hold `caller` (the saved image — switch { to: \"caller\" } goes back) and `returned` (the block the caller stood on — load it to read what came before)",
          },
        },
      ],
      appends,
      writes,
    }
  }
}

/** The return excerpt: the input is the activation, the window is the
 * truth — the restored caller reads the whole guest segment in sequence,
 * so the delivered words are a wake-word clip, and `returned` names the
 * full block. */
const EXCERPT_CHARS = 400

/**
 * The return program (§13): a CALLED context's rest returns — the debt
 * along the Wheeler edge, performed by the machine the way OS/360's
 * end-of-task exit ran when a program fell off its end. A live seat
 * dropped the return gesture two ways on one eval tape (spelled it as
 * prose inside a halt; announced it and halted), and each strand was
 * this class.
 *
 * The discriminator is the BIRTH road, derived from the tape alone: a
 * context whose `after` names a switch call was spawned to serve it — a
 * restored image keeps its birth `after`, so the law follows the context
 * through any number of yields — while a base context (power-on, disk)
 * rests freely, which is what lets a coroutine driver stop rallying.
 *
 * The return frame is NOT the caller register — the shared plane may
 * lawfully move under nesting (the ping-pong rebind) — but the birth
 * handoff's own `saved` field: the frame the spawn itself filed,
 * incorruptible on the tape. Unwinding pops frame by frame to the base
 * and terminates by construction; firing rewrites `after`, so the next
 * look sees the caller's context and a fire cannot repeat.
 */
export const monitorReturn = (): RestProgram => {
  return ({ read, registers, chain }) => {
    if (chain.status !== "open" || chain.tip === undefined) return undefined
    const after = registers.after
    if (after === undefined) return undefined
    const born = read(after)
    if (born?.body.kind !== "output" || born.body.completion.call?.tool !== "switch") return undefined
    // walk the resting segment from the tip to the birth call: the pair
    // that answered it spells the caller's saved frame, and the walk
    // collects the last words on the way
    let saved: Hash | undefined
    let lastWord = ""
    let cursor: Hash | undefined = chain.tip
    while (cursor !== undefined && cursor !== after) {
      const block = read(cursor)
      if (block === undefined) return undefined
      if (block.body.kind === "result" && block.body.call === after) {
        const record = block.body.content.find((part) => part.kind === "json")
        const value = record?.kind === "json" && isJsonRecord(record.value) ? record.value : {}
        if (typeof value[SAVED] === "string") saved = value[SAVED] as Hash
        break
      }
      if (block.body.kind === "output" && lastWord === "") {
        lastWord = block.body.completion.content
          .map((part) => (part.kind === "text" ? part.text : ""))
          .join(" ")
          .trim()
      }
      cursor = block.parents[0]
    }
    if (saved === undefined) return undefined
    const frame = read(saved)
    const image = frame === undefined ? undefined : processOf(frame.body)
    if (image === undefined) return undefined
    // the resting context saves too: the caller can re-enter it by name
    const resting = imageDraft({ system: registers.system, after: registers.after })
    const delivered = draftOf(
      {
        kind: "input",
        content: [
          {
            kind: "json",
            value: {
              returned: chain.tip as string,
              note: "the called context came to rest without switching back; the monitor returned control — `returned` names its last block, `caller` its saved image (switch { to: \"caller\" } re-enters it)",
            },
          },
          ...(lastWord === "" ? [] : [{ kind: "text" as const, text: lastWord.slice(0, EXCERPT_CHARS) }]),
        ],
      },
      "monitor",
      chain.tip,
    )
    return {
      appends: [resting, delivered],
      writes: [
        { name: "system", block: image.system ?? null },
        { name: "after", block: image.after ?? null },
        { name: "caller", block: idOf(resting) },
        { name: "returned", block: chain.tip },
      ],
    }
  }
}

/** The post's wire, resident like the service. */
export const SEND_WIRE: ToolWire = {
  "name": "send",
  "description": "Mail a note into a suspended context (a saved process record). One-way: the note joins the image's mail and delivers as an input when that context is next switched in — nothing runs now, the recorded result is the ack. A name target (such as caller) follows the mailed image; a raw sha256:… address pins, and the result spells the successor to bind.",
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
 * image lands (an address is a function of content, so mailing a process
 * mints a new process value); delivery is the switch-in's act. A name
 * used as the target follows the successor by re-bind; a raw address
 * pins, so the pair spells the successor for the sender to file. The ack
 * is the recorded pair — enqueued, never answered: send activates
 * nothing, and the target reads its mail on its next slice.
 *
 * The successor's address rides the result as a json string, never a
 * typed block part: the pair commits before the appends, and a typed
 * edge may only point into the past. */
export const monitorSend = (): Handler => {
  return ({ read, registers, args }) => {
    const input = argsOf(args)
    const to = typeof input["to"] === "string" ? input["to"] : undefined
    const note = typeof input["input"] === "string" ? input["input"] : undefined
    if (to === undefined) {
      return failure("send_target_missing", {
        expected: 'send { to: process name or address, input: "the note" } mails a suspended context',
      })
    }
    if (note === undefined || note === "") {
      return failure("send_note_missing", {
        expected: "input: the note to mail — it delivers as an input when the target is next switched in",
      })
    }
    const target = resolve(read, registers, to)
    const block = target === undefined ? undefined : read(target)
    if (target === undefined || block === undefined) {
      return failure("send_target_unknown", { observed: to.slice(0, 80), expected: "the address or name of a saved process record" })
    }
    const image = processOf(block.body)
    if (image === undefined) {
      return failure("process_invalid", { observed: target, hint: PROCESS_HINT })
    }
    const mailed = imageDraft({ ...image, mail: [...(image.mail ?? []), note] })
    const successor = idOf(mailed)
    const named = readHashText(to) === undefined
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
}
