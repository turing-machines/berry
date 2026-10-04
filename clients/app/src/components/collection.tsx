import {useState, type ReactNode} from 'react'
import {Pressable, ScrollView, Text, TextInput, View, useWindowDimensions} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import {useTheme} from '../theme.tsx'
import {Button, type IconName} from './button.tsx'

export function CollectionPage({title, description, children}: {title: string; description: string; children: ReactNode}) {
  const {color} = useTheme(), {width} = useWindowDimensions()
  return <ScrollView style={{flex: 1, minWidth: 0}} contentContainerStyle={{width: '100%', maxWidth: 1040, alignSelf: 'center', padding: width < 600 ? 18 : 36, gap: 24}}>
    <View style={{gap: 8}}>
      <Text accessibilityRole="header" style={{color: color.ink, fontSize: 28, fontWeight: '700', letterSpacing: -0.6}}>{title}</Text>
      <Text style={{color: color.secondary, fontSize: 14, lineHeight: 22}}>{description}</Text>
    </View>
    {children}
  </ScrollView>
}

export function CollectionSearch({label, value, onChange}: {label: string; value: string; onChange(value: string): void}) {
  const {color} = useTheme()
  return <View style={{flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface, paddingHorizontal: 14}}>
    <Ionicons name="search-outline" size={18} color={color.muted} />
    <TextInput accessibilityLabel={label} placeholder={label} placeholderTextColor={color.muted} value={value} onChangeText={onChange}
      style={{flex: 1, minWidth: 0, color: color.ink, fontSize: 14, paddingVertical: 13, outlineWidth: 0}} />
    {!!value && <Button label={`Clear ${label.toLowerCase()}`} icon="close-outline" compact onPress={() => onChange('')} />}
  </View>
}

export function CollectionEmpty({icon, title, description, children}: {icon: IconName; title: string; description: string; children?: ReactNode}) {
  const {color} = useTheme()
  return <View style={{alignItems: 'center', paddingVertical: 48, paddingHorizontal: 20, gap: 12}}>
    <CollectionIcon icon={icon} />
    <Text style={{color: color.ink, fontWeight: '600', fontSize: 17, textAlign: 'center'}}>{title}</Text>
    <Text style={{color: color.secondary, lineHeight: 22, maxWidth: 400, textAlign: 'center'}}>{description}</Text>
    {children}
  </View>
}

export function CollectionIcon({icon}: {icon: IconName}) {
  const {color} = useTheme()
  return <View style={{width: 44, height: 44, flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: color.accentSoft}}>
    <Ionicons name={icon} size={22} color={color.accent} />
  </View>
}

export function StatusLabel({label, attention = false}: {label: string; attention?: boolean}) {
  const {color} = useTheme()
  return <View style={{flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start'}}>
    <View style={{width: 6, height: 6, borderRadius: 3, backgroundColor: attention ? color.danger : color.muted}} />
    <Text style={{color: attention ? color.danger : color.secondary, fontSize: 12}}>{label}</Text>
  </View>
}

// Disclosure changes presentation only. Keep the original diagnostic available
// without making internal addresses part of the everyday navigation.
export function Details({label = 'Technical details', children}: {label?: string; children: ReactNode}) {
  const {color} = useTheme(), [open, setOpen] = useState(false)
  return <View style={{gap: 8}}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{expanded: open}} onPress={() => setOpen(!open)}
      style={{flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40, alignSelf: 'flex-start'}}>
      <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={14} color={color.muted} />
      <Text style={{color: color.secondary, fontSize: 12}}>{label}</Text>
    </Pressable>
    {open && <View style={{gap: 8, padding: 14, borderRadius: 10, backgroundColor: color.fill}}>{children}</View>}
  </View>
}

export function displayName({title, name}: {title?: string; name: string}) {
  return title ?? name.replace(/_/g, ' ').replace(/^./, letter => letter.toUpperCase())
}
