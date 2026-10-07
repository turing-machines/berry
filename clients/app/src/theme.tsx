import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useColorScheme } from 'react-native'
import type { Storage } from './client-storage.ts'
import { ThemeStyles } from './platform/theme-styles'

const light = {
  accent: '#1763d8', onAccent: '#ffffff', accentSoft: '#e8f0fe',
  ink: '#1c1f26', secondary: '#5b6270', muted: '#666d79', faint: '#666d79',
  surface: '#ffffff', panel: '#f7f8fa', ground: '#f2f4f7', fill: '#eef1f5', border: '#e3e7ee',
  danger: '#b33e30', notice: '#fbeae7', noticeInk: '#a13a2c', shadow: 'rgba(169,177,191,0.33)',
  bubbleIn: '#ffffff', bubbleInInk: '#1c1f26', bubbleOut: '#1d6ef2', bubbleOutInk: '#ffffff',
}
type Colors = Readonly<{ [K in keyof typeof light]: string }>
const dark: Colors = {
  accent: '#ef9bb5', onAccent: '#1c191b', accentSoft: '#44303a',
  ink: '#eee8ec', secondary: '#b1a5ad', muted: '#a0959d', faint: '#a0959d',
  surface: '#292428', panel: '#241f23', ground: '#1c191b', fill: '#302a2e', border: '#50464e',
  danger: '#eb6d5b', notice: '#39201b', noticeInk: '#ffa294', shadow: 'rgba(0,0,0,0.34)',
  bubbleIn: '#2b272c', bubbleInInk: '#eee8ec', bubbleOut: '#2b5278', bubbleOutInk: '#ffffff',
}
export type ThemeMode = 'system' | 'light' | 'dark'
export const metrics = Object.freeze({contentWidth: 760, textSize: 15, textLine: 23,
  space: {small: 6, regular: 12, section: 20}, radius: {control: 12, card: 18}, codeSize: 13})
type Theme = Readonly<{ color: Colors; scheme: 'light' | 'dark'; mode: ThemeMode; setMode(mode: ThemeMode): void; error: string }>
const Context = createContext<Theme | undefined>(undefined)

export function ThemeProvider({ storage, children }: { storage: Storage; children: ReactNode }) {
  const system = useColorScheme()
  const [mode, setMode] = useState<ThemeMode>('system')
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let live = true
    void storage.read('appearance').then(value => {
      if (live && ['light', 'dark', 'system'].includes(value ?? '')) setMode(value as ThemeMode)
    }).catch(() => { if (live) setError('Appearance preference could not be loaded') }).finally(() => { if (live) setReady(true) })
    return () => { live = false }
  }, [storage])
  const scheme = (mode === 'system' ? system : mode) === 'dark' ? 'dark' : 'light'
  const value = useMemo<Theme>(() => ({ color: scheme === 'dark' ? dark : light, scheme, mode, error,
    setMode: next => { setMode(next); setError(''); void storage.write('appearance', next).catch(() => setError('Appearance preference could not be saved')) },
  }), [mode, scheme, error, storage])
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
