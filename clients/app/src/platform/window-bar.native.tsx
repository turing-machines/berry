import {Text, View} from 'react-native'
import {SafeAreaView} from 'react-native-safe-area-context'
import {useTheme} from '../ui/theme.tsx'
import type {WindowBarProps} from '../ui/contracts.ts'

export function WindowBar({title, status, problem, actions}: WindowBarProps) {
  const {color} = useTheme()
  return <SafeAreaView edges={['top']} style={{backgroundColor: color.ground}}>
    <View nativeID="window-bar" style={{minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 6}}>
      <Text testID="window-title" numberOfLines={1} style={{flexShrink: 1, paddingLeft: 10, fontSize: 13, color: color.ink}}>{title}</Text>
      {!!status && <Text accessibilityLiveRegion="polite" style={{fontSize: 12, color: problem ? color.danger : color.secondary}}>{status}</Text>}
      <View style={{flex: 1}} />{actions}
    </View>
  </SafeAreaView>
}
