import { useEffect, useMemo, useState } from "react"
import type { Notice, TracePage, WireBlock } from "../../../server/wire.ts"
import { Api, FaultError, faultLine } from "./api.ts"
import { connectNotices, pump } from "./notices.ts"
import { recordOf } from "./record.ts"

/**
 * The machine handle: one Api, one notice wire, one trace page. Every tape
 * notice re-reads the page through a level-triggered pump. The machine is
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
  teaching: string | undefined
  clearTeaching: () => void
  /** The seat catalog, read off the tape's own `models` tree. */
  models: readonly string[]
  /** The seat answering now: the pinned name, else the operator's default. */
  currentModel: string
  /** Ask the machine to move its compute seat — the operator's words,
   * the machine's own bind: the trace records the act. */
  pickModel: (name: string) => void
  send: (text: string, attachments?: readonly Readonly<{ block: string; name?: string }>[]) => Promise<boolean>
  interrupt: () => Promise<void>
}>

export const useMachine = (serverUrl: string): MachineHandle => {
  const api = useMemo(() => new Api(serverUrl), [serverUrl])
  const [live, setLive] = useState(false)
  const [page, setPage] = useState<TracePage>()
  const [lastFault, setLastFault] = useState<string>()
  const [teaching, setTeaching] = useState<string>()

  const refresh = useMemo(
    () =>
      pump(async () => {
        setPage(await api.trace())
      }),
    [api],
  )

  useEffect(() => {
    setPage(undefined)
    setTeaching(undefined)
    refresh()
    const dispose = connectNotices(
      api.eventsUrl(),
      (notice: Notice) => {
        if (notice.kind === "tape") refresh()
        else if (notice.kind === "fault") setLastFault(faultLine(notice))
      },
      (isLive) => {
        setLive(isLive)
        if (isLive) refresh() // the wire returned: the page may be stale
      },
    )
    return dispose
  }, [api, refresh])

  // the seat catalog: the `models` tree stands on the tape; the glass
  // reads it through the closure door and inverts the manifest so a
  // pinned leaf resolves back to its name
  const [seats, setSeats] = useState<Readonly<{ names: readonly string[]; byLeaf: Readonly<{ [hash: string]: string }> }>>({
    names: [],
    byLeaf: {},
  })
  const modelsRoot = page?.state.bindings["models"]
  useEffect(() => {
    if (modelsRoot === undefined) return
    let stale = false
    void api
      .closure(modelsRoot)
      .then((held) => {
        if (stale) return
        const root = held.records.find((record) => record.id === modelsRoot)
        if (root === undefined || root.body.kind !== "data") return
        for (const part of root.body.content) {
          const manifest = part.kind === "json" ? (recordOf(recordOf(part.value)?.["tree"]) as { [name: string]: string } | undefined) : undefined
          if (manifest === undefined) continue
          setSeats({
            names: Object.keys(manifest).sort(),
            byLeaf: Object.fromEntries(Object.entries(manifest).map(([name, leaf]) => [leaf, name])),
          })
          return
        }
      })
      .catch(() => undefined) // the bar shows the default seat; the next page retries
    return () => {
      stale = true
    }
  }, [api, modelsRoot])
  const descriptors = useMemo(() => new Map((page?.descriptors ?? []).map((block) => [block.id, block])), [page])
  const pinned = page?.state.config.model
  const currentModel = pinned !== undefined ? (seats.byLeaf[pinned] ?? pinned.replace("sha256:", "").slice(0, 8)) : (page?.model ?? "…")

  const teach = (error: unknown): void => {
    setTeaching(error instanceof FaultError ? error.message : String(error))
  }

  return {
    api,
    live,
    page,
    descriptors,
    lastFault,
    teaching,
    clearTeaching: () => setTeaching(undefined),
    models: seats.names,
    currentModel,
    pickModel: (name) => {
      void api.send(`bind model models/${name}`).catch((error: unknown) => teach(error))
    },
    send: async (text, attachments) => {
      try {
        await api.send(text, attachments)
        return true
      } catch (error) {
        teach(error)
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
