import {useRef, useState} from 'react'
import {AccessibilityInfo, findNodeHandle, Modal, Pressable, ScrollView, View, useWindowDimensions} from 'react-native'
import {Text} from '../ui/text.tsx'
import {Icon} from '../ui/icon.tsx'
import {useStyle} from '../ui/style.tsx'
import type {ActionMenuProps} from '../ui/contracts.ts'

type Box = Readonly<{x: number; y: number; width: number; height: number}>

/** The app's one dropdown menu, anchored to the control that opens it. */
export function ActionMenu({label, title, groups, header, trigger}: ActionMenuProps) {
  const {color, scaled, radius, shadow} = useStyle(), anchor = useRef<View>(null), screen = useWindowDimensions()
  const [opened, setOpened] = useState<Box>(), [size, setSize] = useState<Readonly<{width: number; height: number}>>()
  const open = () => anchor.current?.measureInWindow((x, y, width, height) => {setSize(undefined); setOpened({x, y, width, height})})
  const close = () => {
    setOpened(undefined)
    const handle = findNodeHandle(anchor.current)
    if (handle) AccessibilityInfo.setAccessibilityFocus(handle)
  }
  const control = typeof trigger === 'function' ? trigger({anchor, expanded: !!opened, open})
    : <Pressable ref={anchor} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{expanded: !!opened}} onPress={open}
      style={({pressed}) => ({flexShrink: 1, minWidth: scaled(44), height: scaled(44), paddingLeft: scaled(8), paddingRight: scaled(6), borderRadius: radius(10), flexDirection: 'row', gap: scaled(4),
        alignItems: 'center', backgroundColor: pressed || opened ? color.fill : 'transparent'})}>
      {trigger}<Icon name="chevron-down" size={13} color={color.muted} />
    </Pressable>
  // Below the control unless only above has room, aligned with its nearer edge.
  const edge = 8, place = opened && size ? {
    left: Math.max(edge, Math.min(screen.width - size.width - edge, opened.x + size.width <= screen.width - edge ? opened.x : opened.x + opened.width - size.width)),
    top: opened.y + opened.height + 4 + size.height <= screen.height - edge || opened.y - 4 - size.height < edge
      ? Math.max(edge, Math.min(opened.y + opened.height + 4, screen.height - size.height - edge)) : opened.y - 4 - size.height,
  } : undefined
  return <>
    {control}
    {opened && <Modal visible transparent statusBarTranslucent navigationBarTranslucent animationType="fade" onRequestClose={close}>
      <Pressable accessibilityLabel={`Close ${title.toLowerCase()}`} onPress={close} style={{position: 'absolute', inset: 0}} />
      <View accessibilityViewIsModal onLayout={({nativeEvent: {layout}}) => setSize({width: layout.width, height: layout.height})}
        style={{position: 'absolute', left: place?.left ?? edge, top: place?.top ?? edge, opacity: place ? 1 : 0,
          minWidth: scaled(200), maxWidth: Math.min(scaled(300), screen.width - 2 * edge), maxHeight: screen.height - 2 * edge,
          backgroundColor: color.surface, borderRadius: radius(12), borderWidth: 1, borderColor: color.border, padding: scaled(4), elevation: shadow(6, 20) ? 8 : 0}}>
        <ScrollView accessibilityLabel={title}>
          {!!header && <View style={{gap: scaled(2), paddingHorizontal: scaled(10), paddingTop: scaled(8), paddingBottom: scaled(6)}}>{header}</View>}
          {groups.filter(group => group.length).map((group, index) => <View key={index}>
            {(index > 0 || !!header) && <View style={{height: scaled(1), backgroundColor: color.border, marginVertical: scaled(4), marginHorizontal: scaled(6)}} />}
            {group.map(action => <Pressable key={action.label} accessibilityRole="menuitem" accessibilityLabel={action.label}
              accessibilityState={{disabled: !!action.disabled, ...(action.selected === undefined ? {} : {checked: action.selected})}} disabled={action.disabled}
              onPress={() => {close(); action.onPress()}} style={({pressed}) => ({minHeight: scaled(44), paddingHorizontal: scaled(10), borderRadius: radius(8),
                flexDirection: 'row', alignItems: 'center', gap: scaled(10), backgroundColor: pressed ? color.fill : 'transparent', opacity: action.disabled ? 0.45 : 1})}>
              <Icon name={action.icon} size={17} color={color.secondary} />
              <Text numberOfLines={1} style={{flexShrink: 1, color: color.ink, fontSize: scaled(15)}}>{action.label}</Text>
              <View style={{flex: 1}} />
              {action.selected && <Icon name="check" size={16} color={color.accent} />}
            </Pressable>)}
          </View>)}
        </ScrollView>
      </View>
    </Modal>}
  </>
}
