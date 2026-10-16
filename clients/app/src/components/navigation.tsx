import type {IconName} from '../ui/contracts.ts'
import type {Storage} from '../../../shared/storage.ts'
import {useEffect, useRef, useState, type ReactNode} from 'react'
import {Pressable, ScrollView, Text, View, useWindowDimensions, type LayoutChangeEvent} from 'react-native'
import {Ionicons} from '@expo/vector-icons'

import {AgentIcon} from './agent-icon.tsx'
import type {Icon} from '../../../../machine/icon.ts'
import {useTheme} from '../ui/theme.tsx'


export type TaskbarPosition = 'left' | 'bottom' | 'top' | 'right'

export function useTaskbarPosition(storage: Storage) {
  const [position, update] = useState<TaskbarPosition>('bottom'), [ready, setReady] = useState(false), [error, setError] = useState('')
  const writes = useRef(Promise.resolve())
  useEffect(() => {
    let live = true
    void storage.read('taskbar-position').then(value => {
      if (live && ['left', 'bottom', 'top', 'right'].includes(value ?? '')) update(value as TaskbarPosition)
    }).catch(() => {if (live) setError('Taskbar position could not be restored')})
      .finally(() => {if (live) setReady(true)})
    return () => {live = false}
  }, [storage])
  const setPosition = (next: TaskbarPosition) => {
    update(next); setError('')
    // Keep rapid choices in order when the platform storage is asynchronous.
    writes.current = writes.current.then(() => storage.write('taskbar-position', next))
      .then(() => setError('')).catch(() => setError('Taskbar position could not be saved'))
  }
  return {position, setPosition, ready, error}
}

export type OpenView = Readonly<{id: string; title: string; label: string; icon?: IconName; iconLabel?: string; icons?: readonly Icon[] | undefined; status: string;
  attention: boolean; selected: boolean; disabled: boolean; open(): void}>

// Every taskbar entry has one shape: a glyph above a short plain label. A
// horizontal bar widens a tile to its name, so "Agent Builder" reads whole;
// a side rail keeps its width and ends longer labels in an ellipsis. The
// accessible name stays complete. Every glyph takes the entry's one ink, as
// tab bars draw their symbols: the selected entry is solid and dark, the rest
// outlined and grey.
export function TaskbarItem({label, accessibilityLabel, icon, glyph, selected = false, attention = false, expanded, hint, title, disabled = false, short = false, wide = false, onPress, onLayout}: {
  label: string; accessibilityLabel?: string; icon?: IconName; glyph?: (ink: string) => ReactNode; selected?: boolean; attention?: boolean
  expanded?: boolean; hint?: string; title?: string; disabled?: boolean; short?: boolean; wide?: boolean; onPress(): void
  onLayout?(start: number, size: number): void
}) {
  const {color} = useTheme(), ink = selected ? color.ink : color.secondary
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityHint={hint}
    accessibilityState={{selected, disabled, ...(expanded === undefined ? {} : {expanded})}} {...(title ? {title} : {})}
    aria-current={selected ? 'page' : undefined} disabled={disabled} onPress={onPress}
    {...(onLayout ? {onLayout: ({nativeEvent: {layout}}: LayoutChangeEvent) => onLayout(wide ? layout.x : layout.y, wide ? layout.width : layout.height)} : {})}
    style={({pressed}) => ({flexShrink: 0, ...(wide ? {minWidth: 56, maxWidth: 120} : {width: 56}), minHeight: short ? 44 : 56, paddingHorizontal: wide ? 8 : 2, paddingVertical: short ? 0 : 6,
      flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3, borderRadius: 14, opacity: disabled ? 0.4 : 1,
      backgroundColor: selected || pressed ? color.fill : 'transparent'})}>
    <View>{glyph?.(ink) ?? <Ionicons name={selected ? (icon ?? 'ellipse-outline').replace(/-outline$/, '') as IconName : icon ?? 'ellipse-outline'} size={21} color={ink} />}
      {attention && <View style={{position: 'absolute', top: -1, right: -3, width: 8, height: 8, borderRadius: 4, backgroundColor: color.danger}} />}</View>
    {!short && <Text numberOfLines={1} style={{maxWidth: '100%', fontSize: 11, color: ink, fontWeight: selected ? '600' : '500'}}>{label}</Text>}
  </Pressable>
}

// Destinations lead, open work follows, and the account closes the bar.
export function Navigation({position, place, items, navigate, settingsInAccount = false, trailing}: {
  position: TaskbarPosition
  place: string; items: readonly OpenView[]
  settingsInAccount?: boolean
  navigate(place: 'home' | 'agents' | 'resources' | 'settings'): void
  trailing?: ReactNode
}) {
  const {color} = useTheme(), {height} = useWindowDimensions()
  const vertical = position === 'left' || position === 'right', short = vertical && height < 480
  const scroll = useRef<ScrollView>(null), viewport = useRef(0), offset = useRef(0)
  const placed = useRef(new Map<string, {start: number; size: number}>())
  const selected = items.find(item => item.selected)?.id
  const revealSelected = () => {
    const tile = selected === undefined ? undefined : placed.current.get(selected)
    if (!tile || !viewport.current) return
    const start = tile.start, end = tile.start + tile.size
    const next = start < offset.current ? start : end > offset.current + viewport.current ? end - viewport.current : offset.current
    scroll.current?.scrollTo({x: vertical ? 0 : next, y: vertical ? next : 0, animated: false})
  }
  useEffect(revealSelected, [selected, vertical])
  const group = {flexDirection: vertical ? 'column' : 'row', flexShrink: 0, gap: short ? 2 : 6} as const
  return <View testID="taskbar" style={{flex: 1, minWidth: 0, minHeight: 0, flexDirection: vertical ? 'column' : 'row',
    alignItems: 'center', width: vertical ? 76 : undefined, gap: short ? 2 : 6, padding: short ? 2 : 8}}>
    <View testID="taskbar-utilities" style={group}>
      <TaskbarItem label="Home" icon="home-outline" short={short} selected={place === 'home'} onPress={() => navigate('home')} />
      <TaskbarItem label="Agents" icon="grid-outline" short={short} selected={place === 'agents'} onPress={() => navigate('agents')} />
      <TaskbarItem label="History" icon="time-outline" short={short} selected={place === 'resources'} onPress={() => navigate('resources')} />
      {!settingsInAccount && <TaskbarItem label="Settings" icon="settings-outline" short={short} selected={place === 'settings'} onPress={() => navigate('settings')} />}
    </View>
    <ScrollView ref={scroll} testID="taskbar-open-views" horizontal={!vertical}
      style={{flex: 1, minWidth: 0, minHeight: 0, width: vertical ? '100%' : undefined, borderColor: color.border,
        ...(items.length ? vertical ? {borderTopWidth: 1, paddingTop: short ? 0 : 6} : {borderLeftWidth: 1, paddingLeft: 6} : {})}}
      contentContainerStyle={{gap: 6, alignItems: 'center'}}
      onLayout={({nativeEvent: {layout}}) => {viewport.current = vertical ? layout.height : layout.width; revealSelected()}}
      onContentSizeChange={revealSelected}
      onScroll={({nativeEvent: {contentOffset}}) => {offset.current = vertical ? contentOffset.y : contentOffset.x}}
      scrollEventThrottle={16}>
      {items.map(item => <TaskbarItem key={item.id} label={item.title} accessibilityLabel={item.label} title={`${item.title} · ${item.status}`}
        hint={item.status} short={short} wide={!vertical} selected={item.selected} disabled={item.disabled} attention={item.attention} onPress={item.open}
        onLayout={(start, size) => {placed.current.set(item.id, {start, size}); if (item.selected) revealSelected()}}
        {...item.icon ? {icon: item.icon} : {glyph: ink => <AgentIcon name={item.iconLabel ?? item.title} icons={item.icons} size={26} tint={ink} />}} />)}
    </ScrollView>
    {trailing && <View testID="taskbar-account" style={group}>{trailing}</View>}
  </View>
}
