import {useEffect, useRef, useState} from 'react'
import {Pressable, Text, View, useWindowDimensions} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import {Button, type IconName} from './button.tsx'
import {AgentIcon, CollectionEmpty, StatusLabel} from './collection.tsx'
import {Dialog} from '../platform/dialog'
import {useTheme} from '../theme.tsx'
import type {Storage} from '../conversation.ts'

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
  attention: boolean; active: boolean; selected: boolean; disabled: boolean; open(): void; close(): void}>

export function Navigation({position, place, items, background, notifications, navigate}: {
  position: TaskbarPosition
  place: string; items: readonly OpenView[]; background: readonly OpenView[]; notifications: number | undefined
  navigate(place: 'home' | 'agents' | 'resources' | 'settings' | 'notifications'): void
}) {
  const {color} = useTheme(), {width} = useWindowDimensions(), compact = width < 600
  const [chooser, setChooser] = useState(false)
  const [size, setSize] = useState({width: 0, height: 0})
  const vertical = position === 'left' || position === 'right'
  const short = vertical && size.height > 0 && size.height < 480
  const capacity = Math.max(0, Math.floor(vertical ? (size.height - 16 - (notifications === undefined ? 5 : 6) * (short ? 42 : 62)) / 62 : (size.width - 504) / 176))
  const visible = items.slice(0, capacity), selected = items.find(item => item.selected)
  if (selected && visible.length && !visible.includes(selected)) visible[visible.length - 1] = selected
  const utility = (label: string, icon: IconName, selected: boolean, press: () => void, badge?: number) =>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected}}
      accessibilityHint={badge ? `${badge} ${label === 'Notifications' ? 'unread notifications' : 'closed views with activity or a status to review'}` : undefined}
      aria-current={selected ? 'page' : undefined} onPress={press}
      style={({pressed}) => ({flex: compact && !vertical ? 1 : undefined, flexShrink: 0, minWidth: 56, minHeight: short ? 36 : 56, paddingHorizontal: compact ? 4 : 12, paddingVertical: short ? 4 : 6,
        flexDirection: vertical && (!compact || short) ? 'row' : 'column', alignItems: 'center', justifyContent: vertical && !compact ? 'flex-start' : 'center', gap: vertical && !compact ? 10 : 4, borderRadius: 14,
        backgroundColor: selected ? color.accentSoft : pressed ? color.fill : 'transparent'})}>
      <View style={{flexDirection: 'row', gap: 3, alignItems: 'center'}}><Ionicons name={icon} size={21} color={selected ? color.accent : color.secondary} />
        {!!badge && <Text style={{color: color.accent, fontSize: 12, fontWeight: '600'}}>{badge > 99 ? '99+' : badge}</Text>}</View>
      <Text numberOfLines={1} style={{fontSize: 12, color: selected ? color.accent : color.secondary, fontWeight: '500'}}>{label}</Text>
    </Pressable>
  return <>
    <View testID="taskbar" onLayout={({nativeEvent: {layout}}) => setSize({width: layout.width, height: layout.height})}
      style={{flexDirection: vertical ? 'column' : 'row', alignItems: vertical ? 'stretch' : 'center', flexShrink: 0,
        width: vertical ? compact ? 104 : 216 : undefined, gap: compact && !vertical ? 0 : 6, padding: 8,
        backgroundColor: color.panel, borderColor: color.border, borderTopWidth: position === 'bottom' ? 1 : 0,
        borderBottomWidth: position === 'top' ? 1 : 0, borderRightWidth: position === 'left' ? 1 : 0, borderLeftWidth: position === 'right' ? 1 : 0}}>
      {utility('Home', 'home-outline', place === 'home', () => navigate('home'))}
      {utility('Agents', 'grid-outline', place === 'agents', () => navigate('agents'))}
      {utility('History', 'time-outline', place === 'resources', () => navigate('resources'))}
      {(!compact || vertical) && <View style={{flex: 1, flexDirection: vertical ? 'column' : 'row', minWidth: 0, minHeight: 0, gap: 6}}>
        {!compact && visible.map(item => <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={item.label}
          aria-current={item.selected ? 'page' : undefined}
          accessibilityHint={item.status} accessibilityState={{selected: item.selected, disabled: item.disabled}} disabled={item.disabled} onPress={item.open}
          style={({pressed}) => ({flexShrink: vertical ? 0 : 1, width: vertical ? '100%' : 170, minWidth: 0, height: 56, padding: 6, borderRadius: 14,
            borderWidth: 1, borderColor: item.selected ? color.accent : 'transparent', backgroundColor: item.selected ? color.accentSoft : pressed ? color.fill : 'transparent',
            flexDirection: 'row', alignItems: 'center', gap: 8, opacity: item.disabled ? 0.4 : 1})}>
          {item.icon ? <Ionicons name={item.icon} size={24} color={color.accent} /> : <AgentIcon name={item.iconLabel ?? item.title} />}
          <View style={{flex: 1, minWidth: 0, gap: 3}}><Text numberOfLines={1} style={{color: color.ink, fontSize: 13, fontWeight: '500'}}>{item.title}</Text>
            <Text numberOfLines={1} style={{color: item.attention ? color.danger : color.secondary, fontSize: 12}}>{item.status}</Text></View>
        </Pressable>)}
      </View>}
      {utility(compact ? 'Open' : 'All open', 'albums-outline', chooser, () => setChooser(true), background.length || undefined)}
      {notifications !== undefined && utility('Notifications', 'notifications-outline', place === 'notifications', () => navigate('notifications'), notifications)}
      {utility('Settings', 'settings-outline', place === 'settings', () => navigate('settings'))}
    </View>
    {chooser && <Dialog title="Open agents & tools" close={() => setChooser(false)}>
      <Text style={{color: color.secondary, fontSize: 14, lineHeight: 21}}>Switch between open views. Closing a view keeps its history and does not stop an active response or service.</Text>
      {items.map(item => <View key={item.id} style={{padding: 10, borderRadius: 12, backgroundColor: item.selected ? color.accentSoft : color.panel, gap: 4}}>
        <View style={{flexDirection: 'row', alignItems: 'center'}}><View style={{flex: 1, minWidth: 0}}>
          <Button label={item.title} accessibilityLabel={item.label} selected={item.selected} disabled={item.disabled} onPress={() => {setChooser(false); item.open()}} />
        </View><Button label={`Close ${item.title} view`} icon="close-outline" compact disabled={item.disabled} onPress={item.close} /></View>
        <StatusLabel label={item.status} attention={item.attention} />
      </View>)}
      {!items.length && <CollectionEmpty icon="albums-outline" title="No other views open" description="Your Home conversation is always available. Choose another agent in Agents, or return to an earlier conversation in History." />}
      {!!background.length && <Text accessibilityRole="header" style={{color: color.ink, fontSize: 16, fontWeight: '600', marginTop: 12}}>In the background</Text>}
      {background.map(item => <View key={item.id} style={{gap: 4}}>
        <Button label={item.title} accessibilityLabel={item.label} icon={item.icon ?? 'chatbubble-ellipses-outline'} disabled={item.disabled} onPress={() => {setChooser(false); item.open()}} />
        <StatusLabel label={item.status} attention={item.attention} />
      </View>)}
    </Dialog>}
  </>
}
