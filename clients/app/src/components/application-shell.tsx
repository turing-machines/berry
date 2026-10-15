import {Notice} from '../ui/notice.tsx'
import type {ReactNode} from 'react'
import {Text, View} from 'react-native'
import type {AccountController} from '../account.ts'
import {useTheme} from '../ui/theme.tsx'
import {AccountMenu} from './account-menu.tsx'
import {SettingRow, SettingsSection, SettingsChoices} from '../ui/settings.tsx'
import {Navigation, type OpenView, type TaskbarPosition, type useTaskbarPosition} from './navigation.tsx'

/** Shared application chrome. Machine-backed views and account settings occupy
 * the same work area; neither transport owns a separate navigation shell. */
export function ApplicationShell({account, position, place, items, dedicated = false, navigate, openAccount, settings, notifications, children}: {
  account: AccountController; position: TaskbarPosition; place: string; items: readonly OpenView[]; dedicated?: boolean
  navigate(place: 'home' | 'agents' | 'resources' | 'settings'): void; openAccount(): void; settings(): void
  notifications?: ReactNode; children: ReactNode
}) {
  const {color} = useTheme()
  return <View style={{flex: 1, minHeight: 0, minWidth: 0, backgroundColor: color.ground,
    flexDirection: dedicated ? 'column' : position === 'left' ? 'row-reverse' : position === 'right' ? 'row' : position === 'top' ? 'column-reverse' : 'column'}}>
    <View testID="workspace-content" style={{flex: 1, minHeight: 0, minWidth: 0}}>{children}</View>
    {!dedicated && <View testID="shell-rail" style={{flexDirection: position === 'left' || position === 'right' ? 'column' : 'row',
      flexShrink: 0, backgroundColor: color.panel, borderColor: color.border,
      borderTopWidth: position === 'bottom' ? 1 : 0, borderBottomWidth: position === 'top' ? 1 : 0,
      borderRightWidth: position === 'left' ? 1 : 0, borderLeftWidth: position === 'right' ? 1 : 0}}>
      <Navigation position={position} place={place} items={items} settingsInAccount navigate={navigate} trailing={<>
        {notifications}
        <AccountMenu account={account} position={position} selected={place === 'account'} openAccount={openAccount} settings={settings} />
      </>} />
    </View>}
  </View>
}

export function AppearanceSettings({taskbar}: {taskbar: ReturnType<typeof useTaskbarPosition>}) {
  const {color, mode, setMode, error} = useTheme()
  return <SettingsSection title="Appearance" description="Personalize this client. Your agents and conversations keep their settings.">
    <SettingRow label="Color theme" description="Follow your device, or choose a look for Berry.">
      <SettingsChoices value={mode} change={setMode} options={([
        {value: 'system', label: 'System', icon: 'contrast-outline'}, {value: 'light', label: 'Light', icon: 'sunny-outline'},
        {value: 'dark', label: 'Dark', icon: 'moon-outline'},
      ] as const)} />
      {!!error && <Text style={{color: color.danger}}>{error}</Text>}
    </SettingRow>
    <SettingRow label="Taskbar position" description="Choose the edge used for your open agents and navigation.">
      <SettingsChoices value={taskbar.position} change={taskbar.setPosition} disabled={!taskbar.ready}
        options={(['left', 'bottom', 'top', 'right'] as TaskbarPosition[]).map(value => ({value,
          label: value[0]!.toUpperCase() + value.slice(1), accessibilityLabel: `Taskbar on the ${value}`}))} />
      {!!taskbar.error && <Notice>{taskbar.error}</Notice>}
    </SettingRow>
  </SettingsSection>
}
