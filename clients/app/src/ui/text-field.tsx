import {forwardRef, useId} from 'react'
import {Platform, Text, TextInput, View} from 'react-native'
import type {TextFieldProps} from './contracts.ts'
import {useTheme} from './theme.tsx'
import {metrics} from './tokens.ts'
import {Notice} from './notice.tsx'

// The caller owns the draft and validation. This leaf owns its name, explanatory
// relations, focus handle and appearance on both renderer families.
export const TextField = forwardRef<TextInput, TextFieldProps>(function TextField({
  label, description, error, trailing, style, accessibilityHint, ...input
}, ref) {
  const {color} = useTheme(), id = useId()
  const describedBy = [description && `${id}-help`, error && `${id}-error`].filter(Boolean).join(' ')
  return <View style={{gap: metrics.space.small, minWidth: 0}}>
    {!!label && <Text style={{color: color.secondary, fontSize: 13, fontWeight: '500'}}>{label}</Text>}
    <View style={{flexDirection: 'row', alignItems: 'center', backgroundColor: color.surface,
      borderWidth: 1, borderColor: error ? color.danger : color.border, borderRadius: metrics.radius.control}}>
      <TextInput {...input} ref={ref} placeholderTextColor={input.placeholderTextColor ?? color.muted}
        accessibilityHint={[accessibilityHint, description, error].filter(Boolean).join('. ') || undefined}
        {...(Platform.OS === 'web' ? {'aria-describedby': describedBy || undefined, 'aria-invalid': !!error} : {})}
        style={[{flex: 1, minWidth: 0, minHeight: input.multiline ? 96 : 48, padding: metrics.space.regular,
          fontSize: metrics.textSize, color: color.ink, textAlignVertical: input.multiline ? 'top' : 'center'}, style]} />
      {trailing}
    </View>
    {!!description && <Text nativeID={`${id}-help`} style={{color: color.secondary, fontSize: 13, lineHeight: 20}}>{description}</Text>}
    {!!error && <Notice nativeID={`${id}-error`}>{error}</Notice>}
  </View>
})
