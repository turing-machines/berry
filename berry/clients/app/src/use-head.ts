import { useEffect, useMemo, useState } from "react"
import type { TracePage } from "../../../server/wire.ts"
import { FaultError } from "./api.ts"
import { pump } from "./notices.ts"
import type { MachineHandle } from "./use-machine.ts"

/**
 * One head's mirror: the trace page re-read through the pump on every tape
 * notice for this head. Send and close surface their faults as teachings;
 * pending rows come from the server's own queue — never from a local echo.
 */

export type HeadHandle = Readonly<{
  page: TracePage | undefined
  teaching: string | undefined
  send: (text: string) => Promise<boolean>
  close: () => Promise<void>
  clearTeaching: () => void
}>

export const useHead = (machine: MachineHandle, head: string | undefined): HeadHandle => {
  const [page, setPage] = useState<TracePage>()
  const [teaching, setTeaching] = useState<string>()

  const wake = useMemo(() => {
    if (head === undefined) return undefined
    return pump(async () => {
      setPage(await machine.api.trace(head))
    })
  }, [machine.api, head])

  const subscribe = machine.subscribe
  useEffect(() => {
    setPage(undefined)
    setTeaching(undefined)
    if (head === undefined || wake === undefined) return
    wake()
    return subscribe(head, wake)
  }, [subscribe, head, wake]) // stable deps only — never the whole handle

  const teach = (error: unknown): void => {
    setTeaching(error instanceof FaultError ? error.message : String(error))
  }

  return {
    page,
    teaching,
    clearTeaching: () => setTeaching(undefined),
    send: async (text) => {
      if (head === undefined) return false
      try {
        await machine.api.send(head, text)
        return true
      } catch (error) {
        teach(error)
        return false
      }
    },
    close: async () => {
      if (head === undefined) return
      try {
        await machine.api.close(head)
        machine.refresh()
        wake?.()
      } catch (error) {
        teach(error)
      }
    },
  }
}
