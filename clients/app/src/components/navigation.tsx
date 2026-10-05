import {useState} from 'react'
import {Pressable, Text, View, useWindowDimensions} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import {Button, type IconName} from './button.tsx'
import {AgentIcon, CollectionEmpty, StatusLabel} from './collection.tsx'
import {Dialog} from '../platform/dialog'
import {useTheme} from '../theme.tsx'

export type OpenView = Readonly<{id: string; title: string; label: string; icon?: IconName; iconLabel?: string; status: string;
  attention: boolean; active: boolean; selected: boolean; disabled: boolean; open(): void; close(): void}>

export function Navigation({place, items, background, notifications, navigate}: {
  place: string; items: readonly OpenView[]; background: readonly OpenView[]; notifications: number | undefined
  navigate(place: 'home' | 'settings' | 'notifications'): void
}) {
  const {color} = useTheme(), {width} = useWindowDimensions(), compact = width < 600
  const [chooser, setChooser] = useState(false)
  const capacity = Math.max(1, Math.floor((width - 380) / 170))
  const visible = items.slice(0, capacity), selected = items.find(item => item.selected)
  if (selected && !visible.includes(selected)) visible[visible.length - 1] = selected
  const utility = (label: string, icon: IconName, selected: boolean, press: () => void, badge?: number) =>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected}}
      accessibilityHint={badge ? `${badge} ${label === 'Notifications' ? 'unread notifications' : 'closed views with activity or a status to review'}` : undefined}
      aria-current={selected ? 'page' : undefined} onPress={press}
      style={({pressed}) => ({flex: compact ? 1 : undefined, minWidth: 56, minHeight: 56, paddingHorizontal: compact ? 4 : 12, paddingVertical: 6,
        alignItems: 'center', justifyContent: 'center', gap: 4, borderRadius: 14,
        backgroundColor: selected ? color.accentSoft : pressed ? color.fill : 'transparent'})}>
      <View style={{flexDirection: 'row', gap: 3, alignItems: 'center'}}><Ionicons name={icon} size={21} color={selected ? color.accent : color.secondary} />
        {!!badge && <Text style={{color: color.accent, fontSize: 12, fontWeight: '600'}}>{badge > 99 ? '99+' : badge}</Text>}</View>
      <Text numberOfLines={1} style={{fontSize: 12, color: selected ? color.accent : color.secondary, fontWeight: '500'}}>{label}</Text>
    </Pressable>
  return <>
    <View testID="taskbar" style={{flexDirection: 'row', alignItems: 'center', gap: compact ? 0 : 6, padding: 8,
      backgroundColor: color.panel, borderTopWidth: 1, borderColor: color.border}}>
      {utility('Home', 'home-outline', place === 'home', () => navigate('home'))}
      {!compact && <View style={{flex: 1, flexDirection: 'row', minWidth: 0, gap: 6}}>
        {visible.map(item => <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={item.label}
          aria-current={item.selected ? 'page' : undefined}
          accessibilityHint={item.status} accessibilityState={{selected: item.selected, disabled: item.disabled}} disabled={item.disabled} onPress={item.open}
          style={({pressed}) => ({flexShrink: 1, width: 170, minWidth: 0, minHeight: 56, padding: 6, borderRadius: 14,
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
      {!items.length && <CollectionEmpty icon="albums-outline" title="Nothing open" description="Choose an agent on Home, or return to an earlier conversation in History." />}
      {!!background.length && <Text accessibilityRole="header" style={{color: color.ink, fontSize: 16, fontWeight: '600', marginTop: 12}}>In the background</Text>}
      {background.map(item => <View key={item.id} style={{gap: 4}}>
        <Button label={item.title} accessibilityLabel={item.label} icon={item.icon ?? 'chatbubble-ellipses-outline'} disabled={item.disabled} onPress={() => {setChooser(false); item.open()}} />
        <StatusLabel label={item.status} attention={item.attention} />
      </View>)}
    </Dialog>}
  </>
}
