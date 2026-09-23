import type { Model } from "../model.ts"
import { parseJson } from "../utils/parse-json.cjs"
import type { Memory } from "../memory/memory.ts"
import { Address } from "../memory/address.ts"
import { visibleAddress } from "../processor/invocation.ts"
import { parseReference, reference } from "../processor/references.ts"
import { decodeJson, encodeJson, isJsonObject, jsonObject, type Json } from "../utils/json.ts"
import { SPEECH_RATE } from "../world/audio.ts"
import type { Recordings } from "../world/recordings.ts"
import type { World } from "../world/world.ts"
import { clipTranscript, spokenLine, unheardLine } from "./transcript.ts"

/** The speech exchange ends with its persisted transcript. It uses the ordinary Model stop contract. */
export const recordingModel = (memory: Memory, recordings: Recordings, world: () => Pick<World, "subscribe">): Model => ({
  generate: async (context, signal) => {
    const argument = jsonObject(parseJson(context.argument?.text ?? "null", { repair: false }), "recording argument")
    const session = reference(Address.parse(context.request))
    let id = typeof argument["recording"] === "string" ? reference(visibleAddress(context, argument["recording"], "recording", address => memory.get(address) !== undefined)) : undefined
    const source = await new Promise<Address>((resolve, reject) => {
      let unsubscribe: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined, settled = false
      const done = (error?: unknown, value?: Address): void => {
        if (settled) return
        settled = true
        unsubscribe?.()
        if (timer !== undefined) clearTimeout(timer)
        signal?.removeEventListener("abort", aborted)
        if (value !== undefined) resolve(value); else reject(error)
      }
      const aborted = (): void => done(signal!.reason)
      const check = (): void => {
        try {
          if (id === undefined) {
            for (const address of recordings.list(true)) {
              const manifest = jsonObject(decodeJson(memory.get(address)!.data()), "recording")
              const metadata = typeof manifest["metadata"] === "string" ? jsonObject(decodeJson(memory.get(parseReference(manifest["metadata"], "metadata"))!.data()), "metadata") : {}
              if (metadata["session"] === session && typeof manifest["id"] === "string") { id = manifest["id"]; break }
            }
            if (id === undefined) return
            if (timer !== undefined) clearTimeout(timer)
            timer = setTimeout(() => done(new Error("recording wait expired")), 8 * 60 * 60_000 + 60_000)
            timer.unref()
          }
          const snapshot = recordings.snapshot(id)
          if (jsonObject(decodeJson(memory.get(snapshot)!.data()), "recording")["status"] === "closed") done(undefined, snapshot)
        } catch (error) { done(error) }
      }
      if (signal?.aborted) { done(signal.reason); return }
      signal?.addEventListener("abort", aborted, { once: true })
      try { unsubscribe = world().subscribe(check) } catch (error) { done(error) }
      if (settled) { unsubscribe?.(); return }
      timer = setTimeout(() => done(new Error(id === undefined ? "media client did not attach within 60 seconds" : "recording wait expired")), id === undefined ? 60_000 : 8 * 60 * 60_000 + 60_000)
      timer.unref()
      check()
    })
    signal?.throwIfAborted()
    return { items: [{ kind: "data", mediaType: "application/json", data: encodeJson(recordingTranscript(memory, source)) }], made: [source.toString()], finishReason: "stop" }
  },
})

/** The transcript is reconstructed from the immutable chunks, never a second in-process copy. */
export const recordingTranscript = (memory: Memory, source: Address): Record<string, Json> => {
  const manifest = jsonObject(decodeJson(memory.get(source)!.data()), "recording")
  const metadata = typeof manifest["metadata"] === "string" ? jsonObject(decodeJson(memory.get(parseReference(manifest["metadata"], "metadata"))!.data()), "metadata") : {}
  const lines: string[] = []
  let tail = manifest["tail"]
  for (let count = 0; tail !== undefined; count++) {
    if (count >= 100_000) throw new Error("recording transcript exceeds its chunk bound")
    const chunk = jsonObject(decodeJson(memory.get(parseReference(tail, "recording tail"))!.data()), "recording chunk")
    const value = jsonObject(decodeJson(memory.get(parseReference(chunk["value"], "chunk value"))!.data()), "capture chunk")
    if (value["kind"] === "utterance" && typeof value["text"] === "string" && typeof value["start"] === "number") {
      const who = isJsonObject(value["owner"]) ? value["owner"]["label"] : undefined
      // What the computer played (the other side of a call, a video) is never the person, whoever speaks in it.
      lines.push(spokenLine(value["played"] === true ? "computer" : who === "owner" ? "you" : who === "other" ? "someone" : "unknown voice", value["text"], value["start"] / SPEECH_RATE))
    } else if (value["kind"] === "gap" && typeof value["reason"] === "string" && typeof value["start"] === "number" && typeof value["end"] === "number") lines.push(unheardLine(value["reason"], value["start"] / SPEECH_RATE, value["end"] / SPEECH_RATE))
    tail = chunk["previous"]
  }
  return { source: reference(source), ...(typeof metadata["began"] === "string" ? { began: metadata["began"] } : {}), ...clipTranscript(lines.reverse()) }
}
