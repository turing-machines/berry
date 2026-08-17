import type { JsonValue } from "../core/json.ts"
import { asFault, isFault } from "../core/fault.ts"
import { processIdFrom } from "../core/names.ts"
import { decodeSpawnViewAsk } from "../core/process.ts"
import type { RecordSnapshot } from "../core/store-model.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import { materializePipe, projectSpawnProgram } from "./projection.ts"
import type { MaterializeSource } from "./projection.ts"
import type { ProcessManager } from "./process-manager.ts"
import { PROCESS_UNKNOWN } from "./process-manager.ts"
import { STDIN_CLOSED } from "./process-session.ts"
import { SYS_SPAWN, SYS_STDIN, SYS_STOP } from "./systool-table.ts"
import type { SystoolHandler } from "./systools.ts"
import { requirePin } from "./systools.ts"

/**
 * The Computer systool handlers (§15): wired to the one ProcessManager
 * and granted only when composition supplies the capability (§19.6).
 * Handlers consume the pins and never re-resolve (§15.2); every
 * operation starts only after its canonical call committed (§14.15 —
 * the Step settles calls before dispatch).
 */
export const computerSystools = (
  manager: ProcessManager,
  blobs: BlobStore,
): Readonly<{ [tool: string]: SystoolHandler }> => {
  const sourceAt = (at: RecordSnapshot): MaterializeSource => ({
    block: (id) => at.block(id),
    blobBytes: (blob) => blobs.get(blob),
  })

  return {
    /** §13.1/§15.5: the pinned block projects into a Program and the
     * launch mints the ProcessId from the launching Head and call; the
     * ack follows the §11.5 launch watch, so a launch death lands its
     * exit before this call settles. */
    [SYS_SPAWN]: async ({ call, message, ownHead, records }) => {
      // §13.2: the spawn door reads the command lane — ONE line IS a
      // command; routing and kinds keep the strict reader.
      const program = await projectSpawnProgram(sourceAt(await records.snapshot()), requirePin(message.targets, "block"))
      const input = message.input as Readonly<{ [key: string]: JsonValue }>
      const args = (input["args"] ?? []) as readonly string[] // admission validated the shape (§14.6)
      // §12.8: the view ask was admission-validated too — the one
      // charitable reader normalized label and raise.
      const view = decodeSpawnViewAsk(input["view"])
      const process = await manager.launch(ownHead, call.id, program, args, view === undefined ? undefined : { view })
      return { value: process }
    },

    /** §15.6: data, and the declared end — never an implicit EOF.
     * `written` is the accepted count equal to the full materialized
     * length; a fault before the pipe is plain — bytes that may have
     * crossed settle indeterminate, never partial success. `end: true`
     * closes stdin after the full write, so the program sees EOF and
     * finishes on its own: a live cat > file received 2.5 MB, wrote them
     * all, and hung forever because the hint taught two gestures of a
     * three-act ritual — the end rides the last write instead. An
     * uncertain write never closes: the model decides on uncertainty. */
    [SYS_STDIN]: async ({ message, records, signal }) => {
      const input = message.input as Readonly<{ [key: string]: JsonValue }>
      const process = processIdFrom(typeof input["process"] === "string" ? input["process"] : "")
      const materialized = await materializePipe(sourceAt(await records.snapshot()), requirePin(message.targets, "block"))
      // §15.6 `line: true`: the declared line terminator — a trailing \n
      // inside a value is exactly the byte a stochastic emitter drops (a
      // live model failed to land it three times in one dialogue and
      // built theories about the machine stripping it); the declaration
      // makes the frame's end deterministic instead of a spelling.
      const bytes =
        input["line"] === true && (materialized.length === 0 || materialized[materialized.length - 1] !== 0x0a)
          ? (() => {
              const framed = new Uint8Array(materialized.length + 1)
              framed.set(materialized)
              framed[materialized.length] = 0x0a
              return framed
            })()
          : materialized
      try {
        const written = await manager.write(process, bytes, signal)
        if (written !== bytes.byteLength) {
          // §15.1/§15.6: `written` is the accepted count equal to the full
          // materialized length — a short write is uncertainty, never
          // partial success.
          return { indeterminate: { code: "stdin_uncertain", detail: { expected: bytes.byteLength, written } } }
        }
        if (input["end"] === true) await manager.closeStdin(process)
        return { value: written }
      } catch (error) {
        if (isFault(error) && (error.fault.code === PROCESS_UNKNOWN || error.fault.code === STDIN_CLOSED)) {
          throw error // nothing crossed the boundary
        }
        return { indeterminate: asFault(error, "stdin_uncertain") }
      }
    },

    /** §15.8 through the manager's stop law (process-manager.ts): stop
     * ENSURES not-running — a durable `exit` proves termination, and a
     * REAL id whose session is already gone IS the ensured state (death
     * stopped it first); only a lost terminal records uncertainty and
     * settles indeterminate. */
    [SYS_STOP]: async ({ message }) => {
      const input = message.input as Readonly<{ [key: string]: JsonValue }>
      const process = processIdFrom(typeof input["process"] === "string" ? input["process"] : "")
      const terminal = await manager.stop(process)
      if (terminal === "lost") {
        return {
          indeterminate: {
            code: "process_lost",
            detail: { process, hint: "no exit was observed; treat the process state as unknown" },
          },
        }
      }
      return { value: process }
    },
  }
}
