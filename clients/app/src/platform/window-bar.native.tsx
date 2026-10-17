import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {SafeAreaView} from 'react-native-safe-area-context'
import {useStyle} from '../ui/style.tsx'
import type {WindowBarProps} from '../ui/contracts.ts'
import {ActionMenu} from './action-menu'
import {ToolbarControls} from '../ui/control-density.tsx'

// A native window bar takes its own place above the content.
export const windowBarInset = 0
export function WindowBar({title, status, problem, actions, menu}: WindowBarProps) {
  const {color, scaled} = useStyle()
  return <SafeAreaView edges={['top']} style={{backgroundColor: color.ground}}>
    <View nativeID="window-bar" style={{minHeight: scaled(48), flexDirection: 'row', alignItems: 'center', gap: scaled(8), paddingHorizontal: scaled(6)}}>
      {(() => {
        const name = <Text testID="window-title" numberOfLines={1} style={{flexShrink: 1, paddingLeft: scaled(menu ? 2 : 10), fontSize: scaled(13), color: color.ink}}>{title}</Text>
        return menu ? <ActionMenu {...menu} trigger={name} /> : name
      })()}
      {!!status && <Text accessibilityLiveRegion="polite" style={{fontSize: scaled(12), color: problem ? color.danger : color.secondary}}>{status}</Text>}
      <View style={{flex: 1}} /><ToolbarControls>{actions}</ToolbarControls>
    </View>
  </SafeAreaView>
}
