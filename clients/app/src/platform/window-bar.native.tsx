import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {SafeAreaView} from 'react-native-safe-area-context'
import {useStyle} from '../ui/style.tsx'
import type {PaneBarProps, WindowBarProps} from '../ui/contracts.ts'
import {ActionMenu} from './action-menu'
import {ToolbarControls} from '../ui/control-density.tsx'
import {Button} from '../ui/button.tsx'

// A native window bar takes its own place above the content. A pane covering
// the main work, as on a phone, takes its place with its own bar.
export const windowBarInset = 0
export function WindowBar({title, status, problem, actions, menu, pane}: WindowBarProps & {pane?: Readonly<{left: number; covers: boolean}> | undefined}) {
  const {color, scaled} = useStyle()
  return <SafeAreaView edges={['top']} style={{backgroundColor: color.ground}}>
    {!pane?.covers && <View nativeID="window-bar" style={{minHeight: scaled(48), flexDirection: 'row', alignItems: 'center', gap: scaled(8), paddingHorizontal: scaled(6)}}>
      <Title title={title} menu={menu} testID="window-title" />
      {!!status && <Text accessibilityLiveRegion="polite" style={{fontSize: scaled(12), color: problem ? color.danger : color.secondary}}>{status}</Text>}
      <View style={{flex: 1}} /><ToolbarControls>{actions}</ToolbarControls>
    </View>}
  </SafeAreaView>
}

// A pane's bar heads the pane, below the window's own.
export function PaneBar({title, status, problem, actions, menu, icon, back, close}: PaneBarProps) {
  const {color, scaled} = useStyle()
  return <View testID="pane-bar" style={{minHeight: scaled(48), flexDirection: 'row', alignItems: 'center', gap: scaled(8), paddingHorizontal: scaled(6), backgroundColor: color.ground}}>
    {back && <ToolbarControls><Button label={back.label} icon="back" compact onPress={back.onPress} /></ToolbarControls>}
    {icon}
    <Title title={title} menu={menu} testID="pane-title" />
    {!!status && <Text accessibilityLiveRegion="polite" style={{fontSize: scaled(12), color: problem ? color.danger : color.secondary}}>{status}</Text>}
    <View style={{flex: 1}} />
    <ToolbarControls>{actions}{close && <Button label={close.label} icon="close" compact onPress={close.onPress} />}</ToolbarControls>
  </View>
}

function Title({title, menu, testID}: Pick<WindowBarProps, 'title' | 'menu'> & {testID: string}) {
  const {color, scaled} = useStyle()
  const name = <Text testID={testID} numberOfLines={1} style={{flexShrink: 1, paddingLeft: scaled(menu ? 2 : 10), fontSize: scaled(13), color: color.ink}}>{title}</Text>
  return menu ? <ActionMenu {...menu} trigger={name} /> : name
}
