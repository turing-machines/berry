import {light, dark, type Colors, type ThemeMode} from './tokens.ts'
import type {Storage} from '../../../shared/storage.ts'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useColorScheme } from 'react-native'
import { ThemeStyles } from '../platform/theme-styles'

type Theme = Readonly<{ color: Colors; scheme: 'light' | 'dark'; mode: ThemeMode; setMode(mode: ThemeMode): void; error: string }>
const Context = createContext<Theme | undefined>(undefined)

export function ThemeProvider({ storage, children }: { storage: Storage; children: ReactNode }) {
  const system = useColorScheme()
  const [mode, setMode] = useState<ThemeMode>('system')
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const persistence = useMemo(() => ({writes: Promise.resolve(), revision: 0, epoch: 0}), [storage])
  useEffect(() => {
    let live = true
    ++persistence.epoch
    setReady(false); setMode('system'); setError('')
    void storage.read('appearance').then(value => {
      if (live && ['light', 'dark', 'system'].includes(value ?? '')) setMode(value as ThemeMode)
    }).catch(() => { if (live) setError('Appearance preference could not be loaded') }).finally(() => { if (live) setReady(true) })
    return () => {live = false; ++persistence.epoch}
  }, [storage, persistence])
  const scheme = (mode === 'system' ? system : mode) === 'dark' ? 'dark' : 'light'
  const value = useMemo<Theme>(() => ({ color: scheme === 'dark' ? dark : light, scheme, mode, error,
    setMode: next => {
      setMode(next); setError('')
      const revision = ++persistence.revision, epoch = persistence.epoch
      // An earlier asynchronous write must settle before a later choice saves.
      // Failure does not replay that write or suppress the next explicit choice.
      persistence.writes = persistence.writes.then(() => storage.write('appearance', next)).catch(() => {
        if (persistence.epoch === epoch && persistence.revision === revision) setError('Appearance preference could not be saved')
      })
    },
  }), [mode, scheme, error, storage, persistence])
  return <Context.Provider value={value}>
    <ThemeStyles dark={value.color === dark} thumb={value.color.muted} hover={value.color.secondary} track={value.color.ground} focus={value.color.accent} />
    {ready ? children : null}
  </Context.Provider>
}
export function useTheme(): Theme {
  const theme = useContext(Context)
  if (!theme) throw new Error('ThemeProvider is required')
  return theme
}
