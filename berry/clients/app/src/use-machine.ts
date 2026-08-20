import { useEffect, useMemo, useState } from "react"
import type { Notice, TracePage } from "../../../server/wire.ts"
import { Api, FaultError } from "./api.ts"
import { connectNotices, pump } from "./notices.ts"

/**
 * The machine handle: one Api, one notice wire, one trace page. Every tape
 * notice re-reads the page through a level-triggered pump. The machine is
 * the only truth — no optimistic mirrors anywhere.
 */

export type MachineHandle = Readonly<{
  api: Api
  live: boolean
  page: TracePage | undefined
  lastFault: string | undefined
  teaching: string | undefined
  clearTeaching: () => void
  send: (text: string, attachments?: readonly Readonly<{ block: string; name?: string }>[]) => Promise<boolean>
  interrupt: () => Promise<void>
  close: () => Promise<void>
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
        else if (notice.kind === "fault") setLastFault(notice.hint === undefined ? notice.code : `${notice.code} — ${notice.hint}`)
      },
      (isLive) => {
        setLive(isLive)
        if (isLive) refresh() // the wire returned: the page may be stale
      },
    )
    return dispose
  }, [api, refresh])

  const teach = (error: unknown): void => {
    setTeaching(error instanceof FaultError ? error.message : String(error))
  }

  return {
    api,
    live,
    page,
    lastFault,
    teaching,
    clearTeaching: () => setTeaching(undefined),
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
    close: async () => {
      try {
        await api.close()
      } catch (error) {
        teach(error)
      }
    },
  }
}
