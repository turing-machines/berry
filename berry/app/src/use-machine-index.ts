import { useEffect, useMemo, useRef, useState } from "react"

import { BerryApi, type HeadEntry, type StoreEntryView } from "./api"
import { subscribeNotices } from "./notices"
import { screensOf, type ScreenName } from "./panes"

/**
 * THE MACHINE INDEX: what the navigator lists — every head the machine
 * holds and every `screen/*` name any head's fold presents, plus the
 * live busy set. One reading for the whole shell: the index rides the
 * one notice hub (a settled head re-reads /heads and the settled
 * head's /store; a state notice moves the busy set), and falls back to
 * slow polling only when the platform has no EventSource. The machine
 * stays the SSOT — this hook holds no derived truth a door does not
 * serve.
 */
const FALLBACK_POLL_MS = 5000

export type MachineIndex = Readonly<{
  heads: readonly HeadEntry[] | undefined
  screens: readonly ScreenName[]
  /** §8.4: each head's folded store, the door's own canonical order —
   * the navigator's STORE region lists the center head's entries, so a
   * standing thing is one tap from its inspector (and its export). */
  stores: ReadonlyMap<string, readonly StoreEntryView[]>
  busyHeads: ReadonlySet<string>
  /** §5.13: the record line /heads names — the identity the shell
   * scopes its glass-local memory to; undefined until the door answers. */
  line: string | undefined
}>

export const useMachineIndex = (serverUrl: string): MachineIndex => {
  const api = useMemo(() => new BerryApi(serverUrl), [serverUrl])
  const [heads, setHeads] = useState<readonly HeadEntry[]>()
  const [screens, setScreens] = useState<readonly ScreenName[]>([])
  const [stores, setStores] = useState<ReadonlyMap<string, readonly StoreEntryView[]>>(new Map())
  const [busyHeads, setBusyHeads] = useState<ReadonlySet<string>>(new Set())
  const [line, setLine] = useState<string>()
  const alive = useRef(true)
  const refreshSeq = useRef(0)

  useEffect(() => {
    alive.current = true
    const refresh = async (): Promise<void> => {
      // Only the newest sweep may land — two in-flight reads can
      // resolve out of order and a stale index would regress the lists.
      const seq = (refreshSeq.current += 1)
      try {
        const page = await api.heads()
        const folds = await Promise.all(
          page.heads.map(async (entry): Promise<readonly [string, readonly StoreEntryView[]]> => {
            try {
              return [entry.name, (await api.store(entry.name)).entries]
            } catch {
              return [entry.name, []] // a closed head's store may refuse; the head row stands
            }
          }),
        )
        if (!alive.current || seq !== refreshSeq.current) return
        setHeads(page.heads)
        setScreens(folds.flatMap(([name, entries]) => screensOf(name, entries)))
        setStores(new Map(folds))
        setLine(page.line)
      } catch {
        // the next notice or tick re-asks; the machine stays the truth
      }
    }
    void refresh()
    const unsubscribe = subscribeNotices(serverUrl, {
      state: (ok) => {
        if (ok) void refresh()
      },
      notice: (notice) => {
        if (!alive.current) return
        if (notice.kind === "settled") void refresh()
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
    const poll = unsubscribe === undefined ? setInterval(() => void refresh(), FALLBACK_POLL_MS) : undefined
    return () => {
      alive.current = false
      unsubscribe?.()
      if (poll !== undefined) clearInterval(poll)
    }
  }, [api, serverUrl])

  return { heads, screens, stores, busyHeads, line }
}
