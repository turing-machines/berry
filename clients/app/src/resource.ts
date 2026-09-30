import { useEffect, useState } from 'react'
import type { Api } from '../../shared/api.ts'

// Resource reconnection only observes; it never repeats a mutation.
export function useResource<T>(api: Api, name: string, enabled: boolean) {
  const [value, setValue] = useState<T>()
  const [connected, setConnected] = useState(false)
  useEffect(() => {
    if (!enabled) { setValue(undefined); setConnected(false); return }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const observe = async () => {
      try {
        for await (const item of api.observe(name, controller.signal)) {
          if (controller.signal.aborted) return
          setValue(item as T); setConnected(true)
        }
      } catch { /* Keep the last view during transient transport failure. */ }
      if (!controller.signal.aborted) { setConnected(false); timer = setTimeout(() => { void observe() }, 1000) }
    }
    void observe()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [api, name, enabled])
  return {value, connected}
}
