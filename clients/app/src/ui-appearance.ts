import {useMemo} from 'react'
import {useTheme} from './ui/theme.tsx'

// Client presentation context only. It carries neither grants nor authored state.
export function useUIAppearance(inline=false) {
  const {color,scheme}=useTheme()
  return useMemo(()=>({scheme,inline,colors:{
    background:color.surface,foreground:color.ink,card:inline?color.bubbleIn:color.surface,
    primary:color.accent,'primary-foreground':color.onAccent,muted:color.fill,
    'muted-foreground':color.secondary,border:color.border,destructive:color.danger,
    'scrollbar-thumb':color.muted,'scrollbar-track':color.ground,
  }}),[color,scheme,inline])
}
export type UIAppearance=ReturnType<typeof useUIAppearance>

// Bounds protect the host from malformed page messages; ordinary documents
// grow with content instead of becoming a second 900px scrolling viewport.
export function uiHeight(height:number):number {
  return Math.min(100_000,Math.max(1,Math.ceil(height)))
}
