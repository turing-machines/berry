import {createContext, useContext} from 'react'

// How far the translucent window bar covers the top of this subtree. Work that
// may run under the bar (a conversation, the dock) reaches the window's top
// edge and keeps its content clear by this much; anything else stays below.
export const WindowInset = createContext(0)
export const useWindowInset = () => useContext(WindowInset)
