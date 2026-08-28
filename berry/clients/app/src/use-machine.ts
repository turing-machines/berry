import { useEffect, useMemo, useRef, useState } from "react"
import type { Notification, TracePage, WireStreamEvent, WireBlock } from "../../../server/wire.ts"
import type { Activity, Transient } from "./activity.ts"
import { activityOf, transientOf } from "./activity.ts"
import { Api, FaultError, type MediaRef } from "./api.ts"
import { NotificationConnection, RefreshPump } from "./notifications.ts"
import { recordOf } from "./record.ts"

/**
 * The machine handle: one Api, one notification wire, one trace page. Every memory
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
  /** The model catalog, read from Memory's own `models` tree. */
  models: readonly string[]
  /** The model answering now: the pinned name, else the operator's default. */
  currentModel: string
  /** THE ACTIVITY (activity.ts): what the machine is doing now — one
   * derivation from the page (Memory's truth) and the transient (the
   * cycle in flight); provisional where the transient is, exact where the
   * memory is. Every gauge draws through here. */
  activity: Activity
  /** Ask the machine to move its compute model — the operator's words,
   * the machine's own bind: the trace records the act. */
  pickModel: (name: string) => void
  send: (text: string, attachments?: readonly MediaRef[]) => Promise<boolean>
  /** An act on the one door: an `{event}` husk is the human speaking
   * through the presented control, a `{fault}` husk is the frame's
   * report of a page's death — the trace records either, the fold
   * answers events. */
  act: (view: Readonly<{ source: string; slot: number }>, report: Readonly<{ event: unknown }> | Readonly<{ fault: unknown }>) => void
  interrupt: () => Promise<void>
}>

export const useMachine = (serverUrl: string): MachineHandle => {
  const api = useMemo(() => new Api(serverUrl), [serverUrl])
  const [live, setLive] = useState(false)
  const [page, setPage] = useState<TracePage>()
  const [diagnostic, setDiagnostic] = useState<string>()
  // A command receipt is newer than every projection read already in flight.
  // This is an acceptance fence, not another account of machine state (§13).
  const projection = useRef(0)

  const refresh = useMemo(
    () =>
      new RefreshPump(async () => {
        const revision = projection.current
        const read = await api.trace()
        if (revision === projection.current) setPage(read)
      }),
    [api],
  )

  useEffect(() => {
    projection.current += 1
    setPage(undefined)
    setDiagnostic(undefined)
    refresh.wake()
    const connection = new NotificationConnection(
      api.eventsUrl(),
      (notification: Notification) => {
        if (notification.kind === "memory" || notification.kind === "activity") refresh.wake()
      },
      (isLive) => {
        setLive(isLive)
        if (isLive) refresh.wake() // the wire returned: the page may be stale
      },
    )
    connection.open()
    return () => connection.dispose()
  }, [api, refresh])

  // the model catalog root is one addressed block. The client reads that
  // entry and inverts its manifest so a pinned leaf resolves to its name.
  const [catalogTree, setCatalogTree] = useState<Readonly<{ names: readonly string[]; byLeaf: Readonly<{ [hash: string]: string }> }>>({
    names: [],
    byLeaf: {},
  })
  const modelsRoot = page?.state.bindings["models"]
  useEffect(() => {
    if (modelsRoot === undefined) return
    let stale = false
    void api
      .memory(modelsRoot)
      .then((entry) => {
        if (stale) return
        if (entry.kind !== "block") return
        const root = entry.block
        if (root.body.kind !== "data") return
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
  // a native client without EventSource sees Memory's truth alone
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
    act: (view, report) => {
      void api.act(view, report).catch((error: unknown) => diagnose(error))
    },
    interrupt: async () => {
      try {
        const receipt = await api.interrupt()
        projection.current += 1
        setPage(receipt)
      } catch (error) {
        diagnose(error)
      } finally {
        setTransient(undefined)
        // The receipt is sufficient. This trailing read heals a response lost
        // after the server performed the transition (§13).
        refresh.wake()
      }
    },
  }
}
