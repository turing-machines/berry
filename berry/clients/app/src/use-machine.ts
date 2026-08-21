import { useEffect, useMemo, useState } from "react"
import type { Notification, TracePage, WireStreamEvent, WireBlock } from "../../../server/wire.ts"
import type { Activity, Transient } from "./activity.ts"
import { activityOf, transientOf } from "./activity.ts"
import { Api, FaultError, type MediaRef } from "./api.ts"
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
  diagnostic: string | undefined
  clearDiagnostic: () => void
  /** The model catalog, read off the tape's own `models` tree. */
  models: readonly string[]
  /** The model answering now: the pinned name, else the operator's default. */
  currentModel: string
  /** THE ACTIVITY (activity.ts): what the machine is doing now — one
   * derivation from the page (the tape's truth) and the transient (the
   * cycle in flight); provisional where the transient is, exact where the
   * tape is. Every gauge draws through here. */
  activity: Activity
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
  // a native client without EventSource sees the tape's truth alone
  const [transient, setTransient] = useState<Transient>()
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
      setTransient((held) => transientOf(held, notification))
    }
    return () => source.close()
  }, [api])
  // the transient dies with the record: a page whose tip moved past the
  // transient's turn carries the words themselves
  useEffect(() => {
    if (page !== undefined && transient !== undefined && page.tip !== transient.turn) setTransient(undefined)
  }, [page, transient])
  const activity = useMemo(() => activityOf(page, transient), [page, transient])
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
    diagnostic,
    clearDiagnostic: () => setDiagnostic(undefined),
    models: catalogTree.names,
    currentModel,
    activity,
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
