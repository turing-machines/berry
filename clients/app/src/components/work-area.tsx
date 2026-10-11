import type {Storage} from '../../../shared/storage.ts'
import {useEffect, useState, type ReactNode} from 'react'
import {Text, View} from 'react-native'

import {Splitter} from '../platform/splitter'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'

// The frame owns presentation geometry only. Closing a view, stopping work and
// selecting an auxiliary panel remain explicit actions of its caller.
export function WorkArea({title, status, problem = false, actions, close, auxiliary, wide = false, storage, children, header = true, floating}: {
  title: string; status?: string | undefined; problem?: boolean; actions?: ReactNode; close?: (() => void) | undefined;
  auxiliary?: ((resizing: boolean) => ReactNode) | undefined; wide?: boolean; storage?: Storage; children: ReactNode; header?: boolean
  floating?: ReactNode
}) {
  const {color} = useTheme()
  const [width, setWidth] = useState(0)
  const [dockWidth, setDockWidth] = useState<number>()
  const [resizing, setResizing] = useState(false)
  const maximum = Math.max(280, width - 8 - 320)
  const size = Math.max(280, Math.min(maximum, dockWidth ?? (wide ? width * 0.55 : 420)))
  const docked = width >= 832
  useEffect(() => {
    let active = true
    void storage?.read('dock-width').then(value => {
      if (active && value !== null && Number.isFinite(Number(value)) && Number(value) >= 280) setDockWidth(Number(value))
    }).catch(() => {})
    return () => {active = false}
  }, [storage])
  useEffect(() => {
    if (dockWidth === undefined || resizing) return
    const timer = setTimeout(() => {void storage?.write('dock-width', String(dockWidth)).catch(() => {})}, 250)
    return () => clearTimeout(timer)
  }, [dockWidth, resizing, storage])
  return <View style={{flex: 1, minWidth: 0, minHeight: 0, backgroundColor: color.ground}}>
    {header && <View nativeID="workspace-header" style={{minHeight: 52, paddingHorizontal: 12, paddingVertical: 2,
      flexDirection: 'row', alignItems: 'center', gap: 8, borderBottomWidth: 1, borderColor: color.border, backgroundColor: color.panel}}>
      <View style={{flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10}}>
        <Text accessibilityRole="header" numberOfLines={1} style={{flexShrink: 1, fontSize: 15, fontWeight: '600', color: color.ink}}>{title}</Text>
        {!!status && <Text accessibilityLiveRegion="polite" numberOfLines={1} style={{flexShrink: 1, fontSize: 12, color: problem ? color.danger : color.secondary}}>{status}</Text>}
      </View>
      <View style={{flexDirection: 'row', gap: 4, alignItems: 'center'}}>
        {actions}
        {close && <Button label="Close view" icon="close-outline" compact onPress={close} />}
      </View>
    </View>}
    <View style={{flex: 1, minHeight: 0, flexDirection: 'row'}} onLayout={event => {
      // Retained work is hidden between visits. Its zero-sized layout is not a
      // narrow window: preserve the split until the next visible measurement.
      const next = event.nativeEvent.layout.width
      if (next > 0) setWidth(next)
    }}>
      <View nativeID="workspace-main" style={{flex: 1, minWidth: 0, minHeight: 0}}>{children}</View>
      {auxiliary && <>
        {docked && <Splitter value={size} min={280} max={maximum} onChange={setDockWidth} onDrag={setResizing} />}
        {/* Pointer capture owns DOM dragging. Toggling iframe hit testing here
            can strand a Windows wheel gesture outside the embedded document.
            Native browser guests manage their own visibility via resizing. */}
        <View nativeID="workspace-dock" style={[{minHeight: 0, backgroundColor: color.surface},
          docked ? {width: size, borderLeftWidth: 1, borderColor: color.border} : {position: 'absolute', inset: 0}]}>
          {auxiliary(resizing)}
        </View>
      </>}
    </View>
    {floating && <View testID="auxiliary-toggle" style={{position: 'absolute', right: auxiliary && docked ? size + 20 : 12, top: auxiliary && !docked ? 64 : 12,
      zIndex: 5, borderRadius: 16, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface, boxShadow: `0 2px 8px ${color.shadow}`}}>{floating}</View>}
  </View>
}
