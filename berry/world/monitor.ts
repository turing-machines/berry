import type { Hash } from "../tape/hash.ts"
import type { Body, Content, Draft } from "../tape/block.ts"
import { draftOf, idOf } from "../tape/block.ts"
import type { Handler, RegisterWrite } from "../machine/instructions.ts"
import { failure, resolve } from "../machine/instructions.ts"

/**
 * The monitor (§13): programs over the tape, never atoms of the machine.
 * Its first service — `switch` — is an extracode: entered by trap like any
 * instrument, implemented as software over what the machine already gives
 * a handler (read, register writes, appends, the trap frame). A process is
 * a register image; the image lives as a standing data record, so the
 * monitor's state derives from the tape and survives power-off.
 *
 * The one image is the pair (system, after): the program and the window.
 * The mask and the bindings deliberately stay OUTSIDE the image — the mask
 * because restoring a wider saved mask would widen it (attenuation is
 * monotone, §7); the bindings because they are the shared return-register
 * plane: `returned` crosses the switch, which is the whole point.
 */

/** The process-record convention, load-bearing like the tree manifest:
 * a standing data record whose json part carries { process: { system?,
 * after? } } — a saved register image. */
export const processOf = (body: Body): Readonly<{ system?: Hash; after?: Hash }> | undefined => {
  if (body.kind !== "data") return undefined
  for (const part of body.content) {
    if (part.kind === "json" && typeof part.value === "object" && part.value !== null && !Array.isArray(part.value)) {
      const held = (part.value as { readonly [key: string]: unknown })["process"]
      if (typeof held === "object" && held !== null && !Array.isArray(held)) {
        const image = held as { readonly [key: string]: unknown }
        return {
          ...(typeof image["system"] === "string" ? { system: image["system"] as Hash } : {}),
          ...(typeof image["after"] === "string" ? { after: image["after"] as Hash } : {}),
        }
      }
    }
  }
  return undefined
}

/** The image as a standing record: json for the reader, typed block parts
 * for the exposure law — the record's closure carries the declaration. */
const imageDraft = (image: Readonly<{ system?: Hash; after?: Hash }>): Draft => {
  const content: Content = [
    {
      kind: "json",
      value: {
        process: {
          ...(image.system === undefined ? {} : { system: image.system as string }),
          ...(image.after === undefined ? {} : { after: image.after as string }),
        },
      },
    },
    ...(image.system === undefined ? [] : [{ kind: "block" as const, block: image.system }]),
  ]
  return draftOf({ kind: "data", content }, "machine")
}

const argsOf = (args: unknown): { readonly [key: string]: unknown } =>
  typeof args === "object" && args !== null && !Array.isArray(args) ? (args as { readonly [key: string]: unknown }) : {}

/** switch: save the current process as a record, write the registers from
 * the target — spawn on a declaration ({system}) with a window starting
 * here, or restore a saved image verbatim ({to}). The pair lands as the
 * new context's first sight, so its content IS the handoff. */
export const monitorSwitch = (): Handler => {
  return ({ read, registers, args, call }) => {
    const input = argsOf(args)
    const toRaw = typeof input["to"] === "string" ? (input["to"] as string) : undefined
    const systemRaw = typeof input["system"] === "string" ? (input["system"] as string) : undefined
    if (toRaw === undefined && systemRaw === undefined) {
      return failure("switch_target_missing", {
        expected: "switch { system: declaration } spawns a fresh context; switch { to: saved-process-address } restores one",
      })
    }

    // the target image
    let image: Readonly<{ system?: Hash; after?: Hash }>
    let switched: string
    if (toRaw !== undefined) {
      const target = resolve(read, registers, toRaw)
      if (target === undefined || read(target) === undefined) {
        return failure("switch_target_unknown", { observed: toRaw.slice(0, 80), expected: "the address or name of a saved process record" })
      }
      const held = processOf((read(target) as NonNullable<ReturnType<typeof read>>).body)
      if (held === undefined) {
        return failure("process_invalid", { observed: target, hint: "a process record is standing data with { process: { system, after } }" })
      }
      image = held
      switched = target as string
    } else {
      const system = resolve(read, registers, systemRaw as string)
      if (system === undefined || read(system) === undefined) {
        return failure("switch_target_unknown", { observed: (systemRaw as string).slice(0, 80), expected: "the address, name or path of a declaration" })
      }
      image = { system, after: call } // a fresh context: its window starts at this very call
      switched = system as string
    }

    // save the caller's image verbatim — the monitor's state is a record
    const saved = imageDraft({
      ...(registers.system === undefined ? {} : { system: registers.system }),
      ...(registers.after === undefined ? {} : { after: registers.after }),
    })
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

    // the first activation of the fresh context rides the same commit
    if (typeof input["input"] === "string" && input["input"] !== "") {
      appends.push(draftOf({ kind: "input", content: [{ kind: "text", text: input["input"] as string }] }, "machine", call))
    }

    return {
      content: [
        {
          kind: "json",
          value: {
            switched,
            saved: idOf(saved) as string,
            note: "this reply is the new context's first sight; your registers now hold `caller` (the saved image — switch { to: \"caller\" } goes back) and `returned` (the block the caller stood on — load it to read what came before)",
          },
        },
      ],
      appends,
      writes,
    }
  }
}
