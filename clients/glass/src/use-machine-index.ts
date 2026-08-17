import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import { BerryApi, type HeadEntry, type MapEntryView } from "../../packages/protocol/api"
import { subscribeNotices } from "./notices"
import { liveProcessIdsOf, liveViewsOf, streamOf, surfacesOf, type LiveViewEntry, type StreamEntry, type SurfaceName } from "./panes"

/**
 * THE MACHINE INDEX: what the navigator lists — every head the machine
 * holds and every `surface/*` name any head's fold presents, plus the
 * live busy set. One reading for the whole shell: the index rides the
 * one notice hub (a settled head re-reads /heads and the settled
 * head's /map; a state notice moves the busy set). There is no
 * polling road — the wire is WebSocket, every platform has it, and a
 * torn wire re-reads on reconnect. The machine stays the SSOT — this
 * hook holds no derived truth a door does not serve.
 */

export type MachineIndex = Readonly<{
  heads: readonly HeadEntry[] | undefined
  surfaces: readonly SurfaceName[]
  /** §11.17: every published live view — url resolved through the
   * /processes door, gone with its process; a `processes` notice
   * re-reads. */
  views: readonly LiveViewEntry[]
  /** §12: every LIVE process id, view or not — a surface slot naming
   * a viewless live process says "no view published", never "ended". */
  liveProcesses: ReadonlySet<string>
  /** docs/LIVE.md: every head's stream door, facts verbatim — what
   * the shell assembles from them is the application's own. */
  streams: readonly StreamEntry[]
  /** docs/LIVE.md: the composition's admitted streaming model — the
   * fact the shell's deterministic dial selects; undefined when none. */
  liveModel: Readonly<{ provider: string; model: string; language?: string }> | undefined
  /** §8.4: each head's folded map, the door's own canonical order —
   * the navigator's MAP region lists the center head's entries, so a
   * standing thing is one tap from its inspector (and its export). */
  maps: ReadonlyMap<string, readonly MapEntryView[]>
  busyHeads: ReadonlySet<string>
  /** §5.13: the record line /heads names — the identity the shell
   * scopes its glass-local memory to; undefined until the door answers. */
  line: string | undefined
  /** One deliberate re-read of the index doors — for a gesture whose
   * effect the notice wire does not announce (a model selection); the
   * machine stays the SSOT, this only asks it again NOW. */
  refresh: () => void
}>

export const useMachineIndex = (serverUrl: string): MachineIndex => {
  const api = useMemo(() => new BerryApi(serverUrl), [serverUrl])
  const [heads, setHeads] = useState<readonly HeadEntry[]>()
  const [surfaces, setSurfaces] = useState<readonly SurfaceName[]>([])
  const [maps, setMaps] = useState<ReadonlyMap<string, readonly MapEntryView[]>>(new Map())
  const [views, setViews] = useState<readonly LiveViewEntry[]>([])
  const [streams, setStreams] = useState<readonly StreamEntry[]>([])
  const [liveProcesses, setLiveProcesses] = useState<ReadonlySet<string>>(new Set())
  const [busyHeads, setBusyHeads] = useState<ReadonlySet<string>>(new Set())
  const [line, setLine] = useState<string>()
  const [liveModel, setLiveModel] = useState<Readonly<{ provider: string; model: string; language?: string }>>()
  const requestRefresh = useRef<() => void>(() => {})

  useEffect(() => {
    let active = true
    let currentMaps = new Map<string, readonly MapEntryView[]>()
    let currentViews = new Map<string, readonly LiveViewEntry[]>()
    let currentStreams = new Map<string, readonly StreamEntry[]>()
    let currentLive = new Map<string, readonly string[]>()
    let fullRefresh = false
    let running = false
    const dirtyHeads = new Set<string>()

    // Settlement usually changes one head. Re-read its fold plus /heads
    // (which discovers a newly spawned head), instead of re-reading every
    // head's map after every pass. Bursts coalesce behind one sweep.
    const pump = async (): Promise<void> => {
      if (running) return
      running = true
      while (active && (fullRefresh || dirtyHeads.size > 0)) {
        const all = fullRefresh
        fullRefresh = false
        const dirty = new Set(dirtyHeads)
        dirtyHeads.clear()
        try {
          const page = await api.heads()
          const names = new Set(page.heads.map((entry) => entry.name))
          const targets = page.heads
            .map((entry) => entry.name)
            .filter((name) => all || dirty.has(name) || !currentMaps.has(name))
          const folds = await Promise.all(
            targets.map(async (name): Promise<readonly [string, readonly MapEntryView[], readonly LiveViewEntry[], readonly StreamEntry[], readonly string[]]> => {
              try {
                const [store, processes] = await Promise.all([api.map(name), api.processes(name)])
                return [name, store.entries, liveViewsOf(name, page.line, processes), streamOf(name, page.line, processes), liveProcessIdsOf(processes)]
              } catch {
                return [name, [], [], [], []] // a closed head's doors may refuse; the head row stands
              }
            }),
          )
          if (!active) return
          const next = new Map([...currentMaps].filter(([name]) => names.has(name)))
          const nextViews = new Map([...currentViews].filter(([name]) => names.has(name)))
          const nextStreams = new Map([...currentStreams].filter(([name]) => names.has(name)))
          const nextLive = new Map([...currentLive].filter(([name]) => names.has(name)))
          for (const [name, entries, live, streamed, ids] of folds) {
            next.set(name, entries)
            nextViews.set(name, live)
            nextStreams.set(name, streamed)
            nextLive.set(name, ids)
          }
          currentMaps = next
          currentViews = nextViews
          currentStreams = nextStreams
          currentLive = nextLive
          setHeads(page.heads)
          setSurfaces(page.heads.flatMap((entry) => surfacesOf(entry.name, next.get(entry.name) ?? [])))
          setMaps(new Map(next))
          setViews([...nextViews.values()].flat())
          setStreams([...nextStreams.values()].flat())
          setLiveProcesses(new Set([...nextLive.values()].flat()))
          setLine(page.line)
          setLiveModel(page.live)
          // §10.7: the busy mirror heals from the served verdict on every
          // re-read (reconnect included) — the notice fold below only
          // narrows latency between reads, never outlives them.
          setBusyHeads(new Set(page.heads.filter((entry) => entry.busy).map((entry) => entry.name)))
        } catch {
          // The next notice re-asks; the machine stays the truth.
        }
      }
      running = false
    }
    const refresh = (head?: string): void => {
      if (head === undefined) fullRefresh = true
      else dirtyHeads.add(head)
      void pump()
    }
    requestRefresh.current = () => refresh()
    refresh()
    let connected = false
    let missedNotices = false
    const unsubscribe = subscribeNotices(serverUrl, {
      state: (ok) => {
        if (!ok) {
          if (connected) missedNotices = true
          return
        }
        if (missedNotices) refresh()
        connected = true
        missedNotices = false
      },
      notice: (notice) => {
        if (!active) return
        if (notice.kind === "settled") refresh(notice.head)
        // §11.17: the register moved — one invalidation, re-read the door.
        if (notice.kind === "processes") refresh(notice.head)
        // §7.7/§10.6: the queue moved without a settlement (an
        // interrupt's flush, an enqueue) — the navigator's counts
        // re-read the same doors.
        if (notice.kind === "queue") refresh(notice.head)
        if (notice.kind === "state") {
          setBusyHeads((prior) => {
            if (prior.has(notice.head) === notice.state.busy) return prior
            const next = new Set(prior)
            if (notice.state.busy) next.add(notice.head)
            else next.delete(notice.head)
            return next
          })
        }
      },
    })
    return () => {
      active = false
      requestRefresh.current = () => {}
      unsubscribe()
    }
  }, [api, serverUrl])

  const refresh = useCallback(() => requestRefresh.current(), [])
  return { heads, surfaces, views, streams, liveModel, liveProcesses, maps, busyHeads, line, refresh }
}
