import {createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {View} from 'react-native'
import {PaneBar, WindowBar, windowBarInset} from '../platform/window-bar'
import type {BarControl, WindowBarProps} from '../ui/contracts.ts'
import {WindowInset} from '../ui/window-inset.tsx'
import {useStyle} from '../ui/style.tsx'

type Slot = WindowBarProps & {owner: object}
type Pane = Readonly<{owner: object; left: number; covers: boolean}>
type Update<T> = T | ((current: T | undefined) => T | undefined)
type Frame = Readonly<{title(update: Update<Slot>): void; pane(update: Update<Pane>): void}>
const Frame = createContext<Frame | undefined>(undefined)

// A single presentation slot. Hidden retained panes cannot change the window.
// A pane beside the main work names what it shows in its own bar instead.
export function WindowFrame({children, title}: {children: ReactNode; title: ((value: string) => void) | undefined}) {
  const [slot, setSlot] = useState<Slot>(), [pane, setPane] = useState<Pane>()
  const value = useMemo<Frame>(() => ({title: setSlot, pane: setPane}), [])
  useLayoutEffect(() => {title?.(slot?.title ?? '')}, [title, slot?.title])
  // Content fading out under the bar shows the ground beneath it.
  const {color} = useStyle()
  return <Frame.Provider value={value}><View style={{flex: 1, minHeight: 0, paddingTop: windowBarInset, backgroundColor: color.ground}}>
    <WindowBar {...slot} title={slot?.title || 'Berry'} pane={pane} />
    <WindowInset.Provider value={windowBarInset}>{children}</WindowInset.Provider>
  </View></Frame.Provider>
}

export function useWindowTitle(value: WindowBarProps, active = true) {
  const frame = useContext(Frame), owner = useRef({}).current
  useLayoutEffect(() => {
    if (!active) return
    frame?.title({...value, owner})
    return () => frame?.title(current => current?.owner === owner ? undefined : current)
  }, [frame, owner, active, value])
}

// A pane beside the main work, as a thread beside a chat: it reaches the
// window's top edge as the main work does, under a bar of its own that names
// what it shows, and the window bar ends where it begins. What its content
// would name in the window bar is named in the pane's bar; its owner adds the
// icon, the state, the controls to go back and to close, and the name of the
// pane's menu beside the window's own. A pane covering the main work, as in a
// narrow window, takes the window bar's place.
export function WindowPane({children, active, covers, icon, status, problem, back, close, menu}: {children: ReactNode; active: boolean; covers: boolean
  icon?: ReactNode; status?: string | undefined; problem?: boolean; back?: BarControl | undefined; close?: BarControl | undefined; menu: string}) {
  const frame = useContext(Frame), owner = useRef({}).current, node = useRef<View>(null)
  const [slot, setSlot] = useState<Slot>(), [place, setPlace] = useState<{left: number; width: number}>()
  const measure = useCallback(() => node.current?.measureInWindow((left, _top, width) =>
    setPlace(current => current?.left === left && current.width === width ? current : width > 0 ? {left, width} : undefined)), [])
  // Also after every render: a taskbar moved to another edge moves the pane
  // without resizing it, and only a resize is reported as its layout.
  useLayoutEffect(measure)
  const inner = useMemo<Frame | undefined>(() => frame && {title: setSlot, pane: frame.pane}, [frame])
  useLayoutEffect(() => {
    if (!active || !place || !frame) return
    frame.pane({owner, left: place.left, covers})
    return () => frame.pane(current => current?.owner === owner ? undefined : current)
  }, [frame, owner, active, place?.left, covers])
  return <Frame.Provider value={inner}><View ref={node} onLayout={measure} style={{flex: 1, minWidth: 0, minHeight: 0, paddingTop: windowBarInset}}>
    <PaneBar {...slot} title={slot?.title ?? ''} status={slot?.status ?? status} problem={!!slot?.problem || problem} icon={icon} back={back} close={close} place={place}
      menu={slot?.menu && {...slot.menu, label: menu}} />
    <WindowInset.Provider value={windowBarInset}>{children}</WindowInset.Provider>
  </View></Frame.Provider>
}
