import {forwardRef, useState, type ReactNode} from 'react'
import {Pressable, ScrollView, Text, View, type ScrollViewProps} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {TextFieldProps} from './contracts.ts'
import {TextField} from './text-field.tsx'
import {useTheme} from './theme.tsx'

/** One reading edge; the containing pane, not the window, determines wrapping. */
export const SettingsPage = forwardRef<ScrollView, ScrollViewProps & {title: string; description?: string}>(function SettingsPage({title, description, children, ...props}, ref) {
  const {color} = useTheme()
  return <ScrollView {...props} ref={ref} style={{flex: 1, minWidth: 0}} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{padding: 24, gap: 24, width: '100%', maxWidth: 1008, alignSelf: 'flex-start'}}>
    <View style={{gap: 8, paddingRight: 40}}>
      <Text accessibilityRole="header" style={{color: color.ink, fontSize: 28, fontWeight: '700', letterSpacing: -0.6}}>{title}</Text>
      {!!description && <Text style={{color: color.secondary, fontSize: 14, lineHeight: 22}}>{description}</Text>}
    </View>
    {children}
  </ScrollView>
})

export function SettingsSection({title, description, children, collapsible = false}: {
  title: string; description?: string; children: ReactNode; collapsible?: boolean
}) {
  const {color} = useTheme(), [open, setOpen] = useState(false)
  return <View style={{minWidth: 0, gap: 16}}>
    <View style={{gap: 5}}>
      {collapsible ? <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{expanded: open}}
        onPress={() => setOpen(!open)} style={{minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8}}>
        <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={16} color={color.secondary} />
        <Text style={{color: color.ink, fontSize: 16, fontWeight: '600'}}>{title}</Text>
      </Pressable> : <Text accessibilityRole="header" style={{color: color.ink, fontSize: 17, fontWeight: '600'}}>{title}</Text>}
      {!!description && <Text style={{color: color.secondary, fontSize: 13, lineHeight: 20, maxWidth: 760}}>{description}</Text>}
    </View>
    {(!collapsible || open) && <View style={{minWidth: 0, paddingHorizontal: 18, paddingVertical: 4, gap: 12,
      borderRadius: 16, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>{children}</View>}
  </View>
}

/** Slots compose controls, values and actions without owning their drafts. */
export function SettingRow({label, description, children, stacked = false}: {
  label: string; description?: string | undefined; children: ReactNode; stacked?: boolean
}) {
  const {color} = useTheme()
  return <View testID="setting-row" style={{minWidth: 0, flexDirection: stacked ? 'column' : 'row', flexWrap: stacked ? 'nowrap' : 'wrap',
    gap: 16, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: color.border}}>
    <View style={{minWidth: 0, gap: 5, ...(stacked ? {width: '100%' as const} : {flexBasis: 220, flexGrow: 1, flexShrink: 1})}}>
      <Text style={{color: color.ink, fontSize: 14, lineHeight: 21, fontWeight: '500'}}>{label}</Text>
      {!!description && <Text selectable style={{color: color.secondary, fontSize: 13, lineHeight: 20}}>{description}</Text>}
    </View>
    <View style={{minWidth: 0, gap: 8, ...(stacked ? {width: '100%' as const} : {flexBasis: 300, flexGrow: 1.5, flexShrink: 1})}}>{children}</View>
  </View>
}

export function SettingsField({label, ...props}: TextFieldProps & {label: string}) {
  return <SettingRow label={label}><TextField {...props} /></SettingRow>
}

export function SettingsActions({children}: {children: ReactNode}) {
  return <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingVertical: 10}}>{children}</View>
}
