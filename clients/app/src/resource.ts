import { useEffect, useState } from 'react'
import type { Api } from '../../shared/api.ts'

// Resource reconnection only observes; it never repeats a mutation.
export function useResource<T>(api: Api, name: string, enabled: boolean) {
  const [observation, setObservation] = useState<{api: Api; name: string; value: T; connected: boolean}>()
  useEffect(() => {
    if (!enabled) { setObservation(undefined); return }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const observe = async () => {
      try {
        for await (const item of api.observe(name, controller.signal)) {
          if (controller.signal.aborted) return
          setObservation({api, name, value: item as T, connected: true})
        }
      } catch { /* Keep the last view during transient transport failure. */ }
      if (!controller.signal.aborted) {
        setObservation(previous => previous?.api === api && previous.name === name ? {...previous, connected: false} : previous)
        timer = setTimeout(() => { void observe() }, 1000)
      }
    }
    void observe()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [api, name, enabled])
  const current = enabled && observation?.api === api && observation.name === name ? observation : undefined
  return {value: current?.value, connected: current?.connected ?? false}
}
