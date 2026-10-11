import {Modal, ScrollView, Text, View} from 'react-native'
import {SafeAreaView} from 'react-native-safe-area-context'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'
import type {DialogProps} from '../ui/contracts.ts'

export function Dialog({title, close, children, edge, wide}: DialogProps) {
  const {color} = useTheme()
  return <Modal transparent visible onRequestClose={close} animationType="none">
    <SafeAreaView style={{flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: edge ? 'flex-end' : 'center', padding: 16}}>
      <View accessibilityViewIsModal style={{maxHeight: '90%', width: '100%', maxWidth: wide ? 1100 : 520, alignSelf: 'center', backgroundColor: color.surface, borderRadius: 20, padding: 16, gap: 12}}>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 12}}>
          <Text accessibilityRole="header" style={{flex: 1, fontSize: 20, fontWeight: '600', color: color.ink}}>{title}</Text>
          <Button label={`Close ${title.toLowerCase()}`} icon="close-outline" compact onPress={close} />
        </View>
        <ScrollView contentContainerStyle={{gap: 8, padding: 4}}>{children}</ScrollView>
      </View>
    </SafeAreaView>
  </Modal>
}
