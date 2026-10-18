import type {Storage} from '../../../shared/storage.ts'
import {createContext, useContext, useMemo, type ReactNode} from 'react'
import {Platform, useColorScheme} from 'react-native'
import {ThemeStyles} from '../platform/theme-styles'
import {defaultStyle, isStyleId, resolveStyle, type ResolvedStyle, type StyleId, type ThemeMode} from './styles.ts'
import {usePreference} from './preference.ts'

type StyleContext = ResolvedStyle & Readonly<{mode: ThemeMode; setMode(mode: ThemeMode): void; setStyle(style: StyleId): void; error: string}>
const Context = createContext<StyleContext | undefined>(undefined)

export function StyleProvider({storage, children}: {storage: Storage; children: ReactNode}) {
  const system = useColorScheme()
  const mode = usePreference<ThemeMode>(storage, 'appearance', 'Appearance', saved => saved === 'light' || saved === 'dark' || saved === 'system' ? saved : undefined, 'system')
  const style = usePreference<StyleId>(storage, 'style', 'Style', saved => isStyleId(saved) ? saved : undefined, defaultStyle)
  const theme = (mode.value === 'system' ? system : mode.value) === 'dark' ? 'dark' : 'light'
  const value = useMemo<StyleContext>(() => ({...resolveStyle(style.value, theme, Platform.OS === 'web' ? 'web' : 'native'), mode: mode.value,
    error: mode.error || style.error, setMode: mode.choose, setStyle: style.choose}),
  [style.value, style.error, style.choose, mode.value, mode.error, mode.choose, theme])
  return <Context.Provider value={value}>
    <ThemeStyles style={value} />
    {mode.ready && style.ready ? children : null}
  </Context.Provider>
}

export function useStyle(): StyleContext {
  const style = useContext(Context)
  if (!style) throw new Error('StyleProvider is required')
  return style
}
