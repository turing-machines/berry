import {createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {View} from 'react-native'
import {WindowBar, windowBarInset} from '../platform/window-bar'
import type {WindowBarProps} from '../ui/contracts.ts'
import {WindowInset} from '../ui/window-inset.tsx'

type Slot = WindowBarProps & {owner: object}
const Frame = createContext<((slot: Slot | ((current: Slot | undefined) => Slot | undefined)) => void) | undefined>(undefined)

// A single presentation slot. Hidden retained panes cannot change the window;
// focus in an auxiliary agent transfers this slot, never the agent's lifetime.
export function WindowFrame({children, title}: {children: ReactNode; title: ((value: string) => void) | undefined}) {
  const [slot, setSlot] = useState<Slot>()
  const value = useMemo(() => setSlot, [])
  useLayoutEffect(() => {title?.(slot?.title ?? '')}, [title, slot?.title])
  return <Frame.Provider value={value}><View style={{flex: 1, minHeight: 0, paddingTop: windowBarInset}}>
    <WindowBar {...slot} title={slot?.title || 'Berry'} />
    <WindowInset.Provider value={windowBarInset}>{children}</WindowInset.Provider>
  </View></Frame.Provider>
}

export function useWindowTitle(value: WindowBarProps, active = true) {
  const set = useContext(Frame), owner = useRef({}).current
  useLayoutEffect(() => {
    if (!active) return
    set?.({...value, owner})
    return () => set?.(current => current?.owner === owner ? undefined : current)
  }, [set, owner, active, value])
}
