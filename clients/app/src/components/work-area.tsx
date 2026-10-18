import type {Storage} from '../../../shared/storage.ts'
import {useCallback, useEffect, useState, type ReactNode} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'

import {Splitter} from '../platform/splitter'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {usePreference} from '../ui/preference.ts'
import {WindowInset, useBarLift, useWindowInset} from '../ui/window-inset.tsx'

// A pane resized by a Splitter keeps the size it was dragged to. The size is
// stored once a drag settles, never on every pointer move.
// A pane's width is the device's choice. A drag shows each width at once and
// keeps the one it ends on; a width set without a drag is kept at once.
export function usePaneSize(storage: Storage | undefined, key: string, min: number) {
  const saved = usePreference<number | undefined>(storage, key, 'Pane width', text => Number.isFinite(Number(text)) && Number(text) >= min ? Number(text) : undefined, undefined)
  const [live, setLive] = useState<number>(), [resizing, setResizing] = useState(false)
  const {choose} = saved
  useEffect(() => {
    if (resizing || live === undefined) return
    choose(live); setLive(undefined)
  }, [resizing, live, choose])
  const setSize = useCallback((next: number) => {if (resizing) setLive(next); else choose(next)}, [resizing, choose])
  return {size: live ?? saved.value, setSize, resizing, setResizing}
}

// The frame owns presentation geometry only. Closing a view, stopping work and
// selecting an auxiliary panel remain explicit actions of its caller. An
// auxiliary that is a pane of its own (a WindowPane) reaches the window's top
// edge on the main work's ground; any other starts below the window bar.
export function WorkArea({title, status, problem = false, actions, close, auxiliary, pane = false, wide = false, storage, children, header = true}: {
  title: string; status?: string | undefined; problem?: boolean; actions?: ReactNode; close?: (() => void) | undefined
  auxiliary?: ((resizing: boolean, docked: boolean) => ReactNode) | undefined; pane?: boolean; wide?: boolean; storage?: Storage; children: ReactNode; header?: boolean
}) {
  const {color, scaled, font} = useStyle(), under = useWindowInset(), barLift = useBarLift()
  const [width, setWidth] = useState(0)
  const dock = usePaneSize(storage, 'dock-width', 280), resizing = dock.resizing
  const maximum = Math.max(280, width - 8 - 320)
  const size = Math.max(280, Math.min(maximum, dock.size ?? (wide ? width * 0.55 : 420)))
  const docked = width >= 832
  // A work area with its own header lifts it under a floating window bar.
  const lift = header ? barLift : 0
  return <View style={{flex: 1, minWidth: 0, minHeight: 0, marginTop: -lift, backgroundColor: color.ground}}>
    {header && <View nativeID="workspace-header" style={{minHeight: scaled(52) + lift, paddingHorizontal: scaled(12), paddingTop: scaled(2) + lift, paddingBottom: scaled(2),
      flexDirection: 'row', alignItems: 'center', gap: scaled(8), borderBottomWidth: 1, borderColor: color.border, backgroundColor: color.panel}}>
      <View style={{flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: scaled(10)}}>
        <Text accessibilityRole="header" numberOfLines={1} style={{flexShrink: 1, fontSize: scaled(15), fontWeight: font.weight.semibold, color: color.ink}}>{title}</Text>
        {!!status && <Text accessibilityLiveRegion="polite" numberOfLines={1} style={{flexShrink: 1, fontSize: scaled(12), color: problem ? color.danger : color.secondary}}>{status}</Text>}
      </View>
      <View style={{flexDirection: 'row', gap: scaled(4), alignItems: 'center'}}>
        {actions}
        {close && <Button label="Close view" icon="close" compact onPress={close} />}
      </View>
    </View>}
    <View style={{flex: 1, minHeight: 0, flexDirection: 'row'}} onLayout={event => {
      // Retained work is hidden between visits. Its zero-sized layout is not a
      // narrow window: preserve the split until the next visible measurement.
      const next = event.nativeEvent.layout.width
      if (next > 0) setWidth(next)
    }}>
      {/* Below its own header, a work area is clear of the window bar. */}
      <View nativeID="workspace-main" style={{flex: 1, minWidth: 0, minHeight: 0}}><WindowInset.Provider value={header ? 0 : under}>{children}</WindowInset.Provider></View>
      {auxiliary && <>
        {/* Beside a pane with a bar of its own the window bar ends at the
            pane, so the splitter reaches the top edge with it. */}
        {docked && <View style={{flexDirection: 'row', marginTop: pane ? -under : 0}}><Splitter value={size} min={280} max={maximum} onChange={dock.setSize} onDrag={dock.setResizing}
          label="Resize dock" controls="workspace-dock" pane="after" /></View>}
        {/* Pointer capture owns DOM dragging. Toggling iframe hit testing here
            can strand a Windows wheel gesture outside the embedded document.
            Native browser guests manage their own visibility via resizing. */}
        {/* The dock reaches the window's top edge; a panel that is not a pane
            of its own starts below the bar. */}
        <View nativeID="workspace-dock" style={[{minHeight: 0, backgroundColor: pane ? color.ground : color.surface, paddingTop: header || pane ? 0 : under},
          docked ? {width: size, marginTop: header ? 0 : -under, borderLeftWidth: 1, borderColor: color.border} : {position: 'absolute', inset: 0, top: header ? 0 : -under}]}>
          <WindowInset.Provider value={0}>{auxiliary(resizing, docked)}</WindowInset.Provider>
        </View>
      </>}
    </View>
  </View>
}
