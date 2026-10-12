import {createContext, useContext, type ReactNode} from 'react'

const Context = createContext<{compact: boolean; description?: string | undefined}>({compact: false})
/** Forms share control proportions and the visible row's description. */
export function CompactControls({children, description}: {children: ReactNode; description?: string | undefined}) {
  return <Context.Provider value={{compact: true, description}}>{children}</Context.Provider>
}
export const useCompactControls = () => useContext(Context).compact
export const useControlDescription = () => useContext(Context).description
