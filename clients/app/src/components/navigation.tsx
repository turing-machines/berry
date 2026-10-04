import {Pressable, ScrollView, Text, View, useWindowDimensions} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {IconName} from './button.tsx'
import {useTheme} from '../theme.tsx'

export function Navigation({place, work, notifications, navigate}: {
  place: string
  work: readonly {id: string; title: string; label: string; icon: IconName; selected: boolean; disabled: boolean; open(): void}[]
  notifications: number | undefined
  navigate(place: 'agents' | 'resources' | 'settings' | 'notifications'): void
}) {
  const {color} = useTheme(), wide = useWindowDimensions().width >= 900
  const item = (label: string, icon: IconName, selected: boolean, onPress: () => void, count?: number, disabled = false, title = label) =>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected, disabled}} disabled={disabled}
      aria-current={selected ? 'page' : undefined} onPress={onPress}
      style={({pressed}) => ({minHeight: 46, paddingHorizontal: wide ? 12 : 6, paddingVertical: 10, borderRadius: 12,
        flexDirection: wide ? 'row' : 'column', alignItems: 'center', justifyContent: wide ? 'flex-start' : 'center', gap: wide ? 11 : 5,
        backgroundColor: selected ? color.accentSoft : pressed ? color.fill : 'transparent', opacity: disabled ? 0.4 : 1})}>
      <Ionicons name={icon} size={20} color={selected ? color.accent : color.secondary} />
      <Text numberOfLines={wide ? 1 : 2} style={{...(wide ? {flex: 1} : {maxWidth: '100%', textAlign: 'center'}), fontSize: wide ? 13 : 10, fontWeight: selected ? '600' : '500', color: selected ? color.accent : color.secondary}}>{title}</Text>
      {!!count && wide && <Text style={{color: color.accent, fontSize: 11, fontWeight: '600'}}>{count}</Text>}
    </Pressable>
  return <View style={{width: wide ? 224 : 72, backgroundColor: color.panel, borderRightWidth: 1, borderColor: color.border, padding: wide ? 14 : 6, gap: 16}}>
    <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: wide ? 'flex-start' : 'center', gap: 10, paddingHorizontal: wide ? 12 : 0, paddingVertical: 10}}>
      <Ionicons name="leaf" size={24} color={color.accent} />
      {wide && <Text style={{color: color.ink, fontSize: 20, fontWeight: '700', letterSpacing: -0.5}}>Berry</Text>}
    </View>
    <View style={{gap: 4}}>
      {item('Agents', 'grid-outline', place === 'agents', () => navigate('agents'))}
      {item('My work', 'albums-outline', place === 'resources', () => navigate('resources'))}
    </View>
    <View style={{flex: 1, minHeight: 0, gap: 10}}>
      {wide && <Text style={{color: color.muted, fontSize: 11, fontWeight: '600', paddingHorizontal: 12}}>OPEN WORK</Text>}
      <ScrollView style={{flex: 1}} contentContainerStyle={{gap: 3, paddingBottom: 12}}>
        {work.map(entry => <View key={entry.id}>{item(entry.label, entry.icon, entry.selected, entry.open, undefined, entry.disabled, entry.title)}</View>)}
        {wide && !work.length && <Text style={{color: color.muted, fontSize: 12, paddingHorizontal: 12, lineHeight: 20}}>Open an agent to begin.</Text>}
      </ScrollView>
    </View>
    <View style={{gap: 4, paddingTop: 10, borderTopWidth: 1, borderColor: color.border}}>
      {notifications !== undefined && item(`Notifications (${notifications})`, 'notifications-outline', place === 'notifications', () => navigate('notifications'), notifications, false, 'Inbox')}
      {item('Settings', 'settings-outline', place === 'settings', () => navigate('settings'))}
    </View>
  </View>
}
