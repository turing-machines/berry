import type {Storage} from '../../../shared/storage.ts'
import {createContext, useContext, useEffect, useMemo, useState, type ReactNode} from 'react'
import {Platform, useColorScheme} from 'react-native'
import {ThemeStyles} from '../platform/theme-styles'
import {defaultStyle, isStyleId, resolveStyle, type ResolvedStyle, type StyleId, type ThemeMode} from './styles.ts'

type Choices = Readonly<{style: StyleId; mode: ThemeMode}>
type StyleContext = ResolvedStyle & Readonly<{mode: ThemeMode; setMode(mode: ThemeMode): void; setStyle(style: StyleId): void; error: string}>
const Context = createContext<StyleContext | undefined>(undefined)

export function StyleProvider({storage, children}: {storage: Storage; children: ReactNode}) {
  const system = useColorScheme()
  const [choices, setChoices] = useState<Choices>({style: defaultStyle, mode: 'system'})
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const persistence = useMemo(() => ({writes: Promise.resolve(), revision: 0, epoch: 0}), [storage])
  useEffect(() => {
    let live = true
    ++persistence.epoch
    setReady(false); setChoices({style: defaultStyle, mode: 'system'}); setError('')
    void Promise.all([storage.read('appearance'), storage.read('style')]).then(([mode, style]) => {
      if (live) setChoices({style: isStyleId(style) ? style : defaultStyle, mode: mode === 'light' || mode === 'dark' || mode === 'system' ? mode : 'system'})
    }).catch(() => {if (live) setError('Appearance preferences could not be loaded')}).finally(() => {if (live) setReady(true)})
    return () => {live = false; ++persistence.epoch}
  }, [storage, persistence])
  const theme = (choices.mode === 'system' ? system : choices.mode) === 'dark' ? 'dark' : 'light'
  const value = useMemo<StyleContext>(() => {
    // An earlier asynchronous write must settle before a later choice saves.
    // Failure does not replay that write or suppress the next explicit choice.
    const save = (key: 'appearance' | 'style', next: string) => {
      setError('')
      const revision = ++persistence.revision, epoch = persistence.epoch
      persistence.writes = persistence.writes.then(() => storage.write(key, next)).catch(() => {
        if (persistence.epoch === epoch && persistence.revision === revision) setError('Appearance preferences could not be saved')
      })
    }
    return {...resolveStyle(choices.style, theme, Platform.OS === 'web' ? 'web' : 'native'), mode: choices.mode, error,
      setMode: mode => {setChoices(current => ({...current, mode})); save('appearance', mode)},
      setStyle: style => {setChoices(current => ({...current, style})); save('style', style)}}
  }, [choices, theme, error, storage, persistence])
  return <Context.Provider value={value}>
    <ThemeStyles style={value} />
    {ready ? children : null}
  </Context.Provider>
}

export function useStyle(): StyleContext {
  const style = useContext(Context)
  if (!style) throw new Error('StyleProvider is required')
  return style
}
