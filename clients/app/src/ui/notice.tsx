import {Text} from 'react-native'
import type {NoticeProps} from './contracts.ts'
import {useTheme} from './theme.tsx'

export function Notice({tone = 'error', style, ...props}: NoticeProps) {
  const {color} = useTheme()
  return <Text {...props} accessibilityRole={tone === 'error' ? 'alert' : 'text'}
    accessibilityLiveRegion={tone === 'status' ? 'polite' : undefined}
    style={[{color: tone === 'error' ? color.danger : color.secondary, fontSize: 13, lineHeight: 20}, style]} />
}
