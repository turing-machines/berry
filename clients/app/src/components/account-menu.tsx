import {useState} from 'react'
import {Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {AccountController} from '../account.ts'
import {useTheme} from '../ui/theme.tsx'
import {Dialog} from '../platform/dialog'
import {Button} from '../ui/button.tsx'
import {TaskbarItem, type TaskbarPosition} from './navigation.tsx'

export function AccountMenu({account, position, selected, openAccount, settings}: {
  account: AccountController; position: TaskbarPosition; selected: boolean; openAccount(): void; settings(): void
}) {
  const {color} = useTheme(), [open, setOpen] = useState(false)
  const value = account.value, connected = account.authenticated
  const attention = !connected && !!value && ['expired', 'pending', 'disconnecting', 'unavailable'].includes(value.phase)
  const name = connected ? value?.profile?.name || value?.email || 'Berry Account' : 'Berry Account'
  const initials = connected ? name.trim().split(/\s+/).slice(0, 2).map(word => [...word][0]).join('').toLocaleUpperCase() : ''
  const navigate = (action: () => void) => {setOpen(false); action()}
  return <View testID="account-control" style={{flexShrink: 0}}>
    <TaskbarItem label="Account" accessibilityLabel="Account menu" expanded={open} selected={selected} attention={attention}
      hint={connected ? `Signed in as ${name}` : attention ? 'Your account needs attention' : 'Sign in or open settings'} onPress={() => setOpen(true)}
      glyph={<View style={{width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: initials ? color.accent : color.accentSoft}}>
        {initials ? <Text style={{color: '#fff', fontSize: 10, fontWeight: '700'}}>{initials}</Text> : <Ionicons name="person-outline" size={15} color={color.accent} />}
      </View>} />
    {open && <Dialog title="Your account" edge={position} close={() => setOpen(false)}>
      <Text style={{color: color.ink, fontSize: 18, fontWeight: '600'}}>{name}</Text>
      {connected && <Text selectable style={{color: color.secondary}}>{value?.profile?.email ?? value?.email}</Text>}
      {connected && value?.phase === 'unavailable' && <Text style={{color: color.secondary}}>Cloud is temporarily unavailable. Reconnecting automatically.</Text>}
      {!account.connected && <Text style={{color: color.secondary}}>Refreshing account details…</Text>}
      {attention && <Text style={{color: color.secondary}}>{value.phase === 'disconnecting' ? 'Sign-out is not confirmed yet.' : value.phase === 'expired' ? 'Sign in again to reconnect.' : 'Open your account to finish connecting.'}</Text>}
      <Button label={value?.phase === 'signed-out' || value?.phase === 'expired' ? 'Sign in to Berry' : 'Manage account'} icon="person-circle-outline"
        onPress={() => navigate(openAccount)} />
      <Button label="Settings" icon="settings-outline" onPress={() => navigate(settings)} />
      {!!value && !['signed-out', 'disconnecting'].includes(value.phase) && <>
        <View style={{height: 1, backgroundColor: color.border, marginVertical: 4}} />
        <Button label="Sign out" icon="log-out-outline" disabled={account.disabled} onPress={() => {
          navigate(openAccount); void account.act({action: 'disconnect'})
        }} />
      </>}
    </Dialog>}
  </View>
}
