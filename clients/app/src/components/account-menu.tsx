import {useState} from 'react'
import {Pressable, Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {AccountController} from '../account.ts'
import {useTheme} from '../ui/theme.tsx'
import {Dialog} from '../platform/dialog'
import {Button} from '../ui/button.tsx'
import type {TaskbarPosition} from './navigation.tsx'

export function AccountMenu({account, position, selected, openAccount, settings}: {
  account: AccountController; position: TaskbarPosition; selected: boolean; openAccount(): void; settings(): void
}) {
  const {color} = useTheme(), [open, setOpen] = useState(false)
  const value = account.value, connected = account.authenticated
  const attention = !connected && !!value && ['expired', 'pending', 'disconnecting', 'unavailable'].includes(value.phase)
  const name = connected ? value?.profile?.name || value?.email || 'Berry Account' : 'Berry Account'
  const initials = connected ? name.trim().split(/\s+/).slice(0, 2).map(word => [...word][0]).join('').toLocaleUpperCase() : ''
  const navigate = (action: () => void) => {setOpen(false); action()}
  return <View testID="account-control" style={{padding: 4, alignSelf: 'center', flexShrink: 0}}>
    <Pressable accessibilityRole="button" accessibilityLabel="Account menu" accessibilityState={{expanded: open, selected}}
      accessibilityHint={connected ? `Signed in as ${name}` : attention ? 'Your account needs attention' : 'Sign in or open settings'}
      onPress={() => setOpen(true)} style={({pressed}) => ({width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
        borderWidth: selected ? 2 : 1, borderColor: selected ? color.accent : color.border, backgroundColor: pressed ? color.fill : color.accentSoft})}>
      {initials ? <Text style={{color: color.accent, fontSize: 15, fontWeight: '700'}}>{initials}</Text> : <Ionicons name="person-outline" size={22} color={color.accent} />}
      {attention && <View style={{position: 'absolute', right: 0, top: 0, width: 10, height: 10, borderRadius: 5,
        backgroundColor: color.danger, borderWidth: 2, borderColor: color.panel}} />}
    </Pressable>
    {open && <Dialog title="Your account" edge={position} close={() => setOpen(false)}>
      <Text style={{color: color.ink, fontSize: 18, fontWeight: '600'}}>{name}</Text>
      {connected && <Text selectable style={{color: color.secondary}}>{value?.profile?.email ?? value?.email}</Text>}
      {connected && value?.phase === 'unavailable' && <Text style={{color: color.secondary}}>Cloud is temporarily unavailable. Reconnecting automatically.</Text>}
      {!account.connected && <Text style={{color: color.secondary}}>Waiting for your machine. Account details may be out of date.</Text>}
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
