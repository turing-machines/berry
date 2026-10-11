import type {ReactNode} from 'react'
import {View} from 'react-native'

export function FocusRegion({children, focus}: {children: ReactNode; focus(): void}) {
  return <View style={{flex: 1, minWidth: 0, minHeight: 0}} onTouchStart={focus}>{children}</View>
}
