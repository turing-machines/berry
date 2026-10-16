import {useEffect, useRef, type ReactNode} from 'react'
import {Platform, Pressable, ScrollView, Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {IconName} from './contracts.ts'
import {Button} from './button.tsx'
import {ToolbarControls} from './control-density.tsx'
import {useTheme} from './theme.tsx'

// A tab names one open view: a file, a site or a browser page. Its description
// is the longer name a pointer reveals, such as a path or an address.
export type TabItem = Readonly<{id: string; title: string; icon?: IconName; description?: string; closable?: boolean}>

/** One compact strip of open views over the selected view's content. Every
 * tabbed view of the dock is this one workspace; actions sit at its ends, and
 * an overlay, such as an area selection, lies over the content. */
export function Tabs({label, tabs, selected, select, close, leading, trailing, overlay, disabled = false, children}: {
  label: string; tabs: readonly TabItem[]; selected: string | undefined; select(id: string): void; close?: ((id: string) => void) | undefined
  leading?: ReactNode; trailing?: ReactNode; overlay?: ReactNode; disabled?: boolean; children: ReactNode
}) {
  const {color} = useTheme()
  const strip = useRef<ScrollView>(null), places = useRef(new Map<string, {x: number; width: number}>()), view = useRef({width: 0, offset: 0})
  // A strip with more tabs than room scrolls; the selected tab stays in sight.
  useEffect(() => {
    const place = selected === undefined ? undefined : places.current.get(selected), {width, offset} = view.current
    if (!place || !width) return
    if (place.x < offset) strip.current?.scrollTo({x: place.x, animated: false})
    else if (place.x + place.width > offset + width) strip.current?.scrollTo({x: place.x + place.width - width, animated: false})
  }, [selected, tabs.length])
  return <View style={{flex: 1, minHeight: 0}}>
    <ToolbarControls><View style={{flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 36, paddingHorizontal: 4,
      borderBottomWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
      {leading}
      <ScrollView ref={strip} horizontal accessibilityRole="tablist" accessibilityLabel={label} showsHorizontalScrollIndicator={false} scrollEventThrottle={16}
        onLayout={event => {view.current.width = event.nativeEvent.layout.width}} onScroll={event => {view.current.offset = event.nativeEvent.contentOffset.x}}
        style={{flex: 1}} contentContainerStyle={{alignItems: 'center', gap: 2}}>
        {tabs.map(tab => {
          const active = tab.id === selected
          return <View key={tab.id} onLayout={event => {places.current.set(tab.id, {x: event.nativeEvent.layout.x, width: event.nativeEvent.layout.width})}}
            style={{flexDirection: 'row', alignItems: 'center', minHeight: 28, borderRadius: 6, backgroundColor: active ? color.accentSoft : 'transparent'}}>
            <Pressable accessibilityRole="tab" accessibilityLabel={tab.title} aria-selected={active} accessibilityState={{selected: active, disabled}} disabled={disabled}
              onPress={() => select(tab.id)} {...(Platform.OS === 'web' && tab.description ? {title: tab.description} : {})}
              style={({pressed}) => ({flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 28, paddingLeft: 8, paddingRight: tab.closable && close ? 0 : 8,
                borderRadius: 6, backgroundColor: pressed && !active ? color.fill : 'transparent'})}>
              {tab.icon && <Ionicons name={tab.icon} size={14} color={active ? color.accent : color.muted} />}
              <Text numberOfLines={1} style={{maxWidth: 160, fontSize: 12, color: active ? color.accent : color.secondary, fontWeight: active ? '600' : '400'}}>{tab.title}</Text>
            </Pressable>
            {tab.closable && close && <Button label={`Close ${tab.title}`} icon="close" compact disabled={disabled} onPress={() => close(tab.id)} />}
          </View>
        })}
      </ScrollView>
      {trailing}
    </View></ToolbarControls>
    <View style={{flex: 1, minHeight: 0}}>{children}{overlay}</View>
  </View>
}
