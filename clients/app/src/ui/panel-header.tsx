import type {ReactNode} from 'react'
import {View} from 'react-native'
import {Text} from './text.tsx'
import {Button} from './button.tsx'
import {useStyle} from './style.tsx'

/** One in-panel heading and dismiss control, independent of the opening trigger. */
export function PanelHeader({title, detail, actions, close, closeLabel = 'Close side panel'}: {
  title: ReactNode; detail?: ReactNode; actions?: ReactNode; close?: (() => void) | undefined; closeLabel?: string
}) {
  const {color, scaled, font} = useStyle()
  return <View testID="panel-header" style={{minHeight: scaled(48), paddingHorizontal: scaled(12), paddingVertical: scaled(6),
    flexDirection: 'row', alignItems: 'center', gap: scaled(8), flexShrink: 0}}>
    <View style={{flex: 1, minWidth: 0, gap: scaled(2)}}>
      {typeof title === 'string' ? <Text accessibilityRole="header" numberOfLines={1} style={{color: color.ink, fontWeight: font.weight.semibold}}>{title}</Text> : title}
      {detail}
    </View>
    {actions}
    {close && <Button label={closeLabel} icon="close" compact onPress={close} />}
  </View>
}
