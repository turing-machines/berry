import {createContext, useContext} from 'react'
import {useStyle} from './style.tsx'

// How far the translucent window bar covers the top of this subtree. Work that
// may run under the bar (a conversation, the dock) reaches the window's top
// edge and keeps its content clear by this much; anything else stays below.
export const WindowInset = createContext(0)
export const useWindowInset = () => useContext(WindowInset)

// A style whose window bar floats leaves no band under it: a top-level surface
// lifts itself to the window's top edge by this much and keeps its content
// clear of the bar by as much. Under a gradient bar it stays below.
export function useBarLift(): number {
  const inset = useWindowInset(), {windowBar} = useStyle()
  return windowBar === 'floating' ? inset : 0
}
