import {useEffect, useRef, useState} from 'react'
import {Pressable, ScrollView, Text, View, useWindowDimensions} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {IconName} from './button.tsx'
import {AgentIcon} from './collection.tsx'
import {useTheme} from '../theme.tsx'
import type {Storage} from '../client-storage.ts'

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

export type OpenView = Readonly<{id: string; title: string; label: string; icon?: IconName; iconLabel?: string; status: string;
  attention: boolean; selected: boolean; disabled: boolean; open(): void}>

export function Navigation({position, place, items, navigate, settingsInAccount = false}: {
  position: TaskbarPosition
  place: string; items: readonly OpenView[]
  settingsInAccount?: boolean
  navigate(place: 'home' | 'agents' | 'resources' | 'settings'): void
}) {
  const {color} = useTheme(), {height} = useWindowDimensions()
  const vertical = position === 'left' || position === 'right', short = vertical && height < 480
  const scroll = useRef<ScrollView>(null), viewport = useRef(0), offset = useRef(0)
  const selected = items.findIndex(item => item.selected)
  const stride = 62
  const revealSelected = () => {
    if (selected < 0 || !viewport.current) return
    const start = selected * stride, end = start + stride - 6
    const next = start < offset.current ? start : end > offset.current + viewport.current ? end - viewport.current : offset.current
    scroll.current?.scrollTo({x: vertical ? 0 : next, y: vertical ? next : 0, animated: false})
  }
  useEffect(revealSelected, [selected, vertical])
  const utility = (label: string, icon: IconName, selected: boolean, press: () => void) =>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected}}
      aria-current={selected ? 'page' : undefined} onPress={press}
      style={({pressed}) => ({flexShrink: 0, width: 56, minHeight: short ? 44 : 56,
        paddingHorizontal: 4, paddingVertical: short ? 2 : 6,
        flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3, borderRadius: 14,
        backgroundColor: selected ? color.accentSoft : pressed ? color.fill : 'transparent'})}>
      <Ionicons name={icon} size={21} color={selected ? color.accent : color.secondary} />
      <Text numberOfLines={1} style={{fontSize: 12, color: selected ? color.accent : color.secondary, fontWeight: '500'}}>{label}</Text>
    </Pressable>
  return <View testID="taskbar" style={{flex: 1, minWidth: 0, minHeight: 0, flexDirection: vertical ? 'column' : 'row',
    alignItems: 'center', width: vertical ? 76 : undefined, gap: short ? 4 : 6, padding: short ? 4 : 8}}>
    {utility('Home', 'home-outline', place === 'home', () => navigate('home'))}
    <ScrollView ref={scroll} testID="taskbar-open-views" horizontal={!vertical}
      style={{flex: 1, minWidth: 0, minHeight: 0, width: vertical ? '100%' : undefined}} contentContainerStyle={{gap: 6}}
      onLayout={({nativeEvent: {layout}}) => {viewport.current = vertical ? layout.height : layout.width; revealSelected()}}
      onContentSizeChange={revealSelected}
      onScroll={({nativeEvent: {contentOffset}}) => {offset.current = vertical ? contentOffset.y : contentOffset.x}}
      scrollEventThrottle={16}>
      {items.map(item => <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={item.label}
        aria-current={item.selected ? 'page' : undefined}
        accessibilityHint={item.status} accessibilityState={{selected: item.selected, disabled: item.disabled}} disabled={item.disabled} onPress={item.open}
        style={({pressed}) => ({flexShrink: 0, width: vertical ? '100%' : 56, height: 56, padding: 4, borderRadius: 14,
          borderWidth: 1, borderColor: item.selected ? color.accent : 'transparent', backgroundColor: item.selected ? color.accentSoft : pressed ? color.fill : 'transparent',
          flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3, opacity: item.disabled ? 0.4 : 1})}>
        <View>{item.icon ? <Ionicons name={item.icon} size={24} color={color.accent} /> : <AgentIcon name={item.iconLabel ?? item.title} small />}
          {item.attention && <View style={{position: 'absolute', top: 0, right: -2, width: 7, height: 7, borderRadius: 4, backgroundColor: color.danger}} />}</View>
        <Text numberOfLines={1} style={{maxWidth: '100%', color: color.ink, fontSize: 11, fontWeight: '500'}}>{item.title}</Text>
      </Pressable>)}
    </ScrollView>
    <View testID="taskbar-utilities" style={{flexDirection: vertical ? 'column' : 'row', flexShrink: 0, gap: short ? 4 : 6,
      borderColor: color.border, borderTopWidth: vertical ? 1 : 0, borderLeftWidth: vertical ? 0 : 1,
      paddingTop: vertical ? short ? 2 : 6 : 0, paddingLeft: vertical ? 0 : 6}}>
      {utility('Agents', 'grid-outline', place === 'agents', () => navigate('agents'))}
      {utility('History', 'time-outline', place === 'resources', () => navigate('resources'))}
      {!settingsInAccount && utility('Settings', 'settings-outline', place === 'settings', () => navigate('settings'))}
    </View>
  </View>
}
