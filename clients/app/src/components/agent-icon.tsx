import {Pressable} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Icon} from '../../../../machine/icon.ts'
import {useStyle} from '../ui/style.tsx'
import {AgentTile} from '../ui/agent-tile.tsx'

// An agent's tile in this style's theme and typeface; the taskbar gives a
// monogram the bar's ink instead of its own colour.
export function AgentIcon({name, icons, size = 42, round = false, tint}: {name: string; icons?: readonly Icon[] | undefined; size?: number; round?: boolean; tint?: string}) {
  const {theme, color, font} = useStyle()
  return <AgentTile name={name} icons={icons} theme={theme} size={size} round={round} tint={tint} ink={tint ? color.surface : '#fff'}
    font={{family: font.sans, weight: font.weight.semibold}} />
}

/** Navigation to an agent is a chip with its icon and name. */
export function AgentChip({title, icons, onPress}: {title: string; icons?: readonly Icon[] | undefined; onPress(): void}) {
  const {color, scaled, radius, font} = useStyle()
  return <Pressable accessibilityRole="button" accessibilityLabel={`Open ${title}`} onPress={onPress}
    style={({pressed}) => ({alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: scaled(8), minHeight: scaled(36), paddingLeft: scaled(4), paddingRight: scaled(12),
      borderRadius: radius(18), borderWidth: 1, borderColor: color.border, backgroundColor: pressed ? color.fill : color.panel})}>
    <AgentIcon name={title} icons={icons} size={26} round />
    <Text numberOfLines={1} style={{color: color.ink, fontSize: scaled(13), fontWeight: font.weight.semibold}}>{title}</Text>
  </Pressable>
}
