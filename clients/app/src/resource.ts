import { useEffect, useState } from 'react'
import type { Api } from '../../shared/api.ts'
import type {Reader} from '../../../server/protocol.ts'

// Resource reconnection only observes; it never repeats a mutation.
export function useResource<T>(api: Api | undefined, name: string, enabled: boolean, read: Reader<T>) {
  const [observation, setObservation] = useState<{api: Api; name: string; read: Reader<T>; value: T; connected: boolean}>()
  const [failure, setFailure] = useState<{api: Api; name: string; read: Reader<T>; message: string}>()
  useEffect(() => {
    if (!enabled || !api) { setObservation(undefined); return }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const observe = async () => {
      try {
        for await (const item of api.observe(name, controller.signal)) {
          if (controller.signal.aborted) return
          let value: T
          try {value = read(item)}
          catch (error) {
            setObservation(undefined)
            setFailure({api, name, read, message: error instanceof Error ? error.message : 'Unsupported observation'})
            throw error
          }
          setFailure(undefined)
          setObservation({api, name, read, value, connected: true})
        }
      } catch { /* Keep the last view during transient transport failure. */ }
      if (!controller.signal.aborted) {
        setObservation(previous => previous?.api === api && previous.name === name && previous.read === read ? {...previous, connected: false} : previous)
        timer = setTimeout(() => { void observe() }, 1000)
      }
    }
    void observe()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [api, name, enabled, read])
  const current = enabled && api && observation?.api === api && observation.name === name && observation.read === read ? observation : undefined
  return {value: current?.value, connected: current?.connected ?? false,
    error: enabled && api && failure?.api === api && failure.name === name && failure.read === read ? failure.message : ''}
}
