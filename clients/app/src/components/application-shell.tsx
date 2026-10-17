import {Notice} from '../ui/notice.tsx'
import {useEffect, useState, type ReactNode} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {AccountController} from '../account.ts'
import type {Environment} from '../platform/contracts.ts'
import {useStyle} from '../ui/style.tsx'
import {useBarLift} from '../ui/window-inset.tsx'
import {styleIds, styles} from '../ui/styles.ts'
import {AccountMenu} from './account-menu.tsx'
import {SettingRow, SettingsSection, SettingsChoices} from '../ui/settings.tsx'
import {Navigation, type OpenView, type TaskbarPosition, type useTaskbarPosition} from './navigation.tsx'
import type {Attention} from '../presentation.ts'

/** Shared application chrome. Machine-backed views and account settings occupy
 * the same work area; neither transport owns a separate navigation shell. */
export function ApplicationShell({account, position, place, items, home, dedicated = false, navigate, openAccount, settings, notifications, children}: {
  account: AccountController; position: TaskbarPosition; place: string; items: readonly OpenView[]; home?: Attention | undefined; dedicated?: boolean
  navigate(place: 'home' | 'agents' | 'resources' | 'settings'): void; openAccount(): void; settings(): void
  notifications?: ReactNode; children: ReactNode
}) {
  const {color} = useStyle(), barLift = useBarLift(), lift = position === 'bottom' ? 0 : barLift
  return <View style={{flex: 1, minHeight: 0, minWidth: 0, backgroundColor: color.ground,
    flexDirection: dedicated ? 'column' : position === 'left' ? 'row-reverse' : position === 'right' ? 'row' : position === 'top' ? 'column-reverse' : 'column'}}>
    <View testID="workspace-content" style={{flex: 1, minHeight: 0, minWidth: 0}}>{children}</View>
    {!dedicated && <View testID="shell-rail" style={{flexDirection: position === 'left' || position === 'right' ? 'column' : 'row',
      flexShrink: 0, marginTop: -lift, paddingTop: lift, backgroundColor: color.panel, borderColor: color.border,
      borderTopWidth: position === 'bottom' ? 1 : 0, borderBottomWidth: position === 'top' ? 1 : 0,
      borderRightWidth: position === 'left' ? 1 : 0, borderLeftWidth: position === 'right' ? 1 : 0}}>
      <Navigation position={position} place={place} items={items} home={home} settingsInAccount navigate={navigate} trailing={<>
        {notifications}
        <AccountMenu account={account} selected={place === 'account'} openAccount={openAccount} settings={settings} />
      </>} />
    </View>}
  </View>
}

/** Starting at sign-in keeps background and scheduled agents working without
 * opening a window. The operating system's login item is the setting. */
export function StartupSettings({startAtLogin}: {startAtLogin: NonNullable<Environment['startAtLogin']>}) {
  const {color} = useStyle()
  const [enabled, setEnabled] = useState<boolean>(), [error, setError] = useState<string>()
  const failed = (cause: unknown) => setError(cause instanceof Error ? cause.message : 'The startup setting could not be changed')
  useEffect(() => {void startAtLogin().then(setEnabled, failed)}, [startAtLogin])
  return <SettingsSection title="Startup" description="Choose whether Berry runs when you sign in to this computer.">
    <SettingRow label="Start when you sign in" description="Berry opens in the background, so your agents keep working without a window.">
      <SettingsChoices value={enabled ? 'on' : 'off'} disabled={enabled === undefined} change={value => {
        setError(undefined)
        void startAtLogin(value === 'on').then(setEnabled, failed)
      }} options={([{value: 'off', label: 'Off'}, {value: 'on', label: 'On'}] as const)} />
      {!!error && <Text style={{color: color.danger}}>{error}</Text>}
    </SettingRow>
  </SettingsSection>
}

export function AppearanceSettings({taskbar}: {taskbar: ReturnType<typeof useTaskbarPosition>}) {
  const {id, color, mode, setMode, setStyle, error} = useStyle()
  return <SettingsSection title="Appearance" description="Personalize this client. Your agents and conversations keep their settings.">
    <SettingRow label="Style" description={styles[id].description}>
      <SettingsChoices value={id} change={setStyle} options={styleIds.map(value => ({value, label: styles[value].name}))} />
    </SettingRow>
    <SettingRow label="Color theme" description="Follow your device, or choose light or dark. Every style has both.">
      <SettingsChoices value={mode} change={setMode} options={([
        {value: 'system', label: 'System', icon: 'theme-system'}, {value: 'light', label: 'Light', icon: 'theme-light'},
        {value: 'dark', label: 'Dark', icon: 'theme-dark'},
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
