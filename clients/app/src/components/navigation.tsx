import type {Storage} from '../../../shared/storage.ts'
import {useEffect, useId, useRef, useState, type ReactNode, type Ref} from 'react'
import {Pressable, ScrollView, View, useWindowDimensions, type LayoutChangeEvent} from 'react-native'
import {Text} from '../ui/text.tsx'
import {Icon} from '../ui/icon.tsx'
import type {IconName} from '../ui/glyphs.ts'
import {AgentIcon} from './agent-icon.tsx'
import type {Icon as McpIcon} from '../../../../machine/icon.ts'
import {useStyle} from '../ui/style.tsx'
import type {Attention} from '../presentation.ts'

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

export type OpenView = Readonly<{id: string; title: string; label: string; icon?: IconName; iconLabel?: string; icons?: readonly McpIcon[] | undefined; status: string;
  attention: Attention | undefined; selected: boolean; disabled: boolean; open(): void}>

// Every taskbar entry has one shape: a glyph above a short plain label. A
// horizontal bar widens a tile to its name, so "Agent Builder" reads whole;
// a side rail keeps its width and ends longer labels in an ellipsis. The
// accessible name stays complete. Every glyph takes the entry's one ink: the
// selected entry dark, the rest grey. A dot on the glyph says the entry asks
// for the person; its description says why.
export function TaskbarItem({ref, label, accessibilityLabel, icon, glyph, selected = false, attention, popup, expanded, hint, title, disabled = false, short = false, wide = false, onPress, onLayout}: {
  ref?: Ref<View> | undefined; label: string; accessibilityLabel?: string; icon?: IconName; glyph?: (ink: string) => ReactNode; selected?: boolean
  attention?: Attention | undefined; popup?: 'menu' | 'dialog'; expanded?: boolean; hint?: string; title?: string; disabled?: boolean; short?: boolean; wide?: boolean
  onPress(): void; onLayout?(start: number, size: number): void
}) {
  const {color, scaled, radius, font, selection} = useStyle(), ink = selected ? color.ink : color.secondary, dot = useId()
  return <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityHint={attention?.label ?? hint}
    accessibilityState={{selected, disabled, ...(expanded === undefined ? {} : {expanded})}} {...(title ? {title} : {})}
    aria-current={selected ? 'page' : undefined} aria-haspopup={popup} aria-describedby={attention ? dot : undefined} disabled={disabled} onPress={onPress}
    {...(onLayout ? {onLayout: ({nativeEvent: {layout}}: LayoutChangeEvent) => onLayout(wide ? layout.x : layout.y, wide ? layout.width : layout.height)} : {})}
    style={({pressed}) => ({flexShrink: 0, ...(wide ? {minWidth: scaled(56), maxWidth: scaled(120)} : {width: scaled(56)}), minHeight: scaled(short ? 44 : 56), paddingHorizontal: scaled(wide ? 8 : 2), paddingVertical: scaled(short ? 0 : 6),
      flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: scaled(4), borderRadius: radius(14), opacity: disabled ? 0.4 : 1,
      backgroundColor: selected && selection === 'fill' || pressed ? color.fill : 'transparent'})}>
    <View>{glyph?.(ink) ?? <Icon name={icon ?? 'placeholder'} size={20} color={ink} />}
      {attention && <View nativeID={dot} testID="attention" role="img" aria-label={attention.label}
        style={{position: 'absolute', top: scaled(-2), right: scaled(-4), width: scaled(9), height: scaled(9), borderRadius: radius(5), borderWidth: 1.5, borderColor: color.panel,
          backgroundColor: attention.problem ? color.danger : color.accent}} />}</View>
    {!short && <Text numberOfLines={1} style={{maxWidth: '100%', fontSize: scaled(11), color: ink, fontWeight: selected ? selection === 'ink' ? font.weight.bold : font.weight.semibold : font.weight.medium}}>{label}</Text>}
  </Pressable>
}

// Destinations lead, open work follows, and the account closes the bar.
export function Navigation({position, place, items, home, navigate, settingsInAccount = false, trailing}: {
  position: TaskbarPosition
  place: string; items: readonly OpenView[]
  // Home is an open agent too; its button carries its attention.
  home?: Attention | undefined
  settingsInAccount?: boolean
  navigate(place: 'home' | 'agents' | 'resources' | 'settings'): void
  trailing?: ReactNode
}) {
  const {color, scaled} = useStyle(), {height} = useWindowDimensions()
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
    alignItems: 'center', width: vertical ? scaled(76) : undefined, gap: scaled(short ? 2 : 6), padding: scaled(short ? 2 : 8)}}>
    <View testID="taskbar-utilities" style={group}>
      <TaskbarItem label="Home" icon="home" short={short} selected={place === 'home'} attention={home} onPress={() => navigate('home')} />
      <TaskbarItem label="Agents" icon="agents" short={short} selected={place === 'agents'} onPress={() => navigate('agents')} />
      <TaskbarItem label="History" icon="history" short={short} selected={place === 'resources'} onPress={() => navigate('resources')} />
      {!settingsInAccount && <TaskbarItem label="Settings" icon="settings" short={short} selected={place === 'settings'} onPress={() => navigate('settings')} />}
    </View>
    <ScrollView ref={scroll} testID="taskbar-open-views" horizontal={!vertical}
      style={{flex: 1, minWidth: 0, minHeight: 0, width: vertical ? '100%' : undefined, borderColor: color.border,
        ...(items.length ? vertical ? {borderTopWidth: 1, paddingTop: scaled(short ? 0 : 6)} : {borderLeftWidth: 1, paddingLeft: scaled(6)} : {})}}
      contentContainerStyle={{gap: scaled(6), alignItems: 'center'}}
      onLayout={({nativeEvent: {layout}}) => {viewport.current = vertical ? layout.height : layout.width; revealSelected()}}
      onContentSizeChange={revealSelected}
      onScroll={({nativeEvent: {contentOffset}}) => {offset.current = vertical ? contentOffset.y : contentOffset.x}}
      scrollEventThrottle={16}>
      {items.map(item => <TaskbarItem key={item.id} label={item.title} accessibilityLabel={item.label} title={`${item.title} · ${item.attention?.label ?? item.status}`}
        hint={item.status} short={short} wide={!vertical} selected={item.selected} disabled={item.disabled} attention={item.attention} onPress={item.open}
        onLayout={(start, size) => {placed.current.set(item.id, {start, size}); if (item.selected) revealSelected()}}
        {...item.icon ? {icon: item.icon} : {glyph: ink => <AgentIcon name={item.iconLabel ?? item.title} icons={item.icons} size={24} tint={ink} />}} />)}
    </ScrollView>
    {trailing && <View testID="taskbar-account" style={group}>{trailing}</View>}
  </View>
}
