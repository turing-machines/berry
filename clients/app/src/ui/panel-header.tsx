import type {ReactNode} from 'react'
import {Text, View} from 'react-native'
import {Button} from './button.tsx'
import {useTheme} from './theme.tsx'

/** One in-panel heading and dismiss control, independent of the opening trigger. */
export function PanelHeader({title, detail, actions, close, closeLabel = 'Close auxiliary panel'}: {
  title: ReactNode; detail?: ReactNode; actions?: ReactNode; close?: (() => void) | undefined; closeLabel?: string
}) {
  const {color} = useTheme()
  return <View testID="panel-header" style={{minHeight: 48, paddingHorizontal: 12, paddingVertical: 6,
    flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0}}>
    <View style={{flex: 1, minWidth: 0, gap: 2}}>
      {typeof title === 'string' ? <Text accessibilityRole="header" numberOfLines={1} style={{color: color.ink, fontWeight: '600'}}>{title}</Text> : title}
      {detail}
    </View>
    {actions}
    {close && <Button label={closeLabel} icon="close" compact onPress={close} />}
  </View>
}
