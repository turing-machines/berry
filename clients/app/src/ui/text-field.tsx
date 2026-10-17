import {forwardRef, useId} from 'react'
import {Platform, View} from 'react-native'
import {Text, TextInput} from './text.tsx'
import type {TextFieldProps} from './contracts.ts'
import {useStyle} from './style.tsx'
import {Notice} from './notice.tsx'
import {useCompactControls, useControlDescription} from './control-density.tsx'

// The caller owns the draft and validation. This leaf owns its name, explanatory
// relations, focus handle and appearance on both renderer families.
export const TextField = forwardRef<TextInput, TextFieldProps>(function TextField({
  label, description, error, trailing, style, accessibilityHint, ...input
}, ref) {
  const {color, scaled, font, radius, measure} = useStyle(), id = useId(), compact = useCompactControls()
  const rowDescription = useControlDescription()
  const hint = [...new Set([accessibilityHint, description, rowDescription, error].filter(Boolean))].join('. ') || undefined
  const describedBy = [description && `${id}-help`, error && `${id}-error`].filter(Boolean).join(' ')
  return <View style={{gap: scaled(6), minWidth: 0}}>
    {!!label && <Text style={{color: color.secondary, fontSize: scaled(13), fontWeight: font.weight.medium}}>{label}</Text>}
    <View style={{flexDirection: 'row', alignItems: 'center', backgroundColor: compact ? color.panel : color.surface,
      borderWidth: 1, borderColor: error ? color.danger : color.border, borderRadius: radius(compact ? 8 : 12)}}>
      <TextInput {...input} ref={ref} placeholderTextColor={input.placeholderTextColor ?? color.muted}
        accessibilityHint={hint}
        {...(Platform.OS === 'web' ? {'aria-describedby': describedBy || undefined, 'aria-description': hint, 'aria-invalid': !!error} : {})}
        style={[{flex: 1, minWidth: 0, minHeight: scaled(input.multiline ? 96 : compact && Platform.OS === 'web' ? 38 : 48), padding: scaled(compact ? 10 : 12),
          fontSize: compact ? scaled(13) : measure.textSize, color: color.ink, textAlignVertical: input.multiline ? 'top' : 'center'}, style]} />
      {trailing}
    </View>
    {!!description && <Text nativeID={`${id}-help`} style={{color: color.secondary, fontSize: scaled(13), lineHeight: scaled(20)}}>{description}</Text>}
    {!!error && <Notice nativeID={`${id}-error`}>{error}</Notice>}
  </View>
})
