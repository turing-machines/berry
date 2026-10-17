import type {DialogProps} from '../ui/contracts.ts'
import {ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {Modal} from './modal'


export function Dialog(props: DialogProps) {
  const {title, close, children} = props
  const {color, scaled, font} = useStyle()
  return <Modal {...props}>
    <View style={{flexShrink: 1, minHeight: 0, padding: scaled(16), gap: scaled(12)}}>
      <View style={{flexDirection: 'row', flexShrink: 0, alignItems: 'center', gap: scaled(12)}}>
        <Text accessibilityRole="header" style={{flex: 1, fontSize: scaled(20), fontWeight: font.weight.semibold, color: color.ink}}>{title}</Text>
        <Button label={`Close ${title.toLowerCase()}`} icon="close" compact onPress={close} />
      </View>
      <ScrollView testID="dialog-content" style={{flexShrink: 1, minHeight: 0}} contentContainerStyle={{gap: scaled(8), padding: scaled(4)}} keyboardShouldPersistTaps="handled">{children}</ScrollView>
    </View>
  </Modal>
}
