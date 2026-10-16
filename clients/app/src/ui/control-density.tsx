import {createContext, useContext, type ReactNode} from 'react'

const Context = createContext<{compact: boolean; description?: string | undefined}>({compact: false})
/** Forms share control proportions and the visible row's description. */
export function CompactControls({children, description}: {children: ReactNode; description?: string | undefined}) {
  return <Context.Provider value={{compact: true, description}}>{children}</Context.Provider>
}
export const useCompactControls = () => useContext(Context).compact
export const useControlDescription = () => useContext(Context).description

const Toolbar = createContext(false)
/** A toolbar's controls are as small as its row, as in a tab strip of a narrow dock. */
export function ToolbarControls({children}: {children: ReactNode}) {
  return <Toolbar.Provider value>{children}</Toolbar.Provider>
}
export const useToolbarControls = () => useContext(Toolbar)
