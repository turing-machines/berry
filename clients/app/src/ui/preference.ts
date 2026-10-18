import {useCallback, useEffect, useRef, useState} from 'react'
import type {Storage} from '../../../shared/storage.ts'

/** A choice this device keeps for every machine and every reload: its theme
 * and style, its taskbar's edge, a pane's width. It is read once; choices are
 * shown at once and saved in the order they are made, and a choice that could
 * not be saved stays on screen while the failure is reported. */
export function usePreference<T>(storage: Storage | undefined, key: string, name: string, read: (saved: string) => T | undefined, initial: T) {
  const [value, setValue] = useState(initial), [ready, setReady] = useState(!storage), [error, setError] = useState('')
  const writes = useRef(Promise.resolve()), revision = useRef(0), reader = useRef(read)
  reader.current = read
  useEffect(() => {
    if (!storage) return
    let live = true
    setReady(false); setError('')
    void storage.read(key).then(saved => {
      const next = saved === null ? undefined : reader.current(saved)
      if (live && next !== undefined) setValue(next)
    }).catch(() => {if (live) setError(`${name} could not be restored`)}).finally(() => {if (live) setReady(true)})
    return () => {live = false}
  }, [storage, key, name])
  const choose = useCallback((next: T) => {
    setValue(next); setError('')
    if (!storage) return
    const current = ++revision.current
    writes.current = writes.current.then(() => storage.write(key, String(next)))
      .catch(() => {if (revision.current === current) setError(`${name} could not be saved`)})
  }, [storage, key, name])
  return {value, choose, ready, error}
}
