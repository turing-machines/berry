import { useEffect, useMemo, useRef, useState } from "react"
import type { HeadsPage, Notice } from "../../../server/wire.ts"
import { Api } from "./api.ts"
import { connectNotices, pump } from "./notices.ts"

/**
 * The machine handle: one Api, one notice wire, one heads page. Tape
 * notices fan out to per-head subscribers; the heads page re-reads through
 * a level-triggered pump. The machine is the only truth — no optimistic
 * mirrors anywhere.
 */

export type MachineHandle = Readonly<{
  api: Api
  live: boolean
  page: HeadsPage | undefined
  lastFault: string | undefined
  subscribe: (head: string, wake: () => void) => () => void
  refresh: () => void
}>

export const useMachine = (serverUrl: string): MachineHandle => {
  const api = useMemo(() => new Api(serverUrl), [serverUrl])
  const [live, setLive] = useState(false)
  const [page, setPage] = useState<HeadsPage>()
  const [lastFault, setLastFault] = useState<string>()
  const subscribers = useRef(new Map<string, Set<() => void>>())

  // STABLE identity: subscribe touches only the ref, so its identity never
  // changes — effects downstream may depend on it without re-running on
  // every render (an unstable handle once looped the whole app: setPage →
  // render → new handle → effect resets → fetch → setPage …)
  const subscribe = useMemo(
    () =>
      (head: string, wake: () => void): (() => void) => {
        let wakes = subscribers.current.get(head)
        if (wakes === undefined) {
          wakes = new Set()
          subscribers.current.set(head, wakes)
        }
        wakes.add(wake)
        return () => {
          wakes.delete(wake)
        }
      },
    [],
  )

  const refresh = useMemo(
    () =>
      pump(async () => {
        setPage(await api.heads())
      }),
    [api],
  )

  useEffect(() => {
    setPage(undefined)
    refresh()
    const dispose = connectNotices(
      api.eventsUrl(),
      (notice: Notice) => {
        if (notice.kind === "tape") {
          refresh()
          const wakes = subscribers.current.get(notice.head)
          if (wakes !== undefined) for (const wake of wakes) wake()
        } else if (notice.kind === "fault") {
          setLastFault(notice.hint === undefined ? notice.code : `${notice.code} — ${notice.hint}`)
        }
      },
      (isLive) => {
        setLive(isLive)
        if (isLive) refresh() // the wire returned: every door may be stale
      },
    )
    return dispose
  }, [api, refresh])

  return { api, live, page, lastFault, refresh, subscribe }
}
