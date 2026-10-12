import type {IconName} from './contracts.ts'
import {useState, type ReactNode} from 'react'
import {Pressable, ScrollView, Text, TextInput, View, useWindowDimensions} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import {useTheme} from './theme.tsx'
import {Button} from './button.tsx'
import {useCompactControls} from './control-density.tsx'

export function CollectionPage({title, description, children, actions}: {title: string; description: string; children: ReactNode; actions?: ReactNode}) {
  const {color} = useTheme(), {width} = useWindowDimensions()
  return <ScrollView style={{flex: 1, minWidth: 0}} contentContainerStyle={{width: '100%', maxWidth: 1040, alignSelf: 'center', padding: width < 600 ? 18 : 36, gap: 24}}>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12}}><View style={{gap: 8, flexGrow: 1, flexBasis: 240}}>
      <Text accessibilityRole="header" style={{color: color.ink, fontSize: 28, fontWeight: '700', letterSpacing: -0.6}}>{title}</Text>
      <Text style={{color: color.secondary, fontSize: 15, lineHeight: 23}}>{description}</Text>
    </View>{actions}</View>
    {children}
  </ScrollView>
}

export function CollectionSearch({label, value, onChange}: {label: string; value: string; onChange(value: string): void}) {
  const {color} = useTheme(), compact = useCompactControls()
  return <View style={{flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: compact ? 8 : 12, borderWidth: 1, borderColor: color.border, backgroundColor: compact ? color.panel : color.surface, paddingHorizontal: 14}}>
    <Ionicons name="search-outline" size={18} color={color.muted} />
    <TextInput accessibilityLabel={label} placeholder={label} placeholderTextColor={color.muted} value={value} onChangeText={onChange}
      style={{flex: 1, minWidth: 0, color: color.ink, fontSize: compact ? 13 : 15, paddingVertical: compact ? 10 : 14}} />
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
    <Text style={{color: attention ? color.danger : color.secondary, fontSize: 13}}>{label}</Text>
  </View>
}

// Disclosure changes presentation only. Keep the original diagnostic available
// without making internal addresses part of the everyday navigation.
export function Details({label = 'Technical details', children}: {label?: string; children: ReactNode}) {
  const {color} = useTheme(), {height} = useWindowDimensions(), [open, setOpen] = useState(false)
  return <View style={{gap: 8}}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{expanded: open}} onPress={() => setOpen(!open)}
      style={{flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, alignSelf: 'flex-start'}}>
      <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={14} color={color.muted} />
      <Text style={{color: color.secondary, fontSize: 14}}>{label}</Text>
    </Pressable>
    {open && <ScrollView testID="details-content" accessibilityLabel={`${label} content`} nestedScrollEnabled
      style={{maxHeight: Math.max(160, Math.min(320, height * 0.4)), flexGrow: 0, borderRadius: 10, backgroundColor: color.fill}}
      contentContainerStyle={{gap: 8, padding: 14}}>{children}</ScrollView>}
  </View>
}

export function displayName({title, name}: {title?: string; name: string}) {
  return title ?? name.replace(/_/g, ' ').replace(/^./, letter => letter.toUpperCase())
}

export function AgentIcon({name, large = false, small = false, round = false}: {name: string; large?: boolean; small?: boolean; round?: boolean}) {
  const {color} = useTheme()
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => [...word][0]).join('').toLocaleUpperCase()
  return <View accessible={false} style={{width: large ? 64 : small ? 28 : 42, height: large ? 64 : small ? 28 : 42, borderRadius: round ? 50 : large ? 20 : small ? 9 : 13,
    backgroundColor: color.accentSoft, alignItems: 'center', justifyContent: 'center', flexShrink: 0}}>
    <Text style={{color: color.accent, fontSize: large ? 23 : small ? 12 : 16, fontWeight: '600'}}>{initials || 'A'}</Text>
  </View>
}
