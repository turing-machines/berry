import {Text, View} from 'react-native'
import type {AccountController} from '../account.ts'
import {useTheme} from '../ui/theme.tsx'
import {ActionMenu} from '../platform/action-menu'
import {TaskbarItem} from './navigation.tsx'

export function AccountMenu({account, selected, openAccount, settings}: {
  account: AccountController; selected: boolean; openAccount(): void; settings(): void
}) {
  const {color} = useTheme()
  const value = account.value, connected = account.authenticated
  const attention = !connected && !!value && ['expired', 'pending', 'disconnecting', 'unavailable'].includes(value.phase)
  const name = connected ? value?.profile?.name || value?.email || 'Berry Account' : 'Berry Account'
  const initials = connected ? name.trim().split(/\s+/).slice(0, 2).map(word => [...word][0]).join('').toLocaleUpperCase() : ''
  const note = (text: string) => <Text style={{color: color.secondary, fontSize: 12, lineHeight: 17}}>{text}</Text>
  return <View testID="account-control" style={{flexShrink: 0}}>
    <ActionMenu label="Account menu" title="Your account" header={<>
      <Text numberOfLines={1} style={{color: color.ink, fontSize: 13, fontWeight: '600'}}>{name}</Text>
      {connected && <Text selectable numberOfLines={1} style={{color: color.secondary, fontSize: 12}}>{value?.profile?.email ?? value?.email}</Text>}
      {connected && value?.phase === 'unavailable' && note('Cloud is temporarily unavailable. Reconnecting automatically.')}
      {!account.connected && note('Refreshing account details…')}
      {attention && note(value.phase === 'disconnecting' ? 'Sign-out is not confirmed yet.' : value.phase === 'expired' ? 'Sign in again to reconnect.' : 'Open your account to finish connecting.')}
    </>} groups={[
      [{label: value?.phase === 'signed-out' || value?.phase === 'expired' ? 'Sign in to Berry' : 'Manage account', icon: 'account', onPress: openAccount},
        {label: 'Settings', icon: 'settings', onPress: settings}],
      !!value && !['signed-out', 'disconnecting'].includes(value.phase) ? [{label: 'Sign out', icon: 'sign-out', disabled: account.disabled,
        onPress: () => {openAccount(); void account.act({action: 'disconnect'})}}] : [],
    ]} trigger={({anchor, expanded, open}) => <TaskbarItem ref={anchor} label="Account" accessibilityLabel="Account menu" popup="menu" expanded={expanded}
      selected={selected} attention={attention ? {label: 'Your account needs attention', problem: true} : undefined}
      hint={connected ? `Signed in as ${name}` : attention ? 'Your account needs attention' : 'Sign in or open settings'} onPress={open}
      {...initials ? {glyph: (ink: string) => <View style={{width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: ink}}>
        <Text style={{color: color.surface, fontSize: 10, fontWeight: '700'}}>{initials}</Text>
      </View>} : {icon: 'account' as const}} />} />
  </View>
}
