import {useRef, useState} from 'react'
import {AccessibilityInfo, findNodeHandle, Modal, Pressable, ScrollView, Text, View} from 'react-native'
import {SafeAreaView} from 'react-native-safe-area-context'
import {Ionicons} from '@expo/vector-icons'
import {useTheme} from '../ui/theme.tsx'
import type {ActionMenuProps} from '../ui/contracts.ts'

export function ActionMenu({label, title, groups, trigger: shown}: ActionMenuProps) {
  const {color} = useTheme(), [open, setOpen] = useState(false), trigger = useRef<View>(null)
  const close = () => {
    setOpen(false)
    const handle = findNodeHandle(trigger.current)
    if (handle) AccessibilityInfo.setAccessibilityFocus(handle)
  }
  return <>
    <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{expanded: open}} onPress={() => setOpen(true)}
      style={({pressed}) => ({minWidth: 48, height: 48, paddingHorizontal: shown ? 8 : 0, borderRadius: 10, flexDirection: 'row', gap: 4,
        alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? color.fill : 'transparent'})}>
      {shown ? <>{shown}<Ionicons name="chevron-down" size={14} color={color.secondary} /></> : <Ionicons name="ellipsis-horizontal" size={21} color={color.secondary} />}
    </Pressable>
    <Modal visible={open} transparent animationType="none" onRequestClose={close}>
      <SafeAreaView style={{flex: 1, justifyContent: 'flex-end', padding: 12, backgroundColor: 'rgba(0,0,0,0.2)'}}>
        <Pressable accessibilityLabel="Dismiss agent options" onPress={close} style={{position: 'absolute', inset: 0}} />
        <View accessibilityViewIsModal style={{maxHeight: '90%', width: '100%', maxWidth: 420, alignSelf: 'center', backgroundColor: color.surface, borderRadius: 18, padding: 6}}>
          <ScrollView accessibilityLabel={title}>
            {groups.filter(group => group.length).map((group, index) => <View key={index}>
              {index > 0 && <View style={{height: 1, backgroundColor: color.border, margin: 6}} />}
              {group.map(action => <Pressable key={action.label} accessibilityRole="button" accessibilityLabel={action.label}
                accessibilityState={{disabled: !!action.disabled, selected: !!action.selected}} disabled={action.disabled}
                onPress={() => {close(); action.onPress()}} style={({pressed}) => ({minHeight: 48, padding: 12, borderRadius: 10,
                  flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: pressed ? color.fill : 'transparent', opacity: action.disabled ? 0.45 : 1})}>
                <Ionicons name={action.icon} size={20} color={color.secondary} />
                <Text style={{flex: 1, color: color.ink, fontSize: 16}}>{action.label}</Text>
                {action.selected && <Ionicons name="checkmark" size={20} color={color.accent} />}
              </Pressable>)}
            </View>)}
          </ScrollView>
        </View>
      </SafeAreaView>
    </Modal>
  </>
}
