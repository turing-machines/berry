import {forwardRef, useState, type ReactNode} from 'react'
import {Platform, Pressable, ScrollView, Switch, Text, View, type ScrollViewProps} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {IconName, TextFieldProps} from './contracts.ts'
import {TextField} from './text-field.tsx'
import {CompactControls, useControlDescription} from './control-density.tsx'
import {useTheme} from './theme.tsx'

/** A centered reading column; rows wrap to the pane's actual available space. */
export const SettingsPage = forwardRef<ScrollView, ScrollViewProps & {title: string; description?: string; icon?: IconName}>(function SettingsPage({title, description, icon = 'options-outline', children, ...props}, ref) {
  const {color} = useTheme()
  return <CompactControls><ScrollView {...props} ref={ref} style={{flex: 1, minWidth: 0, backgroundColor: color.surface}} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{paddingHorizontal: 24, paddingTop: 40, paddingBottom: 64, gap: 32, width: '100%', maxWidth: 808, alignSelf: 'center'}}>
    <View style={{gap: 18, paddingBottom: 4}}>
      <View style={{width: 42, height: 42, alignItems: 'center', justifyContent: 'center', backgroundColor: color.panel,
        borderWidth: 1, borderColor: color.border, borderRadius: 12}}><Ionicons name={icon} size={22} color={color.secondary} /></View>
      <View style={{gap: 6}}>
        <Text accessibilityRole="header" style={{color: color.ink, fontSize: 26, lineHeight: 32, fontWeight: '600', letterSpacing: -0.7}}>{title}</Text>
        {!!description && <Text style={{color: color.secondary, fontSize: 14, lineHeight: 21}}>{description}</Text>}
      </View>
    </View>
    {children}
  </ScrollView></CompactControls>
})

export function SettingsSection({title, description, children, collapsible = false, actions}: {
  title: string; description?: string; children: ReactNode; collapsible?: boolean; actions?: ReactNode
}) {
  const {color} = useTheme(), [open, setOpen] = useState(false)
  return <CompactControls><View style={{minWidth: 0, gap: 12}}>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 6}}>
      <View style={{flex: 1, minWidth: 180, gap: 4}}>
        {collapsible ? <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{expanded: open}}
          onPress={() => setOpen(!open)} style={{minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 8}}>
          <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={14} color={color.secondary} />
          <Text style={{color: color.ink, fontSize: 15, fontWeight: '600'}}>{title}</Text>
        </Pressable> : <Text accessibilityRole="header" style={{color: color.ink, fontSize: 15, lineHeight: 22, fontWeight: '600'}}>{title}</Text>}
        {!!description && <Text style={{color: color.secondary, fontSize: 13, lineHeight: 19}}>{description}</Text>}
      </View>
      {actions}
    </View>
    {(!collapsible || open) && <View style={{minWidth: 0, gap: 8, paddingTop: 4, borderTopWidth: 1, borderColor: color.border}}>{children}</View>}
  </View></CompactControls>
}

/** Slots compose controls, values and actions without owning their drafts. */
export function SettingRow({label, description, children, stacked = false, hint}: {
  label: string; description?: string | undefined; children: ReactNode; stacked?: boolean; hint?: string | undefined
}) {
  const {color} = useTheme()
  return <CompactControls description={description}><View testID="setting-row" style={{minWidth: 0, flexDirection: stacked ? 'column' : 'row', flexWrap: stacked ? 'nowrap' : 'wrap',
    alignItems: stacked ? 'stretch' : 'center', columnGap: 32, rowGap: 10, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: color.border}}>
    <View style={{minWidth: 0, gap: 4, ...(stacked ? {width: '100%' as const} : {flexBasis: 240, flexGrow: 1, flexShrink: 1})}}>
      <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8}}>
        <Text style={{color: color.ink, fontSize: 14, lineHeight: 20, fontWeight: '500'}}>{label}</Text>
        {!!hint && <Text style={{color: color.muted, fontSize: 11, lineHeight: 18}}>{hint}</Text>}
      </View>
      {!!description && <Text selectable style={{color: color.secondary, fontSize: 12, lineHeight: 18, maxWidth: 380}}>{description}</Text>}
    </View>
    <View style={{minWidth: 0, gap: 6, ...(stacked ? {width: '100%' as const} : {flexBasis: 280, flexGrow: 1, flexShrink: 1, maxWidth: 320})}}>{children}</View>
  </View></CompactControls>
}

export function SettingsField({label, description, ...props}: TextFieldProps & {label: string}) {
  return <SettingRow label={label} description={description}><TextField {...props} accessibilityHint={description} /></SettingRow>
}

export function SettingsActions({children}: {children: ReactNode}) {
  return <CompactControls><View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 8, paddingVertical: 12}}>{children}</View></CompactControls>
}

export function SettingsChoices<T extends string>({options, value, change, disabled = false}: {
  options: readonly {value: T; label: string; accessibilityLabel?: string; icon?: IconName}[];
  value: T; change(value: T): void; disabled?: boolean
}) {
  const {color} = useTheme()
  return <View style={{flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'flex-end', padding: 3, gap: 2, borderRadius: 10, backgroundColor: color.panel,
    borderWidth: 1, borderColor: color.border}}>
    {options.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityLabel={option.accessibilityLabel ?? option.label}
      accessibilityState={{selected: value === option.value, disabled}} disabled={disabled} onPress={() => change(option.value)}
      style={({pressed}) => ({minHeight: Platform.OS === 'web' ? 34 : 44, paddingHorizontal: 11, borderRadius: 7, flexDirection: 'row', alignItems: 'center', gap: 6,
        borderWidth: 1, borderColor: value === option.value ? color.border : 'transparent',
        backgroundColor: value === option.value ? color.surface : pressed ? color.fill : 'transparent', opacity: disabled ? 0.45 : 1})}>
      {!!option.icon && <Ionicons name={option.icon} size={15} color={value === option.value ? color.ink : color.secondary} />}
      <Text style={{color: value === option.value ? color.ink : color.secondary, fontSize: 12, fontWeight: value === option.value ? '600' : '400'}}>{option.label}</Text>
    </Pressable>)}
  </View>
}

export function SettingsToggle({label, value, disabled = false, change}: {label: string; value: boolean; disabled?: boolean; change(value: boolean): void}) {
  const {color} = useTheme(), description = useControlDescription()
  return <View style={{alignItems: 'flex-end', minHeight: 36, justifyContent: 'center'}}>
    <Switch accessibilityLabel={label} accessibilityHint={description} value={value} disabled={disabled} onValueChange={change}
      trackColor={{false: color.border, true: color.accent}} thumbColor={color.onAccent}
      {...(Platform.OS === 'web' ? {activeThumbColor: color.onAccent, 'aria-description': description} : {})} />
  </View>
}
