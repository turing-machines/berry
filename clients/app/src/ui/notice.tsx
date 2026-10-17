import {Text} from './text.tsx'
import type {NoticeProps} from './contracts.ts'
import {useStyle} from './style.tsx'

export function Notice({tone = 'error', style, ...props}: NoticeProps) {
  const {color, scaled} = useStyle()
  return <Text {...props} accessibilityRole={tone === 'error' ? 'alert' : 'text'}
    accessibilityLiveRegion={tone === 'status' ? 'polite' : undefined}
    style={[{color: tone === 'error' ? color.danger : color.secondary, fontSize: scaled(13), lineHeight: scaled(20)}, style]} />
}
