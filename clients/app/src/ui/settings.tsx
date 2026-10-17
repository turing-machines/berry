import {Children, forwardRef, type ReactNode} from 'react'
import {Platform, Pressable, ScrollView, Switch, View, type ScrollViewProps} from 'react-native'
import {Text} from './text.tsx'
import {Icon} from './icon.tsx'
import type {TextFieldProps} from './contracts.ts'
import type {IconName} from './glyphs.ts'
import {TextField} from './text-field.tsx'
import {CompactControls, useControlDescription} from './control-density.tsx'
import {useStyle} from './style.tsx'
import {Disclosure} from './disclosure.tsx'
import {useBarLift} from './window-inset.tsx'

/** A centered reading column; rows wrap to the pane's actual available space. */
export const SettingsPage = forwardRef<ScrollView, ScrollViewProps & {title: string; description?: string; icon?: IconName}>(function SettingsPage({title, description, icon = 'options', children, ...props}, ref) {
  const {color, scaled, radius, font} = useStyle(), lift = useBarLift()
  return <CompactControls><ScrollView testID="settings-page" {...props} ref={ref} style={{flex: 1, minWidth: 0, marginTop: -lift, backgroundColor: color.surface}} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{paddingHorizontal: scaled(24), paddingTop: scaled(40) + lift, paddingBottom: scaled(64), gap: scaled(32), width: '100%', maxWidth: scaled(808), alignSelf: 'center'}}>
    <View style={{gap: scaled(18), paddingBottom: scaled(4)}}>
      <View style={{width: scaled(42), height: scaled(42), alignItems: 'center', justifyContent: 'center', backgroundColor: color.panel,
        borderWidth: 1, borderColor: color.border, borderRadius: radius(12)}}><Icon name={icon} size={22} color={color.secondary} /></View>
      <View style={{gap: scaled(6)}}>
        <Text accessibilityRole="header" style={{color: color.ink, fontSize: scaled(26), lineHeight: scaled(32), fontWeight: font.weight.semibold, letterSpacing: scaled(-0.7)}}>{title}</Text>
        {!!description && <Text style={{color: color.secondary, fontSize: scaled(14), lineHeight: scaled(21)}}>{description}</Text>}
      </View>
    </View>
    {children}
  </ScrollView></CompactControls>
})

export function SettingsSection({title, description, children, collapsible = false, actions}: {
  title: string; description?: string; children: ReactNode; collapsible?: boolean; actions?: ReactNode
}) {
  return <CompactControls><Disclosure label={title} description={description} actions={actions} collapsible={collapsible} variant="section">
    {children}
  </Disclosure></CompactControls>
}

/** Slots compose controls, values and actions without owning their drafts. */
export function SettingRow({label, description, children, stacked = false, compact = false, hint}: {
  label: string; description?: string | undefined; children: ReactNode; stacked?: boolean; compact?: boolean; hint?: string | undefined
}) {
  const {color, scaled, font} = useStyle()
  return <CompactControls description={description}><View testID="setting-row" style={{minWidth: 0, flexDirection: stacked ? 'column' : 'row', flexWrap: stacked ? 'nowrap' : 'wrap',
    alignItems: stacked ? 'stretch' : 'center', columnGap: scaled(compact ? 16 : 32), rowGap: scaled(compact ? 8 : 10), paddingVertical: scaled(compact ? 12 : 16), borderBottomWidth: 1, borderBottomColor: color.border}}>
    <View style={{minWidth: 0, gap: scaled(4), ...(stacked ? {width: '100%' as const} : {flexBasis: scaled(compact ? 120 : 240), flexGrow: 1, flexShrink: 1})}}>
      <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: scaled(8)}}>
        <Text style={{color: color.ink, fontSize: scaled(14), lineHeight: scaled(20), fontWeight: font.weight.medium}}>{label}</Text>
        {!!hint && <Text style={{color: color.muted, fontSize: scaled(11), lineHeight: scaled(18)}}>{hint}</Text>}
      </View>
      {!!description && <Text selectable style={{color: color.secondary, fontSize: scaled(12), lineHeight: scaled(18), maxWidth: scaled(380)}}>{description}</Text>}
    </View>
    <View style={{minWidth: 0, gap: scaled(6), ...(stacked ? {width: '100%' as const} : {flexBasis: scaled(compact ? 150 : 280), flexGrow: 1, flexShrink: 1, maxWidth: scaled(320)})}}>{children}</View>
  </View></CompactControls>
}

/** Column count follows the containing surface, including narrow docks. */
export function SettingsGrid({children}: {children: ReactNode}) {
  const {scaled} = useStyle()
  return <View testID="settings-grid" style={{flexDirection: 'row', flexWrap: 'wrap', columnGap: scaled(24), alignItems: 'flex-start'}}>
    {Children.map(children, child => <View style={{flexBasis: scaled(340), flexGrow: 1, flexShrink: 1, minWidth: 0}}>{child}</View>)}
  </View>
}

export function SettingsField({label, description, ...props}: TextFieldProps & {label: string}) {
  return <SettingRow label={label} description={description}><TextField {...props} accessibilityHint={description} /></SettingRow>
}

export function SettingsActions({children}: {children: ReactNode}) {
  const {scaled} = useStyle()
  return <CompactControls><View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: scaled(8), paddingVertical: scaled(12)}}>{children}</View></CompactControls>
}

export function SettingsChoices<T extends string>({options, value, change, disabled = false}: {
  options: readonly {value: T; label: string; accessibilityLabel?: string; icon?: IconName}[];
  value: T; change(value: T): void; disabled?: boolean
}) {
  const {color, scaled, radius, font, selection} = useStyle(), filled = selection === 'fill'
  return <View style={{flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'flex-end', maxWidth: '100%', padding: scaled(3), gap: scaled(2), borderRadius: radius(10), backgroundColor: color.panel,
    borderWidth: 1, borderColor: color.border}}>
    {options.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityLabel={option.accessibilityLabel ?? option.label}
      accessibilityState={{selected: value === option.value, disabled}} disabled={disabled} onPress={() => change(option.value)}
      style={({pressed}) => ({minHeight: scaled(Platform.OS === 'web' ? 34 : 44), paddingHorizontal: scaled(11), borderRadius: radius(7), flexDirection: 'row', alignItems: 'center', gap: scaled(6),
        borderWidth: 1, borderColor: value === option.value && filled ? color.border : 'transparent',
        backgroundColor: value === option.value && filled ? color.surface : pressed ? color.fill : 'transparent', opacity: disabled ? 0.45 : 1})}>
      {!!option.icon && <Icon name={option.icon} size={15} color={value === option.value ? color.ink : color.secondary} />}
      <Text style={{color: value === option.value ? color.ink : color.secondary, fontSize: scaled(12), fontWeight: value === option.value ? filled ? font.weight.semibold : font.weight.bold : font.weight.normal}}>{option.label}</Text>
    </Pressable>)}
  </View>
}

export function SettingsToggle({label, value, disabled = false, change}: {label: string; value: boolean; disabled?: boolean; change(value: boolean): void}) {
  const {color, scaled} = useStyle(), description = useControlDescription()
  return <View style={{alignItems: 'flex-end', minHeight: scaled(36), justifyContent: 'center'}}>
    <Switch accessibilityLabel={label} accessibilityHint={description} value={value} disabled={disabled} onValueChange={change}
      trackColor={{false: color.border, true: color.accent}} thumbColor={color.onAccent}
      {...(Platform.OS === 'web' ? {activeThumbColor: color.onAccent, 'aria-description': description} : {})} />
  </View>
}
