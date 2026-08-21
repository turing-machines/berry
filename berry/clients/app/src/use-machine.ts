import { useEffect, useMemo, useState } from "react"
import type { Notification, TracePage, WireStreamEvent, WireBlock } from "../../../server/wire.ts"
import { Api, FaultError, faultLine, type MediaRef } from "./api.ts"
import { connectNotifications, pump } from "./notifications.ts"
import { recordOf } from "./record.ts"

/**
 * The machine handle: one Api, one notification wire, one trace page. Every tape
 * notification re-reads the page through a level-triggered pump. The machine is
 * the only truth — no optimistic mirrors anywhere.
 */

export type MachineHandle = Readonly<{
  api: Api
  live: boolean
  page: TracePage | undefined
  /** The page's descriptors keyed by address — the one lookup every
   * gallery and pane draws through, derived here once per page. */
  descriptors: ReadonlyMap<string, WireBlock>
  lastFault: string | undefined
  diagnostic: string | undefined
  clearDiagnostic: () => void
  /** The model catalog, read off the tape's own `models` tree. */
  models: readonly string[]
  /** The model answering now: the pinned name, else the operator's default. */
  currentModel: string
  /** THE TRANSIENT: the pass in flight — the model's words as they form
   * and the volume of its reasoning — under the turn it stands on.
   * Provisional: drawn as a ghost, replaced by the record the tape
   * notification brings; a cut withdraws it. */
  stream: Readonly<{ turn?: string; text: string; reasoning: number }> | undefined
  /** Ask the machine to move its compute model — the operator's words,
   * the machine's own bind: the trace records the act. */
  pickModel: (name: string) => void
  send: (text: string, attachments?: readonly MediaRef[]) => Promise<boolean>
  interrupt: () => Promise<void>
}>

export const useMachine = (serverUrl: string): MachineHandle => {
  const api = useMemo(() => new Api(serverUrl), [serverUrl])
  const [live, setLive] = useState(false)
  const [page, setPage] = useState<TracePage>()
  const [lastFault, setLastFault] = useState<string>()
  const [diagnostic, setDiagnostic] = useState<string>()

  const refresh = useMemo(
    () =>
      pump(async () => {
        setPage(await api.trace())
      }),
    [api],
  )

  useEffect(() => {
    setPage(undefined)
    setDiagnostic(undefined)
    refresh()
    const dispose = connectNotifications(
      api.eventsUrl(),
      (notification: Notification) => {
        if (notification.kind === "tape") refresh()
        else if (notification.kind === "fault") setLastFault(faultLine(notification))
      },
      (isLive) => {
        setLive(isLive)
        if (isLive) refresh() // the wire returned: the page may be stale
      },
    )
    return dispose
  }, [api, refresh])

  // the model catalog: the `models` tree stands on the tape; the client
  // reads it through the closure endpoint and inverts the manifest so a
  // pinned leaf resolves back to its name
  const [catalogTree, setCatalogTree] = useState<Readonly<{ names: readonly string[]; byLeaf: Readonly<{ [hash: string]: string }> }>>({
    names: [],
    byLeaf: {},
  })
  const modelsRoot = page?.state.bindings["models"]
  useEffect(() => {
    if (modelsRoot === undefined) return
    let stale = false
    void api
      .closure(modelsRoot)
      .then((records) => {
        if (stale) return
        const root = records[records.length - 1] // the closure read back ends at its root
        if (root === undefined || root.body.kind !== "data") return
        for (const part of root.body.content) {
          const manifest = part.kind === "json" ? (recordOf(recordOf(part.value)?.["tree"]) as { [name: string]: string } | undefined) : undefined
          if (manifest === undefined) continue
          setCatalogTree({
            names: Object.keys(manifest).sort(),
            byLeaf: Object.fromEntries(Object.entries(manifest).map(([name, leaf]) => [leaf, name])),
          })
          return
        }
      })
      .catch(() => undefined) // the bar shows the default model; the next page retries
    return () => {
      stale = true
    }
  }, [api, modelsRoot])
  // the stream endpoint: server-sent events where the platform has them;
  // native client without EventSource simply sees no ghost
  const [stream, setStream] = useState<Readonly<{ turn?: string; text: string; reasoning: number }>>()
  useEffect(() => {
    const Source = (globalThis as { EventSource?: typeof EventSource }).EventSource
    if (Source === undefined) return
    const source = new Source(api.streamUrl())
    source.onmessage = (event: MessageEvent) => {
      let notification: WireStreamEvent
      try {
        notification = JSON.parse(String(event.data)) as WireStreamEvent
      } catch {
        return
      }
      if (notification.kind === "abort") setStream(undefined)
      else if (notification.kind === "done") return // the record follows: the tape notification replaces the ghost
      else {
        setStream((held) => {
          const same = held !== undefined && held.turn === notification.turn ? held : { ...(notification.turn === undefined ? {} : { turn: notification.turn }), text: "", reasoning: 0 }
          return notification.kind === "delta" ? { ...same, text: same.text + notification.text } : { ...same, reasoning: notification.chars }
        })
      }
    }
    return () => source.close()
  }, [api])
  // the ghost dies with the record: a page whose tip moved past the
  // ghost's turn carries the words themselves
  useEffect(() => {
    if (page !== undefined && stream !== undefined && page.tip !== stream.turn) setStream(undefined)
  }, [page, stream])
  const descriptors = useMemo(() => new Map((page?.descriptors ?? []).map((block) => [block.id, block])), [page])
  const pinned = page?.state.config.model
  const currentModel = pinned !== undefined ? (catalogTree.byLeaf[pinned] ?? pinned.replace("sha256:", "").slice(0, 8)) : (page?.model ?? "…")

  const diagnose = (error: unknown): void => {
    setDiagnostic(error instanceof FaultError ? error.message : String(error))
  }

  return {
    api,
    live,
    page,
    descriptors,
    lastFault,
    diagnostic,
    clearDiagnostic: () => setDiagnostic(undefined),
    models: catalogTree.names,
    currentModel,
    stream,
    pickModel: (name) => {
      void api.send(`bind model models/${name}`).catch((error: unknown) => diagnose(error))
    },
    send: async (text, attachments) => {
      try {
        await api.send(text, attachments)
        return true
      } catch (error) {
        diagnose(error)
        return false
      }
    },
    interrupt: async () => {
      try {
        await api.interrupt()
      } catch {
        /* 409: nothing runs — the stop of an idle machine is a quiet no-op */
      }
    },
  }
}
