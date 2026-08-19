import type { Hash } from "../tape/hash.ts"
import { isJsonRecord, readHashText } from "../tape/hash.ts"
import type { Body, Content, Draft } from "../tape/block.ts"
import { draftOf, idOf } from "../tape/block.ts"
import type { Handler, RegisterWrite } from "../machine/instructions.ts"
import { argsOf, failure, resolve } from "../machine/instructions.ts"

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
  return draftOf({ kind: "data", content }, "machine")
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
      const delivered = draftOf({ kind: "input", content: [{ kind: "text", text }] }, "machine", moment)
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
            saved: idOf(saved) as string,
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
