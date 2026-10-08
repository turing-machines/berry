import {useEffect, useState, type ReactNode} from 'react'
import {Text, TextInput, View} from 'react-native'
import type {Account, AccountController} from '../account.ts'
import {useTheme} from '../theme.tsx'
import {Button} from './button.tsx'
import {Dialog} from '../platform/dialog'

/** The same secondary settings surface on web, desktop and native clients. */
export function AccountSettings({account, apply, connect, advanced, children}: {account: AccountController; apply?: (() => Promise<void>) | undefined; connect?: (() => void) | undefined; advanced?: ReactNode; children: ReactNode}) {
  const [open, setOpen] = useState(false)
  const {color} = useTheme()
  return <View style={{flex: 1}}>
    {children}
    <View style={{position: 'absolute', top: 8, right: 12}}>
      <Button label="Developer settings" icon="settings-outline" compact onPress={() => setOpen(true)} />
    </View>
    {open && <Dialog title="Developer settings" close={() => setOpen(false)}>
      <Text style={{color: color.secondary, lineHeight: 21}}>Connection settings for development and testing.</Text>
      <CloudServer account={account} apply={apply} />
      {advanced}
      {connect && <Button label="Connect to a machine" onPress={() => {setOpen(false); connect()}} />}
    </Dialog>}
  </View>
}

/** A form over the machine's account selection; it never stores credentials. */
export function CloudServer({account, apply}: {account: AccountController; apply?: (() => Promise<void>) | undefined}) {
  const {color} = useTheme(), server = account.value?.server
  const [origin, setOrigin] = useState(server?.origin ?? ''), [error, setError] = useState(''), [reopening, setReopening] = useState(false)
  useEffect(() => {if (server) setOrigin(server.origin)}, [server?.origin])
  if (!server) return <Text style={{color: color.secondary}}>Waiting for connection settings…</Text>
  const selected = server.choices.find(choice => choice.origin === server.origin)
  const signedOut = account.canSelectServer ?? account.value?.phase === 'signed-out', disabled = account.disabled || reopening
  const reopen = async () => {
    if (!apply) return
    setReopening(true); setError('')
    try {await apply()} catch {setError('The server is saved, but reopening was not confirmed. Try again.')} finally {setReopening(false)}
  }
  const select = async () => {
    setError('')
    const result = await account.act({action: 'select-server', origin: origin.trim(), version: server.version}) as Account | undefined
    if (result?.server?.reopenRequired && apply) await reopen()
  }
  return <View testID="cloud-server" style={{gap: 4}}>
    <Text accessibilityRole="header" style={{color: color.ink, fontSize: 18, fontWeight: '600'}}>Cloud server</Text>
    <Text style={{color: color.secondary, fontSize: 13}}>{selected?.label ?? server.origin}</Text>
    {server.reopenRequired ? <>
      <Text style={{color: color.secondary, lineHeight: 21}}>Selected server: {server.origin}</Text>
      {apply ? <Button label={reopening ? 'Reopening…' : 'Reopen to connect'} primary disabled={disabled} onPress={() => {void reopen()}} />
        : <Text style={{color: color.secondary, lineHeight: 21}}>Reopen this machine on its host to apply the saved server. Then reconnect here.</Text>}
    </> : <>
      <Text selectable style={{color: color.secondary, fontSize: 13}}>{server.origin}</Text>
      <Text style={{color: color.secondary, lineHeight: 21}}>{account.scope === 'browser' ? 'Choose the account service for this browser. Each server keeps its own sign-in and allowance.' : 'Choose the account service for this machine. Each server keeps its own sign-in and allowance. Your conversations and installed agents stay here.'}</Text>
      {!signedOut && <Text style={{color: color.secondary, lineHeight: 21}}>Sign out before changing servers.</Text>}
      {server.choices.map(choice => <Button key={choice.origin} label={choice.label} disabled={disabled || !signedOut}
        primary={origin === choice.origin} onPress={() => setOrigin(choice.origin)} />)}
      <TextInput accessibilityLabel="Cloud server address" value={origin} onChangeText={setOrigin} editable={!disabled && signedOut}
        autoCapitalize="none" autoCorrect={false} keyboardType="url" maxLength={256}
        style={{padding: 12, borderWidth: 1, borderColor: color.border, borderRadius: 10, color: color.ink, backgroundColor: color.surface}} />
      <Text style={{color: color.secondary, fontSize: 12, lineHeight: 18}}>{account.scope === 'browser' ? 'Use an HTTPS address. The server must allow this web application. Loopback development addresses refer to this device.' : "Use an HTTPS address. Dev Cloud at 127.0.0.1 runs on the machine's host."}</Text>
      <Button label={apply ? 'Save and reconnect' : 'Save server'} primary disabled={disabled || !signedOut || !origin.trim() || origin.trim() === server.origin}
        onPress={() => {void select()}} />
    </>}
    {!!error && <Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text>}
  </View>
}
