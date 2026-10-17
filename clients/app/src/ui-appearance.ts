import {createContext, useContext, useMemo} from 'react'
import {useStyle} from './ui/style.tsx'
import type {UIReference} from './ui-reference.ts'

// The work a conversation shows beside itself, by the references that opened
// it. Documents in that conversation receive it as berry.ui.context/1's
// `opened`, so a card can say its work is open. Presentation only.
export type OpenedReference = Exclude<UIReference, {kind: 'file'}>
export const OpenedReferences = createContext<readonly OpenedReference[]>([])
export const useOpenedReferences = () => useContext(OpenedReferences)

// Client presentation context only. It carries neither grants nor authored state.
// Documents receive it as berry.ui.context/1, whose light/dark field is `scheme`.
export function useUIAppearance(inline=false) {
  const {id,theme,color,font,factors}=useStyle()
  return useMemo(()=>({style:id,scheme:theme,inline,radius:factors.radius,font:{sans:font.sans??'',weight:font.weight},colors:{
    background:color.surface,foreground:color.ink,card:inline?color.bubbleIn:color.surface,
    primary:color.accent,'primary-foreground':color.onAccent,muted:color.fill,
    'muted-foreground':color.secondary,border:color.border,destructive:color.danger,
    'scrollbar-thumb':color.muted,'scrollbar-track':color.ground,'scrollbar-hover':color.secondary,
  }}),[id,theme,color,font,factors,inline])
}
export type UIAppearance=ReturnType<typeof useUIAppearance>

// Bounds protect the host from malformed page messages; ordinary documents
// grow with content instead of becoming a second 900px scrolling viewport.
export function uiHeight(height:number):number {
  return Math.min(100_000,Math.max(1,Math.ceil(height)))
}
