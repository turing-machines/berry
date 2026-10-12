import type {DialogProps} from '../ui/contracts.ts'
import {ScrollView, Text, View} from 'react-native'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'
import {Modal} from './modal'


export function Dialog(props: DialogProps) {
  const {title, close, children} = props
  const {color} = useTheme()
  return <Modal {...props}>
    <View style={{flexShrink: 1, minHeight: 0, padding: 16, gap: 12}}>
      <View style={{flexDirection: 'row', flexShrink: 0, alignItems: 'center', gap: 12}}>
        <Text accessibilityRole="header" style={{flex: 1, fontSize: 20, fontWeight: '600', color: color.ink}}>{title}</Text>
        <Button label={`Close ${title.toLowerCase()}`} icon="close-outline" compact onPress={close} />
      </View>
      <ScrollView testID="dialog-content" style={{flexShrink: 1, minHeight: 0}} contentContainerStyle={{gap: 8, padding: 4}} keyboardShouldPersistTaps="handled">{children}</ScrollView>
    </View>
  </Modal>
}
